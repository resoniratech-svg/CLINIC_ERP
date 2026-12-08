const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const db = require('../src/db');

describe('PRO Checklist Clickable Workflow, Partial Payment Handoff & Branch Isolation', () => {
  let proBranch1Token;
  let proBranch2Token;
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
        [`EMP_PC_${username}_${uniq}`, fullName, `96${uniq}${String(createdUserIds.length).padStart(2, '0')}`.slice(0, 10), `${username}_${uniq}@wecare.test`, `${username}_${uniq}`, hash, role, branchId]
      );
      createdUserIds.push(ins.rows[0].user_id);
      const login = await request(app).post('/api/v1/auth/login').send({ username: `${username}_${uniq}`, password: 'TestPass@123' });
      return { userId: ins.rows[0].user_id, token: login.body.data.token };
    };

    const p1 = await createUser('pc_pro1', 'pro_manager', 'PC PRO Branch 1', 1);
    const p2 = await createUser('pc_pro2', 'pro_manager', 'PC PRO Branch 2', 2);
    const doc = await createUser('pc_doc', 'doctor', 'Dr. PC Tester', 1);
    const rec = await createUser('pc_rec', 'receptionist', 'PC Receptionist', 1);

    proBranch1Token = p1.token;
    proBranch2Token = p2.token;
    docToken = doc.token;
    recToken = rec.token;

    const dIns = await db.query(
      `INSERT INTO doctors (user_id, doctor_code, specialization, qualification, branch_id) VALUES ($1, $2, 'Homeopathy', 'BHMS', 1) RETURNING doctor_id`,
      [doc.userId, `DOC_PC_${uniq}`]
    );
    doctorId = dIns.rows[0].doctor_id;

    const mRes = await db.query(`SELECT id FROM medicine_master WHERE status != 'deleted' LIMIT 1`);
    medicineId = mRes.rows[0].id;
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
      await db.query('DELETE FROM audit_logs WHERE user_id = ANY($1)', [createdUserIds]);
      await db.query('DELETE FROM doctors WHERE user_id = ANY($1)', [createdUserIds]);
      await db.query('DELETE FROM receptionist_permissions WHERE user_id = ANY($1)', [createdUserIds]);
      await db.query('DELETE FROM login_logs WHERE user_id = ANY($1)', [createdUserIds]);
      await db.query('DELETE FROM users WHERE user_id = ANY($1)', [createdUserIds]);
    }
  });

  async function seedDoctorCompletedPatient({ withConsultFeePaid = true, branchId = 1 } = {}) {
    const uniq = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const mob = `9${String(Date.now()).slice(-7)}${String(createdPatientIds.length).padStart(2, '0')}`;
    const ptRes = await db.query(
      `INSERT INTO patients (full_name, registration_id, mobile_number, age, gender, branch_id)
       VALUES ($1, $2, $3, 40, 'male', $4) RETURNING patient_id`,
      [`Checklist Test ${uniq}`, `REG-CHK-${uniq}`, mob, branchId]
    );
    const patientId = ptRes.rows[0].patient_id;
    createdPatientIds.push(patientId);

    const apptRes = await db.query(
      `INSERT INTO appointments (patient_id, doctor_id, appointment_type, appointment_date, appointment_time, status, branch_id)
       VALUES ($1, $2, 'new', CURRENT_DATE, '10:00:00', 'doctor_completed', $3) RETURNING appointment_id`,
      [patientId, doctorId, branchId]
    );
    const appointmentId = apptRes.rows[0].appointment_id;

    if (withConsultFeePaid) {
      const recUser = await db.query(`SELECT user_id FROM users WHERE user_id = ANY($1) AND role = 'receptionist' LIMIT 1`, [createdUserIds]);
      const consultBill = await db.query(
        `INSERT INTO bills (bill_number, patient_id, doctor_id, bill_type, created_by, amount, discount_amount, final_amount, status, branch_id, appointment_id)
         VALUES ($1, $2, $3, 'consultation', $4, 500, 0, 500, 'created', $5, $6) RETURNING bill_id`,
        [`INV-CON-${uniq}`, patientId, doctorId, recUser.rows[0].user_id, branchId, appointmentId]
      );
      await db.query(
        `INSERT INTO payments (bill_id, patient_id, payment_method, amount, received_by, status, branch_id)
         VALUES ($1, $2, 'cash', 500, $3, 'success', $4)`,
        [consultBill.rows[0].bill_id, patientId, recUser.rows[0].user_id, branchId]
      );
    }

    const consultRes = await db.query(
      `INSERT INTO consultations (appointment_id, patient_id, doctor_id, status, chief_complaint, primary_diagnosis_text, branch_id)
       VALUES ($1, $2, $3, 'completed', 'Allergy', 'Allergic Rhinitis', $4) RETURNING consultation_id`,
      [appointmentId, patientId, doctorId, branchId]
    );
    const consultationId = consultRes.rows[0].consultation_id;

    const tpRes = await db.query(
      `INSERT INTO treatment_plans (consultation_id, patient_id, doctor_id, treatment_name, treatment_type, start_date, duration, duration_unit, status, billing_status, branch_id)
       VALUES ($1, $2, $3, 'Constitutional Care', 'package', CURRENT_DATE, 6, 'months', 'active', 'awaiting_billing', $4) RETURNING treatment_id`,
      [consultationId, patientId, doctorId, branchId]
    );
    const treatmentId = tpRes.rows[0].treatment_id;

    const rxRes = await db.query(
      `INSERT INTO prescriptions (patient_id, doctor_id, appointment_id, consultation_id, pharmacy_status, branch_id)
       VALUES ($1, $2, $3, $4, 'pending', $5) RETURNING id`,
      [patientId, doctorId, appointmentId, consultationId, branchId]
    );
    await db.query(
      `INSERT INTO prescription_items (prescription_id, medicine_id, dosage, frequency, duration_days, quantity, dispense_status)
       VALUES ($1, $2, '4 drops', 'BD', 30, 1, 'pending')`,
      [rxRes.rows[0].id, medicineId]
    );

    return { patientId, appointmentId, treatmentId };
  }

  it('blocks handoff when invoice or treatment payment/due is missing (even if consultation fee was paid)', async () => {
    const { patientId, treatmentId } = await seedDoctorCompletedPatient({ withConsultFeePaid: true });

    // Before treatment invoice: gates 5 & 6 MUST be false
    const chk1 = await request(app)
      .get(`/api/v1/pro/patients/${patientId}/checklist`)
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(chk1.status).toBe(200);
    expect(chk1.body.data.checklist.doctor_consultation_completed).toBe(true);
    expect(chk1.body.data.checklist.diagnosis_reviewed).toBe(true);
    expect(chk1.body.data.checklist.prescription_reviewed).toBe(true);
    expect(chk1.body.data.checklist.treatment_package_confirmed).toBe(true);
    expect(chk1.body.data.checklist.billing_completed).toBe(false);
    expect(chk1.body.data.checklist.payment_or_due_recorded).toBe(false);
    expect(chk1.body.data.ready_for_pro_completion).toBe(false);

    // Attempt completePRO with no invoice -> 422
    const compNoBill = await request(app)
      .post(`/api/v1/pro/patients/${patientId}/complete`)
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(compNoBill.status).toBe(422);
    expect(compNoBill.body.data.missing_items).toEqual(
      expect.arrayContaining(['Treatment/Package billing invoice', 'Payment collection or recorded outstanding due balance'])
    );

    // Generate treatment invoice with 0 paid
    const billRes = await request(app)
      .post('/api/v1/pro/bills')
      .set('Authorization', `Bearer ${proBranch1Token}`)
      .send({
        patient_id: patientId,
        doctor_id: doctorId,
        bill_type: 'treatment',
        treatment_plan_ids: [treatmentId],
        items: [{ charge_type: 'Treatment', description: 'Constitutional Care', amount: 5000, treatment_plan_id: treatmentId }]
      });
    expect(billRes.status).toBe(201);

    // Checklist gate 5 true, gate 6 STILL false (consultation fee must NOT satisfy gate 6)
    const chk2 = await request(app)
      .get(`/api/v1/pro/patients/${patientId}/checklist`)
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(chk2.status).toBe(200);
    expect(chk2.body.data.checklist.billing_completed).toBe(true);
    expect(chk2.body.data.checklist.payment_or_due_recorded).toBe(false);
    expect(chk2.body.data.ready_for_pro_completion).toBe(false);

    // Attempt completePRO with unpaid treatment invoice -> 422
    const compUnpaid = await request(app)
      .post(`/api/v1/pro/patients/${patientId}/complete`)
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(compUnpaid.status).toBe(422);
    expect(compUnpaid.body.data.missing_items).toEqual(['Payment collection or recorded outstanding due balance']);
  });

  it('allows partial payment handoff, stays idempotent on repeat calls, keeps dues visible, and supports post-handoff balance collection', async () => {
    const { patientId, appointmentId, treatmentId } = await seedDoctorCompletedPatient({ withConsultFeePaid: true });

    const billRes = await request(app)
      .post('/api/v1/pro/bills')
      .set('Authorization', `Bearer ${proBranch1Token}`)
      .send({
        patient_id: patientId,
        doctor_id: doctorId,
        bill_type: 'treatment',
        treatment_plan_ids: [treatmentId],
        items: [{ charge_type: 'Treatment', description: 'Constitutional Care', amount: 5000, treatment_plan_id: treatmentId }]
      });
    const billId = billRes.body.data.bill_id;

    // Collect partial payment ₹3,000 of ₹5,000
    const pay1 = await request(app)
      .post('/api/v1/pro/payments')
      .set('Authorization', `Bearer ${proBranch1Token}`)
      .send({ bill_id: billId, amount: 3000, payment_method: 'cash' });
    expect(pay1.status).toBe(201);
    expect(pay1.body.data.updated_bill_status).toBe('partial');
    expect(pay1.body.data.remaining_due).toBe(2000);

    // Checklist shows payment_or_due_recorded = true + partial paid/due amounts
    const chkPartial = await request(app)
      .get(`/api/v1/pro/patients/${patientId}/checklist`)
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(chkPartial.status).toBe(200);
    expect(chkPartial.body.data.checklist.billing_completed).toBe(true);
    expect(chkPartial.body.data.checklist.payment_or_due_recorded).toBe(true);
    expect(chkPartial.body.data.ready_for_pro_completion).toBe(true);
    expect(chkPartial.body.data.metadata.total_paid).toBe(3000);
    expect(chkPartial.body.data.metadata.balance_due).toBe(2000);
    expect(chkPartial.body.data.metadata.payment_status).toBe('partial');

    // Handoff succeeds with partial payment
    const handoff1 = await request(app)
      .post(`/api/v1/pro/patients/${patientId}/complete`)
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(handoff1.status).toBe(200);
    expect(handoff1.body.data.appointment.status).toBe('pro_completed');
    expect(handoff1.body.data.already_completed).toBe(false);
    expect(handoff1.body.data.balance_due).toBe(2000);

    // Idempotent duplicate click
    const handoff2 = await request(app)
      .post(`/api/v1/pro/patients/${patientId}/complete`)
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(handoff2.status).toBe(200);
    expect(handoff2.body.data.already_completed).toBe(true);

    // Due record stays preserved and visible in overview after Pharmacy handoff
    const ovAfter = await request(app)
      .get(`/api/v1/pro/patients/${patientId}`)
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(ovAfter.status).toBe(200);
    expect(parseFloat(ovAfter.body.data.financials.dues[0].due_amount)).toBe(2000);
    const treatmentBill = ovAfter.body.data.financials.bills.find(b => b.bill_id === billId);
    expect(treatmentBill.payment_status).toBe('partial');
    expect(parseFloat(treatmentBill.paid_amount)).toBe(3000);

    // Partially paid visit stays OUT of Completed queue tab
    const compQueueBefore = await request(app)
      .get('/api/v1/pro/queue?status=completed')
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(compQueueBefore.body.data.some(r => r.appointment_id === appointmentId)).toBe(false);

    // Later balance payment (₹2,000) succeeds AFTER handoff and settles bill + updates history
    const pay2 = await request(app)
      .post('/api/v1/pro/payments')
      .set('Authorization', `Bearer ${proBranch1Token}`)
      .send({ bill_id: billId, amount: 2000, payment_method: 'upi' });
    expect(pay2.status).toBe(201);
    expect(pay2.body.data.updated_bill_status).toBe('paid');
    expect(pay2.body.data.paid_total).toBe(5000);
    expect(pay2.body.data.remaining_due).toBe(0);

    const billDetailsAfter = await request(app)
      .get(`/api/v1/pro/bills/${billId}`)
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(billDetailsAfter.status).toBe(200);
    expect(billDetailsAfter.body.data.paid_amount).toBe(5000);
    expect(billDetailsAfter.body.data.due_amount).toBe(0);
    expect(billDetailsAfter.body.data.payments.length).toBe(2);

    const chkSettled = await request(app)
      .get(`/api/v1/pro/patients/${patientId}/checklist`)
      .set('Authorization', `Bearer ${proBranch1Token}`);
    expect(chkSettled.body.data.metadata.total_paid).toBe(5000);
    expect(chkSettled.body.data.metadata.balance_due).toBe(0);
    expect(chkSettled.body.data.metadata.payment_status).toBe('paid');
  });

  it('enforces PRO role and branch isolation across checklist, handoff, overview, billing, and payment', async () => {
    const { patientId, treatmentId } = await seedDoctorCompletedPatient({ withConsultFeePaid: false, branchId: 1 });

    // Non-PRO roles blocked (403)
    const docChk = await request(app)
      .get(`/api/v1/pro/patients/${patientId}/checklist`)
      .set('Authorization', `Bearer ${docToken}`);
    expect(docChk.status).toBe(403);

    const recComp = await request(app)
      .post(`/api/v1/pro/patients/${patientId}/complete`)
      .set('Authorization', `Bearer ${recToken}`);
    expect(recComp.status).toBe(403);

    // Cross-branch PRO (branch 2) blocked (403) from accessing branch 1 patient/bill
    const b2Overview = await request(app)
      .get(`/api/v1/pro/patients/${patientId}`)
      .set('Authorization', `Bearer ${proBranch2Token}`);
    expect(b2Overview.status).toBe(403);

    const b2Chk = await request(app)
      .get(`/api/v1/pro/patients/${patientId}/checklist`)
      .set('Authorization', `Bearer ${proBranch2Token}`);
    expect(b2Chk.status).toBe(403);

    const b2Bill = await request(app)
      .post('/api/v1/pro/bills')
      .set('Authorization', `Bearer ${proBranch2Token}`)
      .send({
        patient_id: patientId,
        bill_type: 'treatment',
        treatment_plan_ids: [treatmentId],
        items: [{ charge_type: 'Treatment', amount: 1000, treatment_plan_id: treatmentId }]
      });
    expect(b2Bill.status).toBe(403);

    const b1Bill = await request(app)
      .post('/api/v1/pro/bills')
      .set('Authorization', `Bearer ${proBranch1Token}`)
      .send({
        patient_id: patientId,
        bill_type: 'treatment',
        treatment_plan_ids: [treatmentId],
        items: [{ charge_type: 'Treatment', amount: 1000, treatment_plan_id: treatmentId }]
      });
    const billId = b1Bill.body.data.bill_id;

    const b2Pay = await request(app)
      .post('/api/v1/pro/payments')
      .set('Authorization', `Bearer ${proBranch2Token}`)
      .send({ bill_id: billId, amount: 500, payment_method: 'cash' });
    expect(b2Pay.status).toBe(403);

    const b2BillDetails = await request(app)
      .get(`/api/v1/pro/bills/${billId}`)
      .set('Authorization', `Bearer ${proBranch2Token}`);
    expect(b2BillDetails.status).toBe(403);

    const b2Comp = await request(app)
      .post(`/api/v1/pro/patients/${patientId}/complete`)
      .set('Authorization', `Bearer ${proBranch2Token}`);
    expect(b2Comp.status).toBe(403);
  });
});
