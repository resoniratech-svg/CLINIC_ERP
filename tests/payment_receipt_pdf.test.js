const request = require('supertest');
const bcrypt = require('bcryptjs');
const Module = require('module');
const { PDFParse } = Module._load(require.resolve('pdf-parse'), null, false);
const app = require('../src/app');
const db = require('../src/db');
const { CLINIC_INFO, PAYMENT_RECEIPT_TERMS, formatBranchHeader } = require('../src/config/clinicInfo');
const { buildPaymentReceiptPdfBuffer } = require('../src/utils/paymentReceiptPdf');

async function extractPdfText(buf) {
  const parser = new PDFParse({ data: buf });
  return parser.getText();
}

describe('Payment Receipt Redesign, Address Update & PDF Export Suite', () => {
  let superAdminToken;
  let proToken;
  let recToken;
  let testPatientId;
  let cashBillId;
  let partialBillId;
  let consultationBillId;

  beforeAll(async () => {
    const hash = await bcrypt.hash('TestPass@123', 10);
    const ensureUser = async (username, role, fullName) => {
      const existing = await db.query('SELECT user_id FROM users WHERE username = $1 LIMIT 1', [username]);
      if (existing.rows.length > 0) {
        await db.query('UPDATE users SET password_hash = $1, status = $2, full_name = $3, branch_id = 1 WHERE user_id = $4', [hash, 'active', fullName, existing.rows[0].user_id]);
        return existing.rows[0].user_id;
      }
      const ins = await db.query(
        `INSERT INTO users (employee_id, full_name, mobile_number, email, gender, username, password_hash, role, status, branch_id)
         VALUES ($1, $2, $3, $4, 'male', $5, $6, $7, 'active', 1) RETURNING user_id`,
        [`EMP_RCP_${role}`, fullName, '9876500001', `${username}@wecare.test`, username, hash, role]
      );
      return ins.rows[0].user_id;
    };

    const saId = await ensureUser('qa_rcp_admin', 'super_admin', 'QA Super Admin');
    const proId = await ensureUser('qa_rcp_pro', 'pro_manager', 'Ramesh Kumar PRO');
    const recId = await ensureUser('qa_rcp_rec', 'receptionist', 'Anitha Cashier');

    const login = async (username) => {
      const res = await request(app).post('/api/v1/auth/login').send({ username, password: 'TestPass@123' });
      return res.body.data.token;
    };

    superAdminToken = await login('qa_rcp_admin');
    proToken = await login('qa_rcp_pro');
    recToken = await login('qa_rcp_rec');

    // Clean up any leftover test records from interrupted runs
    const oldPts = await db.query("SELECT patient_id FROM patients WHERE full_name = 'Srikanth Reddy QA'");
    for (const r of oldPts.rows) {
      await db.query('DELETE FROM due_patients WHERE patient_id = $1', [r.patient_id]);
      await db.query('DELETE FROM payments WHERE patient_id = $1', [r.patient_id]);
      await db.query('DELETE FROM bills WHERE patient_id = $1', [r.patient_id]);
      await db.query('DELETE FROM patients WHERE patient_id = $1', [r.patient_id]);
    }

    const uniqMobile = `9${String(Date.now()).slice(-9)}`;
    const ptRes = await db.query(
      `INSERT INTO patients (full_name, registration_id, mobile_number, age, gender, branch_id)
       VALUES ($1, $2, $3, $4, $5, 1) RETURNING patient_id`,
      ['Srikanth Reddy QA', `REG-QA-${Date.now()}`, uniqMobile, 36, 'male']
    );
    testPatientId = ptRes.rows[0].patient_id;

    // 1. Consultation bill paid in Cash by Receptionist
    const b1 = await db.query(
      `INSERT INTO bills (bill_number, patient_id, bill_type, created_by, amount, discount_amount, final_amount, status, branch_id)
       VALUES ($1, $2, 'consultation', $3, 500, 0, 500, 'created', 1) RETURNING bill_id`,
      [`BILL-CON-${Date.now()}`, testPatientId, recId]
    );
    consultationBillId = b1.rows[0].bill_id;
    await db.query(
      `INSERT INTO payments (bill_id, patient_id, amount, payment_method, status, received_by, branch_id)
       VALUES ($1, $2, 500, 'cash', 'success', $3, 1)`,
      [consultationBillId, testPatientId, recId]
    );

    // 2. Treatment bill paid via UPI in full
    const b2 = await db.query(
      `INSERT INTO bills (bill_number, patient_id, bill_type, created_by, amount, discount_amount, final_amount, status, branch_id)
       VALUES ($1, $2, 'treatment', $3, 12500, 0, 12500, 'created', 1) RETURNING bill_id`,
      [`BILL-UPI-${Date.now()}`, testPatientId, proId]
    );
    cashBillId = b2.rows[0].bill_id;
    await db.query(
      `INSERT INTO payments (bill_id, patient_id, amount, payment_method, status, received_by, branch_id)
       VALUES ($1, $2, 12500, 'upi', 'success', $3, 1)`,
      [cashBillId, testPatientId, proId]
    );

    // 3. Partial payment bill with balance due
    const b3 = await db.query(
      `INSERT INTO bills (bill_number, patient_id, bill_type, created_by, amount, discount_amount, final_amount, status, branch_id)
       VALUES ($1, $2, 'package', $3, 10000, 1000, 9000, 'created', 1) RETURNING bill_id`,
      [`BILL-PRT-${Date.now()}`, testPatientId, proId]
    );
    partialBillId = b3.rows[0].bill_id;
    await db.query(
      `INSERT INTO payments (bill_id, patient_id, amount, payment_method, status, received_by, branch_id)
       VALUES ($1, $2, 4000, 'card', 'success', $3, 1)`,
      [partialBillId, testPatientId, proId]
    );
    // Keep unused var quiet
    void saId;
  });

  afterAll(async () => {
    if (testPatientId) {
      await db.query('DELETE FROM due_patients WHERE patient_id = $1', [testPatientId]);
      await db.query('DELETE FROM payments WHERE patient_id = $1', [testPatientId]);
      await db.query('DELETE FROM bills WHERE patient_id = $1', [testPatientId]);
      await db.query('DELETE FROM patients WHERE patient_id = $1', [testPatientId]);
    }
    await db.query("DELETE FROM payments WHERE received_by IN (SELECT user_id FROM users WHERE username IN ('qa_rcp_admin', 'qa_rcp_pro', 'qa_rcp_rec'))");
    await db.query("DELETE FROM bills WHERE created_by IN (SELECT user_id FROM users WHERE username IN ('qa_rcp_admin', 'qa_rcp_pro', 'qa_rcp_rec'))");
    await db.query("DELETE FROM receptionist_permissions WHERE user_id IN (SELECT user_id FROM users WHERE username IN ('qa_rcp_admin', 'qa_rcp_pro', 'qa_rcp_rec'))");
    await db.query("DELETE FROM login_logs WHERE user_id IN (SELECT user_id FROM users WHERE username IN ('qa_rcp_admin', 'qa_rcp_pro', 'qa_rcp_rec'))");
    await db.query("DELETE FROM users WHERE username IN ('qa_rcp_admin', 'qa_rcp_pro', 'qa_rcp_rec')");
  });

  test('1. ClinicInfo & Terms config match specification cleanly', () => {
    expect(CLINIC_INFO.receiptClinicTitle).toBe('WE CARE HOMEOPATHY');
    expect(CLINIC_INFO.fullAddress).toContain('# 6-6-576, Near Mancherial Chowrastha');
    expect(CLINIC_INFO.phoneDisplay).toBe('+91 70366 70881 / 70366 70887');
    expect(CLINIC_INFO.email).toBe('doctor@wecarehomeopathy.com');
    expect(PAYMENT_RECEIPT_TERMS).toHaveLength(12);
    expect(PAYMENT_RECEIPT_TERMS[11]).toBe('All disputes are subject to Hyderabad Court Jurisdiction only. E&OE.');
    expect(formatBranchHeader('Karimnagar Main Branch')).toBe('KARIMNAGAR');
    expect(formatBranchHeader('Warangal Branch')).toBe('WARANGAL');
  });

  test('2. PDF generator builds single-page A4 Word-style receipt for Cash, UPI & Partial payments', async () => {
    const cashBuf = await buildPaymentReceiptPdfBuffer({
      branchName: 'Karimnagar Main Branch',
      receiptNumber: 'REC-101',
      dateFormatted: '08 Dec 2026',
      patientName: 'Srinivas Rao',
      regNo: 'REG-00101',
      age: 36,
      gender: 'male',
      patientMobile: '9876543210',
      feeLabel: 'Treatment Fee:',
      baseAmount: 12500,
      balanceAmount: 0,
      paymentMethod: 'cash',
      grandTotal: 12500,
      cashierName: 'Anitha Cashier'
    });

    const parsed = await extractPdfText(cashBuf);
    expect(parsed.total).toBe(1);
    expect(parsed.text).toContain('WE CARE HOMEOPATHY');
    expect(parsed.text).toContain('KARIMNAGAR');
    expect(parsed.text).toContain('6-6-576');
    expect(parsed.text).toContain('doctor@wecarehomeopathy.com');
    expect(parsed.text).toContain('PAYMENT RECEIPT');
    expect(parsed.text).toContain("Patient's Name: Srinivas Rao");
    expect(parsed.text).toContain('Reg No: REG-00101');
    expect(parsed.text).toContain('Age: 36Y');
    expect(parsed.text).toContain('Gender: MALE');
    expect(parsed.text).toContain('Treatment Fee:');
    expect(parsed.text).toContain('12,500.00');
    expect(parsed.text).toContain('Balance Amount:');
    expect(parsed.text).toContain('Payment Method: Cash');
    expect(parsed.text).toContain('Grand Total:');
    expect(parsed.text).toContain('TERMS & CONDITIONS:');
    expect(parsed.text).toContain('Hyderabad Court Jurisdiction only. E&OE.');
    expect(parsed.text).toContain('Patient / Attendants Signature');
    expect(parsed.text).toContain('Authorized Signatory Cashier');
    expect(parsed.text).toContain('Name: THIRUPATHI Cashier');
    expect(parsed.text).toContain('Mobile:');
    expect(parsed.text).not.toContain('Mobile: 9876543210');
    expect(parsed.text).not.toContain('Plot #12');
    expect(parsed.text).not.toContain('undefined');
    expect(parsed.text).not.toContain('NaN');
  });

  test('3. PDF handles very long patient names, missing gender, and missing mobile gracefully', async () => {
    const longName = 'Venkata Subramanya Narasimha Murthy Rajasekharappa Chowdary Goud';
    const buf = await buildPaymentReceiptPdfBuffer({
      branchName: 'Karimnagar Main Branch',
      patientName: longName,
      regNo: 'REG-00999',
      age: 42,
      gender: null,
      patientMobile: null,
      feeLabel: 'Treatment Fee:',
      baseAmount: 5000,
      paidAmount: 2000,
      balanceAmount: 3000,
      paymentMethod: 'upi',
      grandTotal: 5000,
      cashierName: 'Ramesh Kumar PRO'
    });
    const parsed = await extractPdfText(buf);
    expect(parsed.text).toContain('Venkata Subramanya');
    expect(parsed.text).toContain('Payment Method: UPI');
    expect(parsed.text).toContain('Amount Paid:');
    expect(parsed.text).toContain('Balance Amount:');
    expect(parsed.text).toContain('3,000.00');
    expect(parsed.text).toContain('Mobile:');
    expect(parsed.text).not.toContain('Mobile: -');
    expect(parsed.text).toContain('Name: THIRUPATHI Cashier');
    expect(parsed.text).not.toContain('Gender:');
  });

  test('4. HTTP GET /api/v1/billing/receipts/:billId/pdf returns valid PDF across Super Admin, PRO & Receptionist', async () => {
    for (const [token, billId] of [
      [superAdminToken, cashBillId],
      [proToken, partialBillId],
      [recToken, consultationBillId]
    ]) {
      const res = await request(app)
        .get(`/api/v1/billing/receipts/${billId}/pdf`)
        .set('Authorization', `Bearer ${token}`)
        .buffer(true)
        .parse((resStream, cb) => {
          const chunks = [];
          resStream.on('data', (c) => chunks.push(c));
          resStream.on('end', () => cb(null, Buffer.concat(chunks)));
        });

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/pdf');
      expect(res.body.slice(0, 4).toString()).toBe('%PDF');
    }
  }, 15000);

  test('5. Receptionist & PRO invoice APIs include dynamic branch contact fields and dynamic cashier_name', async () => {
    const recRes = await request(app)
      .get(`/api/v1/receptionist/patients/${testPatientId}/invoices`)
      .set('Authorization', `Bearer ${recToken}`);
    expect(recRes.status).toBe(200);
    const inv = recRes.body.data.latest_invoice;
    expect(inv.branch_name).toContain('Karimnagar');
    expect(inv.branch_address).toContain('# 6-6-576');
    expect(inv.branch_phone).toContain('70366 70881');
    expect(inv.branch_email).toBe('doctor@wecarehomeopathy.com');
    expect(inv.cashier_name).toBeTruthy();

    const proRes = await request(app)
      .get(`/api/v1/pro/bills/${partialBillId}`)
      .set('Authorization', `Bearer ${proToken}`);
    expect(proRes.status).toBe(200);
    expect(proRes.body.data.branch_address).toContain('# 6-6-576');
    expect(proRes.body.data.branch_email).toBe('doctor@wecarehomeopathy.com');
    expect(proRes.body.data.cashier_name).toBe('Ramesh Kumar PRO');
  });
});
