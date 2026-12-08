const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const db = require('../src/db');

describe('PRO Patient Queue — Completed Tab & Full Visit Record Suite', () => {
  let proBranch1UserId;
  let proBranch1Token;
  let proBranch2Token;
  let superAdminToken;
  let docToken;
  let recToken;

  let doctorId;
  let medicineId;

  const createdPatientIds = [];
  const createdUserIds = [];

  beforeAll(async () => {
    const hash = await bcrypt.hash('TestPass@123', 10);
    const uniq = String(Date.now()).slice(-6);

    const createUser = async (username, role, fullName, branchId) => {
      const ins = await db.query(
        `INSERT INTO users (employee_id, full_name, mobile_number, email, gender, username, password_hash, role, status, branch_id)
         VALUES ($1, $2, $3, $4, 'male', $5, $6, $7, 'active', $8) RETURNING user_id`,
        [`EMP_CQ_${username}_${uniq}`, fullName, `97${uniq}${String(createdUserIds.length).padStart(2, '0')}`.slice(0, 10), `${username}_${uniq}@wecare.test`, `${username}_${uniq}`, hash, role, branchId]
      );
      createdUserIds.push(ins.rows[0].user_id);
      const login = await request(app).post('/api/v1/auth/login').send({ username: `${username}_${uniq}`, password: 'TestPass@123' });
      return { userId: ins.rows[0].user_id, token: login.body.data.token };
    };

    const sa = await createUser('cq_sa', 'super_admin', 'CQ Super Admin', 1);
    const p1 = await createUser('cq_pro1', 'pro_manager', 'CQ PRO Branch 1', 1);
    const p2 = await createUser('cq_pro2', 'pro_manager', 'CQ PRO Branch 2', 2);
    const doc = await createUser('cq_doc', 'doctor', 'Dr. CQ Tester', 1);
    const rec = await createUser('cq_rec', 'receptionist', 'CQ Receptionist', 1);

    superAdminToken = sa.token;
    proBranch1UserId = p1.userId;
    proBranch1Token = p1.token;
    proBranch2Token = p2.token;
    docToken = doc.token;
    recToken = rec.token;

    // Ensure doctor profile & a sample medicine exist
    const existingDoc = await db.query('SELECT doctor_id FROM doctors WHERE user_id = $1 LIMIT 1', [doc.userId]);
    if (existingDoc.rows.length > 0) {
      doctorId = existingDoc.rows[0].doctor_id;
    } else {
      const dIns = await db.query(
        `INSERT INTO doctors (user_id, doctor_code, specialization, qualification, branch_id) VALUES ($1, $2, 'Homeopathy', 'BHMS', 1) RETURNING doctor_id`,
        [doc.userId, `DOC_CQ_${uniq}`]
      );
      doctorId = dIns.rows[0].doctor_id;
    }

    const mRes = await db.query(`SELECT id FROM medicine_master WHERE status != 'deleted' LIMIT 1`);
    medicineId = mRes.rows[0]?.id || null;
  });

  afterAll(async () => {
    if (createdPatientIds.length > 0) {
      await db.query('DELETE FROM due_patients WHERE patient_id = ANY($1)', [createdPatientIds]);
      await db.query('DELETE FROM payments WHERE patient_id = ANY($1)', [createdPatientIds]);
      await db.query('DELETE FROM bill_items WHERE bill_id IN (SELECT bill_id FROM bills WHERE patient_id = ANY($1))', [createdPatientIds]);
      await db.query('DELETE FROM treatment_plans WHERE patient_id = ANY($1)', [createdPatientIds]);
      await db.query('DELETE FROM prescription_items WHERE prescription_id IN (SELECT id FROM prescriptions WHERE patient_id = ANY($1))', [createdPatientIds]);
      await db.query('DELETE FROM prescriptions WHERE patient_id = ANY($1)', [createdPatientIds]);
      await db.query('DELETE FROM consultations WHERE patient_id = ANY($1)', [createdPatientIds]);
      await db.query('DELETE FROM bills WHERE patient_id = ANY($1)', [createdPatientIds]);
      await db.query('DELETE FROM appointments WHERE patient_id = ANY($1)', [createdPatientIds]);
      await db.query('DELETE FROM patients WHERE patient_id = ANY($1)', [createdPatientIds]);
    }
    if (createdUserIds.length > 0) {
      await db.query('DELETE FROM doctors WHERE user_id = ANY($1)', [createdUserIds]);
      await db.query('DELETE FROM receptionist_permissions WHERE user_id = ANY($1)', [createdUserIds]);
      await db.query('DELETE FROM login_logs WHERE user_id = ANY($1)', [createdUserIds]);
      await db.query('DELETE FROM users WHERE user_id = ANY($1)', [createdUserIds]);
    }
  });

  async function seedVisit({ nameSuffix, branchId = 1, apptStatus = 'pro_completed', withPlan = true, withRx = true, billAmount = 5000, paidAmount = 5000, linkApptOnBill = true }) {
    const uniq = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const mob = `9${String(Date.now()).slice(-7)}${String(createdPatientIds.length).padStart(2, '0')}`;
    const ptRes = await db.query(
      `INSERT INTO patients (full_name, registration_id, mobile_number, age, gender, branch_id)
       VALUES ($1, $2, $3, 34, 'male', $4) RETURNING patient_id`,
      [`CQ Patient ${nameSuffix}`, `REG-CQ-${uniq}`, mob, branchId]
    );
    const patientId = ptRes.rows[0].patient_id;
    createdPatientIds.push(patientId);

    const apptRes = await db.query(
      `INSERT INTO appointments (patient_id, doctor_id, appointment_type, appointment_date, appointment_time, status, branch_id)
       VALUES ($1, $2, 'new', CURRENT_DATE, '10:30', $3, $4) RETURNING appointment_id`,
      [patientId, doctorId, apptStatus, branchId]
    );
    const appointmentId = apptRes.rows[0].appointment_id;

    const consultRes = await db.query(
      `INSERT INTO consultations (appointment_id, patient_id, doctor_id, status, chief_complaint, primary_diagnosis_text, doctor_notes, branch_id)
       VALUES ($1, $2, $3, 'completed', 'Headache', 'Migraine', 'SECRET DOCTOR NOTE', $4) RETURNING consultation_id`,
      [appointmentId, patientId, doctorId, branchId]
    );
    const consultationId = consultRes.rows[0].consultation_id;

    let tpId = null;
    if (withPlan) {
      const tpRes = await db.query(
        `INSERT INTO treatment_plans (consultation_id, patient_id, doctor_id, treatment_name, treatment_type, start_date, duration, duration_unit, frequency, instructions, status, billing_status, branch_id)
         VALUES ($1, $2, $3, 'Constitutional Care', 'Chronic', CURRENT_DATE, 30, 'days', 'Weekly review', 'Take warm water', 'active', 'billed', $4) RETURNING treatment_id`,
        [consultationId, patientId, doctorId, branchId]
      );
      tpId = tpRes.rows[0].treatment_id;
    }

    if (withRx && medicineId) {
      const rxRes = await db.query(
        `INSERT INTO prescriptions (patient_id, doctor_id, appointment_id, consultation_id, pharmacy_status, branch_id)
         VALUES ($1, $2, $3, $4, 'dispensed', $5) RETURNING id`,
        [patientId, doctorId, appointmentId, consultationId, branchId]
      );
      await db.query(
        `INSERT INTO prescription_items (prescription_id, medicine_id, dosage, frequency, duration_days, quantity, special_instructions)
         VALUES ($1, $2, '4 pills', '1-0-1', 15, 30, 'Before food')`,
        [rxRes.rows[0].id, medicineId]
      );
    }

    let billId = null;
    if (billAmount > 0) {
      const bRes = await db.query(
        `INSERT INTO bills (bill_number, patient_id, doctor_id, bill_type, created_by, amount, discount_amount, final_amount, status, branch_id, appointment_id)
         VALUES ($1, $2, $3, 'treatment', $4, $5, 0, $5, 'created', $6, $7) RETURNING bill_id`,
        [`BILL-CQ-${uniq}`, patientId, doctorId, proBranch1UserId, billAmount, branchId, linkApptOnBill ? appointmentId : null]
      );
      billId = bRes.rows[0].bill_id;
      await db.query(
        `INSERT INTO bill_items (bill_id, charge_type, description, amount, treatment_plan_id)
         VALUES ($1, 'Treatment', 'Constitutional Care', $2, $3)`,
        [billId, billAmount, tpId]
      );
      if (tpId) {
        await db.query(`UPDATE treatment_plans SET billed_in_bill_id = $1 WHERE treatment_id = $2`, [billId, tpId]);
      }

      if (paidAmount > 0) {
        await db.query(
          `INSERT INTO payments (bill_id, patient_id, amount, payment_method, status, received_by, branch_id)
           VALUES ($1, $2, $3, 'upi', 'success', $4, $5)`,
          [billId, patientId, paidAmount, proBranch1UserId, branchId]
        );
      }

      if (paidAmount < billAmount) {
        await db.query(
          `INSERT INTO due_patients (patient_id, bill_id, due_amount, status, branch_id)
           VALUES ($1, $2, $3, 'partially_paid', $4)`,
          [patientId, billId, billAmount - paidAmount, branchId]
        );
      }
    }

    return { patientId, appointmentId, billId, regId: ptRes.rows[0].registration_id };
  }

  test('1. Role security: non-PRO roles receive 403 Forbidden on completed queue and visit record', async () => {
    for (const badToken of [docToken, recToken]) {
      const qRes = await request(app).get('/api/v1/pro/queue?status=completed').set('Authorization', `Bearer ${badToken}`);
      expect(qRes.status).toBe(403);

      const rRes = await request(app).get('/api/v1/pro/queue/1/record').set('Authorization', `Bearer ${badToken}`);
      expect(rRes.status).toBe(403);
    }
  });

  test('2. Fully paid visits (and old unlinked bills) appear in Completed; partial and unpaid visits do NOT', async () => {
    const paidLinked = await seedVisit({ nameSuffix: 'PaidLinked', billAmount: 5000, paidAmount: 5000, linkApptOnBill: true });
    const paidLegacy = await seedVisit({ nameSuffix: 'PaidLegacy', billAmount: 3000, paidAmount: 3000, linkApptOnBill: false });
    const partialInProg = await seedVisit({ nameSuffix: 'PartialInProg', apptStatus: 'pro_pending', billAmount: 5000, paidAmount: 2000 });
    const partialHandedOff = await seedVisit({ nameSuffix: 'PartialHandedOff', apptStatus: 'pro_completed', billAmount: 4000, paidAmount: 1500 });
    const unpaid = await seedVisit({ nameSuffix: 'Unpaid', apptStatus: 'pro_completed', billAmount: 2500, paidAmount: 0 });
    const emptyPlanAndRx = await seedVisit({ nameSuffix: 'MinimalVisit', withPlan: false, withRx: false, billAmount: 1200, paidAmount: 1200 });

    // Completed queue
    const res = await request(app)
      .get('/api/v1/pro/queue?status=completed&limit=100')
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.pagination).toBeDefined();

    const completedIds = res.body.data.map((r) => r.appointment_id);
    expect(completedIds).toContain(paidLinked.appointmentId);
    expect(completedIds).toContain(paidLegacy.appointmentId);
    expect(completedIds).toContain(emptyPlanAndRx.appointmentId);
    expect(completedIds).not.toContain(partialInProg.appointmentId);
    expect(completedIds).not.toContain(partialHandedOff.appointmentId);
    expect(completedIds).not.toContain(unpaid.appointmentId);

    // Existing tabs still show in-progress partial patient and NOT completed ones
    const inProgRes = await request(app)
      .get('/api/v1/pro/queue?status=in_progress')
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(inProgRes.status).toBe(200);
    const inProgIds = inProgRes.body.data.map((r) => r.appointment_id);
    expect(inProgIds).toContain(partialInProg.appointmentId);
    expect(inProgIds).not.toContain(paidLinked.appointmentId);

    // Search by name and token
    const searchName = await request(app)
      .get('/api/v1/pro/queue?status=completed&search=PaidLegacy')
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(searchName.body.data.map((r) => r.appointment_id)).toContain(paidLegacy.appointmentId);

    const searchToken = await request(app)
      .get(`/api/v1/pro/queue?status=completed&search=${paidLinked.appointmentId}`)
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(searchToken.body.data.map((r) => r.appointment_id)).toContain(paidLinked.appointmentId);

    // Pagination test
    const page1 = await request(app)
      .get('/api/v1/pro/queue?status=completed&page=1&limit=1&search=CQ Patient')
      .set('Authorization', `Bearer ${proBranch1Token}`);
    const page2 = await request(app)
      .get('/api/v1/pro/queue?status=completed&page=2&limit=1&search=CQ Patient')
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(page1.body.data.length).toBe(1);
    expect(page2.body.data.length).toBe(1);
    expect(page1.body.data[0].appointment_id).not.toBe(page2.body.data[0].appointment_id);
    expect(page1.body.pagination.total).toBeGreaterThanOrEqual(3);

    // Full read-only record endpoint
    const recRes = await request(app)
      .get(`/api/v1/pro/queue/${paidLinked.appointmentId}/record`)
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(recRes.status).toBe(200);
    expect(recRes.body.data.patient.full_name).toBe('CQ Patient PaidLinked');
    expect(recRes.body.data.treatment_plans.length).toBe(1);
    expect(recRes.body.data.treatment_plans[0].treatment_name).toBe('Constitutional Care');
    expect(parseFloat(recRes.body.data.treatment_plans[0].item_fee)).toBe(5000);
    if (medicineId) {
      expect(recRes.body.data.prescriptions.length).toBe(1);
      expect(recRes.body.data.prescriptions[0].items.length).toBe(1);
    }
    expect(recRes.body.data.payments.length).toBe(1);
    expect(recRes.body.data.financial_summary.payment_status).toBe('paid');
    expect(recRes.body.data.visit.consultation.doctor_notes).toBeUndefined();

    // Minimal visit with no plan or Rx succeeds cleanly
    const minRes = await request(app)
      .get(`/api/v1/pro/queue/${emptyPlanAndRx.appointmentId}/record`)
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(minRes.status).toBe(200);
    expect(minRes.body.data.treatment_plans).toEqual([]);
    expect(minRes.body.data.prescriptions).toEqual([]);

    // Branch isolation: branch 2 PRO cannot see branch 1 completed records or fetch record detail
    const b2Queue = await request(app)
      .get('/api/v1/pro/queue?status=completed')
      .set('Authorization', `Bearer ${proBranch2Token}`);
    expect(b2Queue.status).toBe(200);
    expect(b2Queue.body.data.map((r) => r.appointment_id)).not.toContain(paidLinked.appointmentId);

    const b2Rec = await request(app)
      .get(`/api/v1/pro/queue/${paidLinked.appointmentId}/record`)
      .set('Authorization', `Bearer ${proBranch2Token}`);
    expect(b2Rec.status).toBe(403);

    // Super admin has access across branch 1 record too
    const saRec = await request(app)
      .get(`/api/v1/pro/queue/${paidLinked.appointmentId}/record`)
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(saRec.status).toBe(200);
  });
});
