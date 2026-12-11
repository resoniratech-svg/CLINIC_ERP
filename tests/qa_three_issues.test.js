const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../src/app');
const db = require('../src/db');
const { sanitizeBranchContact, CLINIC_INFO } = require('../src/config/clinicInfo');

describe('QA Three Issues Integration Suite (Address Sync, Dispense Sheet Reprint, Visit-Scoped PRO Billing)', () => {
  let proToken;
  let pharmaToken;
  let otherBranchPharmaToken;
  let doctorToken;
  let adminToken;
  let createdPatientIds = [];
  let createdMedId = null;

  beforeAll(async () => {
    const secret = process.env.JWT_SECRET || 'your_super_secret_jwt_key_here';
    const proU = await db.query(`SELECT user_id, username, role, branch_id, full_name FROM users WHERE role = 'pro_manager' AND status = 'active' LIMIT 1`);
    const phU = await db.query(`SELECT user_id, username, role, branch_id, full_name FROM users WHERE role = 'pharmacy' AND status = 'active' ORDER BY branch_id ASC LIMIT 1`);
    const docU = await db.query(`SELECT u.user_id, u.username, u.role, u.branch_id, u.full_name, d.doctor_id FROM users u JOIN doctors d ON u.user_id = d.user_id WHERE u.status = 'active' LIMIT 1`);
    const saU = await db.query(`SELECT user_id, username, role, branch_id, full_name FROM users WHERE role = 'super_admin' AND status = 'active' LIMIT 1`);

    proToken = jwt.sign(proU.rows[0], secret, { expiresIn: '1h' });
    pharmaToken = jwt.sign(phU.rows[0], secret, { expiresIn: '1h' });
    otherBranchPharmaToken = jwt.sign({ ...phU.rows[0], branch_id: 2 }, secret, { expiresIn: '1h' });
    doctorToken = jwt.sign(docU.rows[0], secret, { expiresIn: '1h' });
    adminToken = jwt.sign(saU.rows[0], secret, { expiresIn: '1h' });
  });

  afterAll(async () => {
    try {
      if (createdPatientIds.length > 0) {
        await db.query(`DELETE FROM prescription_dispense_slips WHERE prescription_id IN (SELECT id FROM prescriptions WHERE patient_id = ANY($1))`, [createdPatientIds]);
        await db.query(`DELETE FROM audit_logs WHERE action LIKE '%Dispense Sheet%'`);
        await db.query(`DELETE FROM stock_transactions WHERE reference LIKE 'Rx #%' AND medicine_id = $1`, [createdMedId]);
        await db.query(`DELETE FROM prescription_items WHERE prescription_id IN (SELECT id FROM prescriptions WHERE patient_id = ANY($1))`, [createdPatientIds]);
        await db.query(`DELETE FROM prescriptions WHERE patient_id = ANY($1)`, [createdPatientIds]);
        await db.query(`DELETE FROM due_patients WHERE patient_id = ANY($1)`, [createdPatientIds]);
        await db.query(`DELETE FROM payments WHERE patient_id = ANY($1)`, [createdPatientIds]);
        await db.query(`DELETE FROM bill_items WHERE bill_id IN (SELECT bill_id FROM bills WHERE patient_id = ANY($1))`, [createdPatientIds]);
        await db.query(`DELETE FROM bills WHERE patient_id = ANY($1)`, [createdPatientIds]);
        await db.query(`DELETE FROM packages WHERE patient_id = ANY($1)`, [createdPatientIds]);
        await db.query(`DELETE FROM treatment_plans WHERE patient_id = ANY($1)`, [createdPatientIds]);
        await db.query(`DELETE FROM consultations WHERE patient_id = ANY($1)`, [createdPatientIds]);
        await db.query(`DELETE FROM appointments WHERE patient_id = ANY($1)`, [createdPatientIds]);
        await db.query(`DELETE FROM patients WHERE patient_id = ANY($1)`, [createdPatientIds]);
      }
      if (createdMedId) {
        await db.query(`DELETE FROM medicine_stock WHERE medicine_id = $1`, [createdMedId]);
        await db.query(`DELETE FROM medicine_master WHERE id = $1`, [createdMedId]);
      }
    } catch (err) {
      console.error('Cleanup notice:', err.message);
    }
  });

  test('Issue 1: sanitizeBranchContact strips legacy Hyderabad/9876543210 placeholders and hospital_settings returns Karimnagar info', async () => {
    const sanitized = sanitizeBranchContact({
      branch_name: 'Karimnagar Main Branch',
      branch_address: 'Hyderabad, Telangana',
      branch_phone: '9876543210',
      branch_email: null
    });
    expect(sanitized.branch_address).toBe(CLINIC_INFO.fullAddress);
    expect(sanitized.branch_phone).toBe(CLINIC_INFO.phoneDisplay);
    expect(sanitized.branch_email).toBe(CLINIC_INFO.email);

    const hsRes = await request(app)
      .get('/api/v1/settings/hospital')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(hsRes.status).toBe(200);
    expect(hsRes.body.data.hospital_address).toContain('6-6-576');
    expect(hsRes.body.data.hospital_phone).toContain('70366 70881');
    expect(hsRes.body.data.hospital_email).toBe('doctor@wecarehomeopathy.com');
  });

  test('Issue 2: Partial + Full Dispense saves multi-round dispense slips, supports reprints & audit logs, and blocks cross-branch/non-pharmacy', async () => {
    const medRes = await db.query(
      `INSERT INTO medicine_master (medicine_name, generic_name, strength, unit, status)
       VALUES ('QA-Belladonna-SheetTest', 'Belladonna', '200C', 'bottles', 'active') RETURNING id`
    );
    createdMedId = medRes.rows[0].id;
    await db.query(
      `INSERT INTO medicine_stock (medicine_id, batch_number, quantity, expiry_date, branch_id)
       VALUES ($1, 'QA-BATCH-01', 10, CURRENT_DATE + INTERVAL '180 days', 1)`,
      [createdMedId]
    );

    const ptRes = await db.query(
      `INSERT INTO patients (full_name, mobile_number, age, gender, branch_id, registration_id)
       VALUES ('QA Dispense Patient', '7036670001', 34, 'female', 1, 'REG-QA-DISP1') RETURNING patient_id`
    );
    const ptId = ptRes.rows[0].patient_id;
    createdPatientIds.push(ptId);

    const docRow = await db.query(`SELECT doctor_id FROM doctors LIMIT 1`);
    const docId = docRow.rows[0].doctor_id;

    const apRes = await db.query(
      `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, appointment_type, status, branch_id)
       VALUES ($1, $2, CURRENT_DATE, '10:00:00', 'new', 'pro_completed', 1) RETURNING appointment_id`,
      [ptId, docId]
    );
    const apId = apRes.rows[0].appointment_id;

    const rxRes = await db.query(
      `INSERT INTO prescriptions (patient_id, doctor_id, appointment_id, pharmacy_status, branch_id)
       VALUES ($1, $2, $3, 'pending', 1) RETURNING id`,
      [ptId, docId, apId]
    );
    const rxId = rxRes.rows[0].id;

    // Also verify completed-visit dispensed Rx remains accessible via process & queue APIs (no 403)
    const completedApRes = await db.query(
      `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, appointment_type, status, branch_id)
       VALUES ($1, $2, CURRENT_DATE - INTERVAL '2 days', '09:00:00', 'new', 'completed', 1) RETURNING appointment_id`,
      [ptId, docId]
    );
    const completedRxRes = await db.query(
      `INSERT INTO prescriptions (patient_id, doctor_id, appointment_id, pharmacy_status, branch_id)
       VALUES ($1, $2, $3, 'dispensed', 1) RETURNING id`,
      [ptId, docId, completedApRes.rows[0].appointment_id]
    );
    const completedRxId = completedRxRes.rows[0].id;
    await db.query(
      `INSERT INTO prescription_items (prescription_id, medicine_id, dosage, frequency, duration_days, quantity, dispensed, dispensed_quantity, dispense_status, dispensed_at)
       VALUES ($1, $2, '4 globules', 'OD', 10, 2, true, 2, 'dispensed', NOW() - INTERVAL '2 days')`,
      [completedRxId, createdMedId]
    );
    const legacyProcRes = await request(app)
      .get(`/api/v1/pharmacy/prescriptions/${completedRxId}/process`)
      .set('Authorization', `Bearer ${pharmaToken}`);
    expect(legacyProcRes.status).toBe(200);
    const legacyQueueRes = await request(app)
      .get('/api/v1/pharmacy/queue?status=dispensed')
      .set('Authorization', `Bearer ${pharmaToken}`);
    expect(legacyQueueRes.status).toBe(200);
    expect(legacyQueueRes.body.data.some(r => r.prescription_id === completedRxId)).toBe(true);

    const piRes = await db.query(
      `INSERT INTO prescription_items (prescription_id, medicine_id, dosage, frequency, duration_days, quantity, dispense_status)
       VALUES ($1, $2, '4 globules', 'BD', 15, 4, 'pending') RETURNING id`,
      [rxId, createdMedId]
    );
    const piId = piRes.rows[0].id;

    // Round 1 partial dispense (2 of 4)
    const r1Res = await request(app)
      .post(`/api/v1/pharmacy/prescriptions/${rxId}/dispense/complete`)
      .set('Authorization', `Bearer ${pharmaToken}`)
      .send({ items: [{ item_id: piId, dispense_quantity: 2 }] });
    expect(r1Res.status).toBe(200);
    expect(r1Res.body.data.pharmacy_status).toBe('partially_dispensed');
    expect(r1Res.body.data.dispense_slip.round_number).toBe(1);

    // Round 2 remaining dispense (2 of 4)
    const r2Res = await request(app)
      .post(`/api/v1/pharmacy/prescriptions/${rxId}/dispense/complete`)
      .set('Authorization', `Bearer ${pharmaToken}`)
      .send({ items: [{ item_id: piId, dispense_quantity: 2 }] });
    expect(r2Res.status).toBe(200);
    expect(r2Res.body.data.pharmacy_status).toBe('dispensed');
    expect(r2Res.body.data.dispense_slip.round_number).toBe(2);

    // Fetch saved dispense slips
    const slipsRes = await request(app)
      .get(`/api/v1/pharmacy/prescriptions/${rxId}/dispense-slips`)
      .set('Authorization', `Bearer ${pharmaToken}`);
    expect(slipsRes.status).toBe(200);
    expect(slipsRes.body.data.slips.length).toBe(2);
    expect(slipsRes.body.data.prescription.branch_address).toContain('6-6-576');

    // Original print vs Reprint
    const p1 = await request(app)
      .post(`/api/v1/pharmacy/prescriptions/${rxId}/dispense-slips/print`)
      .set('Authorization', `Bearer ${pharmaToken}`)
      .send({ round_number: 1 });
    expect(p1.status).toBe(200);
    expect(p1.body.data.is_duplicate_reprint).toBe(false);

    const p2 = await request(app)
      .post(`/api/v1/pharmacy/prescriptions/${rxId}/dispense-slips/print`)
      .set('Authorization', `Bearer ${pharmaToken}`)
      .send({ round_number: 1 });
    expect(p2.status).toBe(200);
    expect(p2.body.data.is_duplicate_reprint).toBe(true);

    // Cross-branch pharmacy & non-pharmacy RBAC checks
    const crossRes = await request(app)
      .get(`/api/v1/pharmacy/prescriptions/${rxId}/dispense-slips`)
      .set('Authorization', `Bearer ${otherBranchPharmaToken}`);
    expect(crossRes.status).toBe(403);

    const docForbidden = await request(app)
      .get(`/api/v1/pharmacy/prescriptions/${rxId}/dispense-slips`)
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(docForbidden.status).toBe(403);
  });

  test('Issue 3: Multi-visit PRO billing isolates Visit 3 items, preserves Previous Visits history, blocks duplicate billing, and keeps Visit 3 checklist pending until billed', async () => {
    const ptRes = await db.query(
      `INSERT INTO patients (full_name, mobile_number, age, gender, branch_id, registration_id)
       VALUES ('QA MultiVisit Patient', '7036670002', 40, 'male', 1, 'REG-QA-MV1') RETURNING patient_id`
    );
    const ptId = ptRes.rows[0].patient_id;
    createdPatientIds.push(ptId);

    const docRow = await db.query(`SELECT doctor_id FROM doctors LIMIT 1`);
    const docId = docRow.rows[0].doctor_id;

    // Visit 1 (completed & billed & paid)
    const ap1 = (await db.query(
      `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, appointment_type, status, branch_id)
       VALUES ($1, $2, CURRENT_DATE - INTERVAL '10 days', '09:00:00', 'new', 'completed', 1) RETURNING appointment_id`,
      [ptId, docId]
    )).rows[0].appointment_id;
    const c1 = (await db.query(
      `INSERT INTO consultations (patient_id, appointment_id, doctor_id, primary_diagnosis_text, status, branch_id)
       VALUES ($1, $2, $3, 'Visit 1 Sinusitis', 'completed', 1) RETURNING consultation_id`,
      [ptId, ap1, docId]
    )).rows[0].consultation_id;
    const tp1 = (await db.query(
      `INSERT INTO treatment_plans (consultation_id, patient_id, doctor_id, treatment_name, treatment_type, start_date, duration, duration_unit, status, billing_status, branch_id)
       VALUES ($1, $2, $3, 'Visit 1 Sinus Plan', 'homeopathy', CURRENT_DATE - INTERVAL '10 days', 30, 'days', 'active', 'billed', 1) RETURNING treatment_id`,
      [c1, ptId, docId]
    )).rows[0].treatment_id;
    const bill1 = (await db.query(
      `INSERT INTO bills (bill_number, patient_id, doctor_id, bill_type, amount, final_amount, created_by, branch_id, status, appointment_id)
       VALUES ('BILL-QA-V1', $1, $2, 'treatment', 1500, 1500, 1, 1, 'created', $3) RETURNING bill_id`,
      [ptId, docId, ap1]
    )).rows[0].bill_id;
    await db.query(`UPDATE treatment_plans SET billed_in_bill_id = $1 WHERE treatment_id = $2`, [bill1, tp1]);
    await db.query(`INSERT INTO bill_items (bill_id, charge_type, description, amount, treatment_plan_id) VALUES ($1, 'Treatment', 'Visit 1 Sinus Plan', 1500, $2)`, [bill1, tp1]);
    await db.query(`INSERT INTO payments (patient_id, bill_id, payment_method, amount, status, received_by, branch_id) VALUES ($1, $2, 'cash', 1500, 'success', 1, 1)`, [ptId, bill1]);

    // Visit 2 (completed with 1 unbilled treatment plan)
    const ap2 = (await db.query(
      `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, appointment_type, status, branch_id)
       VALUES ($1, $2, CURRENT_DATE - INTERVAL '5 days', '11:00:00', 'followup', 'pro_completed', 1) RETURNING appointment_id`,
      [ptId, docId]
    )).rows[0].appointment_id;
    const c2 = (await db.query(
      `INSERT INTO consultations (patient_id, appointment_id, doctor_id, primary_diagnosis_text, status, branch_id)
       VALUES ($1, $2, $3, 'Visit 2 Allergy', 'completed', 1) RETURNING consultation_id`,
      [ptId, ap2, docId]
    )).rows[0].consultation_id;
    const tp2Unbilled = (await db.query(
      `INSERT INTO treatment_plans (consultation_id, patient_id, doctor_id, treatment_name, treatment_type, start_date, duration, duration_unit, status, billing_status, branch_id)
       VALUES ($1, $2, $3, 'Visit 2 Unbilled Booster', 'homeopathy', CURRENT_DATE - INTERVAL '5 days', 15, 'days', 'active', 'awaiting_billing', 1) RETURNING treatment_id`,
      [c2, ptId, docId]
    )).rows[0].treatment_id;

    // Visit 3 (current visit, doctor_completed, not billed yet)
    const ap3 = (await db.query(
      `INSERT INTO appointments (patient_id, doctor_id, appointment_date, appointment_time, appointment_type, status, branch_id)
       VALUES ($1, $2, CURRENT_DATE, '12:00:00', 'followup', 'doctor_completed', 1) RETURNING appointment_id`,
      [ptId, docId]
    )).rows[0].appointment_id;
    const c3 = (await db.query(
      `INSERT INTO consultations (patient_id, appointment_id, doctor_id, primary_diagnosis_text, status, branch_id)
       VALUES ($1, $2, $3, 'Visit 3 Maintenance', 'completed', 1) RETURNING consultation_id`,
      [ptId, ap3, docId]
    )).rows[0].consultation_id;
    const tp3Current = (await db.query(
      `INSERT INTO treatment_plans (consultation_id, patient_id, doctor_id, treatment_name, treatment_type, start_date, duration, duration_unit, status, billing_status, branch_id)
       VALUES ($1, $2, $3, 'Visit 3 Current Plan', 'homeopathy', CURRENT_DATE, 30, 'days', 'active', 'awaiting_billing', 1) RETURNING treatment_id`,
      [c3, ptId, docId]
    )).rows[0].treatment_id;

    // Verify Overview scopes current_visit ONLY to Visit 3
    const ovRes = await request(app)
      .get(`/api/v1/pro/patients/${ptId}/overview`)
      .set('Authorization', `Bearer ${proToken}`);
    expect(ovRes.status).toBe(200);
    expect(ovRes.body.data.current_visit.appointment_id).toBe(ap3);
    expect(ovRes.body.data.current_visit.treatment_plans.map(t => t.treatment_id)).toEqual([tp3Current]);
    expect(ovRes.body.data.previous_visits.length).toBe(2);
    expect(ovRes.body.data.history.appointments.length).toBe(3);

    // Verify Checklist is PENDING on Visit 3 even though Visit 1 was paid!
    const chkRes = await request(app)
      .get(`/api/v1/pro/patients/${ptId}/checklist`)
      .set('Authorization', `Bearer ${proToken}`);
    expect(chkRes.status).toBe(200);
    expect(chkRes.body.data.checklist.billing_completed).toBe(false);
    expect(chkRes.body.data.checklist.payment_or_due_recorded).toBe(false);

    // Attempt duplicate billing of Visit 1 plan -> 409 Conflict
    const dupRes = await request(app)
      .post('/api/v1/pro/bills')
      .set('Authorization', `Bearer ${proToken}`)
      .send({
        patient_id: ptId,
        appointment_id: ap3,
        bill_type: 'treatment',
        treatment_plan_ids: [tp1],
        items: [{ item_name: 'Visit 1 Sinus Plan', charge_type: 'Treatment', quantity: 1, unit_price: 1500, treatment_plan_id: tp1 }]
      });
    expect(dupRes.status).toBe(409);

    // Create bill for Visit 3 current plan (+ explicitly unbilled Visit 2 test not included first -> only Visit 3)
    const createRes = await request(app)
      .post('/api/v1/pro/bills')
      .set('Authorization', `Bearer ${proToken}`)
      .send({
        patient_id: ptId,
        appointment_id: ap3,
        bill_type: 'treatment',
        treatment_plan_ids: [tp3Current],
        items: [{ item_name: 'Visit 3 Current Plan', charge_type: 'Treatment', quantity: 1, unit_price: 2000, treatment_plan_id: tp3Current }]
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data.appointment_id).toBe(ap3);

    // Checklist gate 5 now flips true cleanly; gate 6 still pending until paid
    const chkResAfter = await request(app)
      .get(`/api/v1/pro/patients/${ptId}/checklist`)
      .set('Authorization', `Bearer ${proToken}`);
    expect(chkResAfter.body.data.checklist.billing_completed).toBe(true);
    expect(chkResAfter.body.data.checklist.payment_or_due_recorded).toBe(false);
  });
});
