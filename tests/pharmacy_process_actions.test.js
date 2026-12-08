const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const db = require('../src/db');

describe('Pharmacy Process Prescription Actions, Permissions, Partial Dispense & Branch Isolation', () => {
  let ph1Token;
  let ph2Token;
  let saToken;
  let proToken;
  let doctorId;

  const createdUserIds = [];
  const createdPatientIds = [];
  const createdMedicineIds = [];

  beforeAll(async () => {
    const hash = await bcrypt.hash('TestPass@123', 10);
    const uniq = String(Date.now()).slice(-6);

    const createUser = async (username, role, fullName, branchId) => {
      const ins = await db.query(
        `INSERT INTO users (employee_id, full_name, mobile_number, email, gender, username, password_hash, role, status, branch_id)
         VALUES ($1, $2, $3, $4, 'male', $5, $6, $7, 'active', $8) RETURNING user_id`,
        [`EMP_PP_${username}_${uniq}`, fullName, `95${uniq}${String(createdUserIds.length).padStart(2, '0')}`.slice(0, 10), `${username}_${uniq}@wecare.test`, `${username}_${uniq}`, hash, role, branchId]
      );
      createdUserIds.push(ins.rows[0].user_id);
      const login = await request(app).post('/api/v1/auth/login').send({ username: `${username}_${uniq}`, password: 'TestPass@123' });
      return { userId: ins.rows[0].user_id, token: login.body.data.token };
    };

    const sa = await createUser('pp_sa', 'super_admin', 'PP Super Admin', 1);
    const ph1 = await createUser('pp_ph1', 'pharmacy', 'PP Pharmacist B1', 1);
    const ph2 = await createUser('pp_ph2', 'pharmacy', 'PP Pharmacist B2', 2);
    const pro = await createUser('pp_pro', 'pro_manager', 'PP PRO B1', 1);
    const doc = await createUser('pp_doc', 'doctor', 'Dr. PP Tester', 1);

    saToken = sa.token;
    ph1Token = ph1.token;
    ph2Token = ph2.token;
    proToken = pro.token;

    const dIns = await db.query(
      `INSERT INTO doctors (user_id, doctor_code, specialization, qualification, branch_id) VALUES ($1, $2, 'Homeopathy', 'BHMS', 1) RETURNING doctor_id`,
      [doc.userId, `DOC_PP_${uniq}`]
    );
    doctorId = dIns.rows[0].doctor_id;
  });

  afterAll(async () => {
    if (createdPatientIds.length > 0) {
      await db.query('DELETE FROM prescription_clarifications WHERE patient_id = ANY($1)', [createdPatientIds]);
      await db.query('DELETE FROM prescription_modifications WHERE prescription_item_id IN (SELECT id FROM prescription_items WHERE prescription_id IN (SELECT id FROM prescriptions WHERE patient_id = ANY($1)))', [createdPatientIds]);
      await db.query('DELETE FROM prescription_items WHERE prescription_id IN (SELECT id FROM prescriptions WHERE patient_id = ANY($1))', [createdPatientIds]);
      await db.query('DELETE FROM prescriptions WHERE patient_id = ANY($1)', [createdPatientIds]);
      await db.query('DELETE FROM due_patients WHERE patient_id = ANY($1)', [createdPatientIds]);
      await db.query('DELETE FROM payments WHERE patient_id = ANY($1)', [createdPatientIds]);
      await db.query('DELETE FROM bill_items WHERE bill_id IN (SELECT bill_id FROM bills WHERE patient_id = ANY($1))', [createdPatientIds]);
      await db.query('DELETE FROM treatment_plans WHERE patient_id = ANY($1)', [createdPatientIds]);
      await db.query('DELETE FROM consultations WHERE patient_id = ANY($1)', [createdPatientIds]);
      await db.query('DELETE FROM bills WHERE patient_id = ANY($1)', [createdPatientIds]);
      await db.query('DELETE FROM appointments WHERE patient_id = ANY($1)', [createdPatientIds]);
      await db.query('DELETE FROM patients WHERE patient_id = ANY($1)', [createdPatientIds]);
    }
    if (createdMedicineIds.length > 0) {
      await db.query('DELETE FROM stock_transactions WHERE medicine_id = ANY($1)', [createdMedicineIds]);
      await db.query('DELETE FROM medicine_stock WHERE medicine_id = ANY($1)', [createdMedicineIds]);
      await db.query('DELETE FROM medicine_master WHERE id = ANY($1)', [createdMedicineIds]);
    }
    if (createdUserIds.length > 0) {
      await db.query('DELETE FROM audit_logs WHERE user_id = ANY($1)', [createdUserIds]);
      await db.query('DELETE FROM login_logs WHERE user_id = ANY($1)', [createdUserIds]);
      await db.query('DELETE FROM doctors WHERE user_id = ANY($1)', [createdUserIds]);
      await db.query('DELETE FROM users WHERE user_id = ANY($1)', [createdUserIds]);
    }
  });

  async function createMed(name, strength, branch1Batches = []) {
    const serial = `MED-PP-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const m = await db.query(
      `INSERT INTO medicine_master (medicine_name, generic_name, medicine_type, strength, unit, category, status, serial_number)
       VALUES ($1, $1, 'globules', $2, 'drams', 'Homeopathy', 'active', $3) RETURNING id`,
      [name, strength, serial]
    );
    const medId = m.rows[0].id;
    createdMedicineIds.push(medId);

    const batches = [];
    for (const b of branch1Batches) {
      const ins = await db.query(
        `INSERT INTO medicine_stock (medicine_id, batch_number, expiry_date, quantity, branch_id, mrp)
         VALUES ($1, $2, $3, $4, 1, 120) RETURNING *`,
        [medId, b.batchNo, b.expiryDate, b.qty]
      );
      batches.push(ins.rows[0]);
    }
    return { medId, batches };
  }

  async function seedProCompletedRx(itemsSpec, { paid = 2000, finalAmt = 5000, branchId = 1, status = 'pending' } = {}) {
    const uniq = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const ptRes = await db.query(
      `INSERT INTO patients (full_name, registration_id, mobile_number, age, gender, branch_id)
       VALUES ($1, $2, $3, 38, 'female', $4) RETURNING patient_id`,
      [`Rx Process QA ${uniq}`, `REG-PP-${uniq}`, `98${String(Date.now()).slice(-8)}`, branchId]
    );
    const patientId = ptRes.rows[0].patient_id;
    createdPatientIds.push(patientId);

    const apptRes = await db.query(
      `INSERT INTO appointments (patient_id, doctor_id, appointment_type, appointment_date, appointment_time, status, branch_id)
       VALUES ($1, $2, 'new', CURRENT_DATE, '10:00:00', 'pro_completed', $3) RETURNING appointment_id`,
      [patientId, doctorId, branchId]
    );
    const appointmentId = apptRes.rows[0].appointment_id;

    const proUserRes = await db.query(`SELECT user_id FROM users WHERE user_id = ANY($1) AND role = 'pro_manager' LIMIT 1`, [createdUserIds]);
    const billRes = await db.query(
      `INSERT INTO bills (bill_number, patient_id, doctor_id, bill_type, created_by, amount, discount_amount, final_amount, status, branch_id, appointment_id)
       VALUES ($1, $2, $3, 'treatment', $4, $5, 0, $5, 'created', $6, $7) RETURNING bill_id`,
      [`BILL-PP-${uniq}`, patientId, doctorId, proUserRes.rows[0].user_id, finalAmt, branchId, appointmentId]
    );
    const billId = billRes.rows[0].bill_id;
    if (paid > 0) {
      await db.query(
        `INSERT INTO payments (bill_id, patient_id, payment_method, amount, received_by, status, branch_id)
         VALUES ($1, $2, 'cash', $3, $4, 'success', $5)`,
        [billId, patientId, paid, proUserRes.rows[0].user_id, branchId]
      );
    }
    if (finalAmt > paid) {
      await db.query(
        `INSERT INTO due_patients (patient_id, bill_id, due_amount, status, branch_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [patientId, billId, finalAmt - paid, paid > 0 ? 'partially_paid' : 'due', branchId]
      );
    }

    const rxRes = await db.query(
      `INSERT INTO prescriptions (patient_id, doctor_id, appointment_id, pharmacy_status, branch_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [patientId, doctorId, appointmentId, status, branchId]
    );
    const rxId = rxRes.rows[0].id;
    const itemIds = [];
    for (const sp of itemsSpec) {
      const itRes = await db.query(
        `INSERT INTO prescription_items (prescription_id, medicine_id, dosage, frequency, duration_days, quantity, dispense_status)
         VALUES ($1, $2, '4 globules', 'BD', 30, $3, 'pending') RETURNING id`,
        [rxId, sp.medId, sp.qty]
      );
      itemIds.push(itRes.rows[0].id);
    }

    return { patientId, appointmentId, billId, rxId, itemIds };
  }

  it('detects expired-only stock clearly in stock-check & getMedicineStockDetail and opens partial-payment prescriptions normally', async () => {
    const { medId: expMedId } = await createMed('ExpiredBelladonna', '200C', [
      { batchNo: 'EXP-2024', expiryDate: '2024-05-01', qty: 25 }
    ]);

    const { rxId, itemIds } = await seedProCompletedRx(
      [{ medId: expMedId, qty: 2 }],
      { paid: 2000, finalAmt: 5000 }
    );

    const procRes = await request(app)
      .get(`/api/v1/pharmacy/prescriptions/${rxId}/process`)
      .set('Authorization', `Bearer ${ph1Token}`);
    expect(procRes.status).toBe(200);
    expect(procRes.body.data.payment_status).toBe('partially_paid');
    expect(procRes.body.data.due_amount).toBe(3000);

    const chkRes = await request(app)
      .get(`/api/v1/pharmacy/prescriptions/${rxId}/stock-check`)
      .set('Authorization', `Bearer ${ph1Token}`);
    expect(chkRes.status).toBe(200);
    expect(chkRes.body.data[0].item_id).toBe(itemIds[0]);
    expect(chkRes.body.data[0].available_quantity).toBe(0);
    expect(chkRes.body.data[0].expired_quantity).toBe(25);
    expect(chkRes.body.data[0].status).toBe('out_of_stock');

    const detRes = await request(app)
      .get(`/api/v1/pharmacy/medicines/${expMedId}/stock`)
      .set('Authorization', `Bearer ${ph1Token}`);
    expect(detRes.status).toBe(200);
    expect(detRes.body.data.summary.clinic_total).toBe(0);
    expect(detRes.body.data.summary.expired_quantity).toBe(25);
    expect(detRes.body.data.batches[0].batch_status).toBe('expired');
  });

  it('enforces FEFO override permission (Pharmacist blocked 403; Super Admin requires reason & logs audit)', async () => {
    const { medId, batches } = await createMed('SepiaMultiBatch', '30C', [
      { batchNo: 'SEP-SOON', expiryDate: '2026-12-30', qty: 10 },
      { batchNo: 'SEP-LATE', expiryDate: '2027-08-15', qty: 15 }
    ]);

    const { rxId, itemIds } = await seedProCompletedRx([{ medId, qty: 2 }]);
    const itemId = itemIds[0];

    // Pharmacist attempting to skip earlier FEFO batch -> 403
    const phOverride = await request(app)
      .put(`/api/v1/pharmacy/prescriptions/items/${itemId}/select-batch`)
      .set('Authorization', `Bearer ${ph1Token}`)
      .send({ stock_id: batches[1].id, override: true, reason: 'Try override' });
    expect(phOverride.status).toBe(403);

    // Super Admin skipping without reason -> 400
    const saNoReason = await request(app)
      .put(`/api/v1/pharmacy/prescriptions/items/${itemId}/select-batch`)
      .set('Authorization', `Bearer ${saToken}`)
      .send({ stock_id: batches[1].id, override: true });
    expect(saNoReason.status).toBe(400);

    // Super Admin with reason -> 200 & audit log created
    const saOk = await request(app)
      .put(`/api/v1/pharmacy/prescriptions/items/${itemId}/select-batch`)
      .set('Authorization', `Bearer ${saToken}`)
      .send({ stock_id: batches[1].id, override: true, reason: 'Primary batch label smudged' });
    expect(saOk.status).toBe(200);
    expect(saOk.body.data.selected_batch_id).toBe(batches[1].id);

    const audit = await db.query(
      `SELECT * FROM audit_logs WHERE module = 'Pharmacy FEFO Override' AND record_id = $1 ORDER BY id DESC LIMIT 1`,
      [String(itemId)]
    );
    expect(audit.rows.length).toBe(1);
    expect(audit.rows[0].remarks).toBe('Primary batch label smudged');
    expect(rxId).toBeGreaterThan(0);
  });

  it('supports Mark Unavailable with audit, Save Draft without batch, partial dispense, and later completion without double deduction', async () => {
    const { medId: fullMed, batches: fullBatches } = await createMed('PulsatillaFull', '200C', [
      { batchNo: 'PUL-2027', expiryDate: '2027-06-01', qty: 20 }
    ]);
    const { medId: lowMed, batches: lowBatches } = await createMed('SulphurLow', '1M', [
      { batchNo: 'SUL-2027', expiryDate: '2027-09-01', qty: 2 }
    ]);
    const { medId: outMed } = await createMed('LycoOut', '30C', []);

    const { rxId, itemIds } = await seedProCompletedRx([
      { medId: fullMed, qty: 2 },
      { medId: lowMed, qty: 5 },
      { medId: outMed, qty: 3 }
    ]);
    const [itFull, itLow, itOut] = itemIds;

    // 1. Mark Unavailable without reason -> 400
    const badUnavail = await request(app)
      .put(`/api/v1/pharmacy/prescriptions/items/${itOut}/status`)
      .set('Authorization', `Bearer ${ph1Token}`)
      .send({ dispense_status: 'unavailable' });
    expect(badUnavail.status).toBe(400);

    // 2. Mark Unavailable with reason -> 200 & audit log
    const goodUnavail = await request(app)
      .put(`/api/v1/pharmacy/prescriptions/items/${itOut}/status`)
      .set('Authorization', `Bearer ${ph1Token}`)
      .send({ dispense_status: 'unavailable', hold_reason: 'Out of stock: restocking tomorrow' });
    expect(goodUnavail.status).toBe(200);

    // 3. Save draft even for items without stock_id & partial qty edit
    const draftRes = await request(app)
      .post(`/api/v1/pharmacy/prescriptions/${rxId}/dispense/draft`)
      .set('Authorization', `Bearer ${ph1Token}`)
      .send({
        items: [
          { item_id: itFull, stock_id: fullBatches[0].id, dispense_quantity: 2 },
          { item_id: itLow, stock_id: lowBatches[0].id, dispense_quantity: 2 },
          { item_id: itOut, stock_id: null, dispense_quantity: 3, dispense_status: 'unavailable', hold_reason: 'Out of stock: restocking tomorrow' }
        ]
      });
    expect(draftRes.status).toBe(200);

    // 4. Notify Doctor creates clarification & audit log
    const clarRes = await request(app)
      .post('/api/v1/pharmacy/clarifications')
      .set('Authorization', `Bearer ${ph1Token}`)
      .send({
        prescription_id: rxId,
        prescription_item_id: itOut,
        issue_type: 'medicine_unavailable',
        priority: 'high',
        description: 'Lyco 30C out of stock at counter'
      });
    expect(clarRes.status).toBe(201);

    // 5. Partial dispense (full item 1 = 2, low item 2 = 2 of 5) -> partially_dispensed
    const partialDisp = await request(app)
      .post(`/api/v1/pharmacy/prescriptions/${rxId}/dispense/complete`)
      .set('Authorization', `Bearer ${ph1Token}`)
      .send({
        items: [
          { item_id: itFull, stock_id: fullBatches[0].id, dispense_quantity: 2 },
          { item_id: itLow, stock_id: lowBatches[0].id, dispense_quantity: 2 }
        ]
      });
    expect(partialDisp.status).toBe(200);
    expect(partialDisp.body.data.pharmacy_status).toBe('partially_dispensed');

    // Verify stock deducted properly
    const stkFull = await db.query(`SELECT quantity FROM medicine_stock WHERE id = $1`, [fullBatches[0].id]);
    const stkLow = await db.query(`SELECT quantity FROM medicine_stock WHERE id = $1`, [lowBatches[0].id]);
    expect(stkFull.rows[0].quantity).toBe(18);
    expect(stkLow.rows[0].quantity).toBe(0);

    // 6. Add restock batches for lowMed & outMed, resume item 3, and finish remaining without double-deducting item 1
    await request(app).post('/api/v1/pharmacy/stock').set('Authorization', `Bearer ${ph1Token}`).send({
      medicine_id: lowMed, batch_number: 'SUL-RESTOCK', expiry_date: '2027-11-01', quantity: 10
    });
    await request(app).post('/api/v1/pharmacy/stock').set('Authorization', `Bearer ${ph1Token}`).send({
      medicine_id: outMed, batch_number: 'LYC-RESTOCK', expiry_date: '2027-11-01', quantity: 10
    });

    await request(app)
      .put(`/api/v1/pharmacy/prescriptions/items/${itOut}/status`)
      .set('Authorization', `Bearer ${ph1Token}`)
      .send({ dispense_status: 'pending', hold_reason: null });

    const finalDisp = await request(app)
      .post(`/api/v1/pharmacy/prescriptions/${rxId}/dispense/complete`)
      .set('Authorization', `Bearer ${ph1Token}`)
      .send({});
    expect(finalDisp.status).toBe(200);
    expect(finalDisp.body.data.pharmacy_status).toBe('dispensed');

    // Item 1 was NOT deducted a second time!
    const stkFullAfter = await db.query(`SELECT quantity FROM medicine_stock WHERE id = $1`, [fullBatches[0].id]);
    expect(stkFullAfter.rows[0].quantity).toBe(18);

    // Duplicate dispense on completed prescription blocked -> 400
    const dupDisp = await request(app)
      .post(`/api/v1/pharmacy/prescriptions/${rxId}/dispense/complete`)
      .set('Authorization', `Bearer ${ph1Token}`)
      .send({});
    expect(dupDisp.status).toBe(400);
  });

  it('blocks non-pharmacy roles, cross-branch access, cancelled Rx, and empty dispensable batches', async () => {
    const { medId } = await createMed('ArnicaBlock', '30C', []);
    const { rxId, itemIds } = await seedProCompletedRx([{ medId, qty: 2 }], { branchId: 1 });

    // Cross-branch Pharmacy (branch 2) -> 403 across endpoints
    const b2Proc = await request(app).get(`/api/v1/pharmacy/prescriptions/${rxId}/process`).set('Authorization', `Bearer ${ph2Token}`);
    expect(b2Proc.status).toBe(403);

    const b2Chk = await request(app).get(`/api/v1/pharmacy/prescriptions/${rxId}/stock-check`).set('Authorization', `Bearer ${ph2Token}`);
    expect(b2Chk.status).toBe(403);

    const b2Status = await request(app).put(`/api/v1/pharmacy/prescriptions/items/${itemIds[0]}/status`).set('Authorization', `Bearer ${ph2Token}`).send({ dispense_status: 'unavailable', hold_reason: 'x' });
    expect(b2Status.status).toBe(403);

    const b2Clar = await request(app).post('/api/v1/pharmacy/clarifications').set('Authorization', `Bearer ${ph2Token}`).send({ prescription_id: rxId, issue_type: 'medicine_unavailable', description: 'test' });
    expect(b2Clar.status).toBe(403);

    const b2Draft = await request(app).post(`/api/v1/pharmacy/prescriptions/${rxId}/dispense/draft`).set('Authorization', `Bearer ${ph2Token}`).send({ items: [] });
    expect(b2Draft.status).toBe(403);

    // Non-pharmacy role (PRO) -> 403
    const proProc = await request(app).get(`/api/v1/pharmacy/prescriptions/${rxId}/process`).set('Authorization', `Bearer ${proToken}`);
    expect(proProc.status).toBe(403);

    // Nothing dispensable -> 422
    const emptyDisp = await request(app).post(`/api/v1/pharmacy/prescriptions/${rxId}/dispense/complete`).set('Authorization', `Bearer ${ph1Token}`).send({ items: [] });
    expect(emptyDisp.status).toBe(422);

    // Cancelled Rx -> 400
    await db.query(`UPDATE prescriptions SET pharmacy_status = 'cancelled' WHERE id = $1`, [rxId]);
    const cancelDisp = await request(app).post(`/api/v1/pharmacy/prescriptions/${rxId}/dispense/complete`).set('Authorization', `Bearer ${ph1Token}`).send({});
    expect(cancelDisp.status).toBe(400);
  });
});
