const db = require('../db');
const { formatResponse } = require('../utils/helpers');
const { CLINIC_INFO, sanitizeBranchContact } = require('../config/clinicInfo');
const { buildPaymentReceiptPdfBuffer } = require('../utils/paymentReceiptPdf');

async function getConsultationFees(req, res) {
  try {
    const { doctor_id } = req.query;
    let query = `
      SELECT cf.*, d.doctor_code, u.full_name as doctor_name
      FROM consultation_fees cf
      JOIN doctors d ON cf.doctor_id = d.doctor_id
      JOIN users u ON d.user_id = u.user_id
      WHERE cf.branch_id = $1
    `;
    const params = [req.user.branch_id || 1];

    if (doctor_id) {
      params.push(doctor_id);
      query += ` AND cf.doctor_id = $${params.length}`;
    }

    query += ` ORDER BY cf.id DESC`;
    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'Consultation fees retrieved successfully'));
  } catch (err) {
    console.error('getConsultationFees error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function setConsultationFee(req, res) {
  try {
    const { doctor_id, appointment_type, fee_amount, effective_date, status } = req.body;

    if (!doctor_id || !appointment_type || fee_amount === undefined) {
      return res.status(400).json(formatResponse(false, null, 'doctor_id, appointment_type, and fee_amount are required'));
    }

    const branchId = req.user.branch_id || 1;

    const result = await db.query(`
      INSERT INTO consultation_fees (doctor_id, branch_id, appointment_type, fee_amount, effective_date, status)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `, [
      doctor_id, branchId, appointment_type, fee_amount,
      effective_date || new Date(), status || 'active'
    ]);

    // Update fee on doctor master table
    if (appointment_type === 'new') {
      await db.query(`UPDATE doctors SET new_consultation_fee = $1 WHERE doctor_id = $2`, [fee_amount, doctor_id]);
    } else if (appointment_type === 'renewal') {
      await db.query(`UPDATE doctors SET renewal_consultation_fee = $1 WHERE doctor_id = $2`, [fee_amount, doctor_id]);
    } else if (appointment_type === 'followup') {
      await db.query(`UPDATE doctors SET followup_consultation_fee = $1 WHERE doctor_id = $2`, [fee_amount, doctor_id]);
    }

    res.locals.auditEntry = { module: 'Billing Configuration', action: 'Set Consultation Fee', recordId: result.rows[0].id, newValue: result.rows[0] };
    return res.status(201).json(formatResponse(true, result.rows[0], 'Consultation fee configured successfully'));
  } catch (err) {
    console.error('setConsultationFee error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getBillingRules(req, res) {
  try {
    const rulesRes = await db.query(`SELECT * FROM billing_configuration`);
    const discountRulesRes = await db.query(`SELECT * FROM master_discount_rules`);
    const paymentMethodsRes = await db.query(`SELECT * FROM payment_methods_config`);

    return res.json(formatResponse(true, {
      billing_config: rulesRes.rows,
      discount_rules: discountRulesRes.rows,
      payment_methods: paymentMethodsRes.rows
    }, 'Billing rules retrieved successfully'));
  } catch (err) {
    console.error('getBillingRules error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function createBill(req, res) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    const { patient_id, doctor_id, bill_type, items, amount, discount_amount, discount_approved_by, coupon_code, coupon_id } = req.body;

    if (!patient_id || !bill_type || amount === undefined) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'patient_id, bill_type, and amount are required'));
    }

    const userRole = req.user.role;

    // Role-based billing restriction: Receptionist can ONLY create consultation fee bills
    if (userRole === 'receptionist' && bill_type !== 'consultation') {
      await client.query('ROLLBACK');
      return res.status(403).json(formatResponse(false, null, 'Receptionists are restricted to consultation fee billing only. Treatment and other billing must be handled by PRO/Manager.'));
    }

    let discount = parseFloat(discount_amount || 0);
    const totalAmount = parseFloat(amount);
    let resolvedCoupon = null;

    if (coupon_code || coupon_id) {
      const cRes = await client.query(`
        SELECT * FROM coupons 
        WHERE (id = $1 OR LOWER(coupon_code) = LOWER($2))
        FOR UPDATE
      `, [coupon_id ? parseInt(coupon_id, 10) : -1, coupon_code ? String(coupon_code).trim() : '']);

      if (cRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json(formatResponse(false, null, 'Referral coupon not found'));
      }

      resolvedCoupon = cRes.rows[0];

      if (parseInt(resolvedCoupon.referring_patient_id, 10) !== parseInt(patient_id, 10)) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(
          false, 
          null, 
          `This referral coupon belongs to Patient #${resolvedCoupon.referring_patient_id} and cannot be used for Patient #${patient_id}`
        ));
      }

      if (resolvedCoupon.status === 'redeemed') {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, 'This referral coupon has already been redeemed and cannot be reused'));
      }

      if (resolvedCoupon.status !== 'active') {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, `Cannot redeem coupon with status "${resolvedCoupon.status}"`));
      }

      const vFromStr = resolvedCoupon.valid_from instanceof Date ? resolvedCoupon.valid_from.toISOString().split('T')[0] : String(resolvedCoupon.valid_from).split('T')[0];
      const vUntilStr = resolvedCoupon.valid_until instanceof Date ? resolvedCoupon.valid_until.toISOString().split('T')[0] : String(resolvedCoupon.valid_until).split('T')[0];
      const today = new Date().toISOString().split('T')[0];

      if (vFromStr > today) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, `This coupon is not valid until ${vFromStr}`));
      }

      if (vUntilStr < today) {
        await client.query(`UPDATE coupons SET status = 'expired' WHERE id = $1`, [resolvedCoupon.id]);
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, `This coupon expired on ${vUntilStr}`));
      }

      const discountVal = parseFloat(resolvedCoupon.discount_value);
      let calculatedDiscount = 0;
      if (resolvedCoupon.discount_type === 'percentage') {
        calculatedDiscount = (totalAmount * discountVal) / 100;
        if (resolvedCoupon.max_discount_limit && parseFloat(resolvedCoupon.max_discount_limit) > 0) {
          calculatedDiscount = Math.min(calculatedDiscount, parseFloat(resolvedCoupon.max_discount_limit));
        }
      } else {
        calculatedDiscount = discountVal;
      }

      discount = Math.round(Math.min(calculatedDiscount, totalAmount) * 100) / 100;
    } else if (discount > 0) {
      // Validate manual discount limit
      const maxDiscountPct = 20.00; // default 20% limit
      const maxDiscountAmt = (totalAmount * maxDiscountPct) / 100;
      if (discount > maxDiscountAmt && userRole !== 'super_admin' && !discount_approved_by) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, `Discount amount (${discount}) exceeds maximum permitted discount of ${maxDiscountPct}% (${maxDiscountAmt}) without explicit approval.`));
      }
    }

    const finalAmount = Math.max(0, Math.round((totalAmount - discount) * 100) / 100);
    const branchId = req.user.branch_id || 1;
    const billNumber = `BILL-${Date.now()}`;

    const billRes = await client.query(`
      INSERT INTO bills (
        bill_number, patient_id, doctor_id, bill_type, created_by, amount,
        discount_amount, discount_approved_by, final_amount, status, branch_id, coupon_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'created', $10, $11)
      RETURNING *
    `, [
      billNumber, patient_id, doctor_id || null, bill_type, req.user.user_id,
      totalAmount, discount, discount_approved_by || null, finalAmount, branchId,
      resolvedCoupon ? resolvedCoupon.id : null
    ]);

    const newBill = billRes.rows[0];

    // Insert bill items
    if (items && Array.isArray(items)) {
      for (const item of items) {
        await client.query(`
          INSERT INTO bill_items (bill_id, charge_type, description, amount)
          VALUES ($1, $2, $3, $4)
        `, [newBill.bill_id, item.charge_type || 'General Charge', item.description || '', item.amount || 0]);
      }
    }

    if (resolvedCoupon) {
      await client.query(`
        UPDATE coupons 
        SET status = 'redeemed', updated_by = $1, updated_at = now() 
        WHERE id = $2
      `, [req.user.user_id, resolvedCoupon.id]);

      await client.query(`
        INSERT INTO coupon_redemptions (
          coupon_id, patient_id, bill_id, bill_amount, discount_amount, final_payable, redeemed_by, remarks
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      `, [
        resolvedCoupon.id,
        patient_id,
        newBill.bill_id,
        totalAmount,
        discount,
        finalAmount,
        req.user.user_id,
        `Redeemed in Billing (Bill: ${billNumber})`
      ]);
    }

    await client.query('COMMIT');

    res.locals.auditEntry = { module: 'Billing & Finance', action: 'Create Bill', recordId: newBill.bill_id, newValue: newBill };
    return res.status(201).json(formatResponse(true, newBill, resolvedCoupon ? `Bill created and coupon ${resolvedCoupon.coupon_code} redeemed successfully` : 'Bill created successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('createBill error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function recordPayment(req, res) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    const { bill_id, payment_method, amount } = req.body;

    if (!bill_id || !payment_method || amount === undefined) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'bill_id, payment_method, and amount are required'));
    }

    const validMethods = ['cash', 'card', 'upi', 'razorpay', 'bajaj_pay'];
    if (!validMethods.includes(payment_method)) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, `Invalid payment method. Allowed methods: ${validMethods.join(', ')}`));
    }

    // Check payment method active status
    const methodCheck = await client.query(`SELECT is_active FROM payment_methods_config WHERE method_name = $1`, [payment_method]);
    if (methodCheck.rows.length > 0 && !methodCheck.rows[0].is_active) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, `Payment method '${payment_method}' is currently deactivated by Super Admin.`));
    }

    const billRes = await client.query(`SELECT * FROM bills WHERE bill_id = $1`, [bill_id]);
    if (billRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Bill not found'));
    }

    const bill = billRes.rows[0];
    const payAmt = parseFloat(amount);
    const branchId = req.user.branch_id || 1;

    const paymentRes = await client.query(`
      INSERT INTO payments (bill_id, patient_id, payment_method, amount, received_by, status, branch_id)
      VALUES ($1, $2, $3, $4, $5, 'success', $6)
      RETURNING *
    `, [bill_id, bill.patient_id, payment_method, payAmt, req.user.user_id, branchId]);

    const payment = paymentRes.rows[0];

    // If payment method is CASH, update cash_ledger for today!
    if (payment_method === 'cash') {
      const today = new Date().toISOString().split('T')[0];
      await client.query(`
        INSERT INTO cash_ledger (branch_id, ledger_date, opening_balance, cash_revenue, cash_expenditure, deposited_amount, closing_balance)
        VALUES ($1, $2, 0, $3, 0, 0, $3)
        ON CONFLICT (branch_id, ledger_date)
        DO UPDATE SET
          cash_revenue = cash_ledger.cash_revenue + $3,
          closing_balance = cash_ledger.opening_balance + (cash_ledger.cash_revenue + $3) - cash_ledger.cash_expenditure - cash_ledger.deposited_amount
      `, [branchId, today, payAmt]);
    }

    // If bill is linked to a package, update package payment_status
    if (bill.package_id) {
      const pkgPayRes = await client.query(`SELECT COALESCE(SUM(amount), 0) as total_paid FROM payments WHERE bill_id = $1`, [bill_id]);
      const totalPaid = parseFloat(pkgPayRes.rows[0].total_paid);
      const billTotal = parseFloat(bill.final_amount);
      const pkgPaymentStatus = totalPaid >= billTotal ? 'paid' : (totalPaid > 0 ? 'partially_paid' : 'invoiced');
      await client.query(`UPDATE packages SET payment_status = $1, updated_at = now() WHERE package_id = $2`, [pkgPaymentStatus, bill.package_id]);
    }

    await client.query('COMMIT');

    res.locals.auditEntry = { module: 'Billing & Finance', action: 'Record Payment', recordId: payment.payment_id, newValue: payment };
    return res.status(201).json(formatResponse(true, payment, 'Payment recorded successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('recordPayment error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getRevenueReport(req, res) {
  try {
    const { start_date, end_date } = req.query;
    const branchId = req.user.branch_id || 1;

    let dateFilter = `AND DATE(p.payment_date) = CURRENT_DATE`;
    const params = [branchId];

    if (start_date && end_date) {
      params.push(start_date, end_date);
      dateFilter = `AND DATE(p.payment_date) BETWEEN $2 AND $3`;
    }

    const query = `
      SELECT p.payment_method, COALESCE(SUM(p.amount), 0) as total
      FROM payments p
      WHERE p.branch_id = $1 ${dateFilter} AND p.status = 'success'
      GROUP BY p.payment_method
    `;

    const result = await db.query(query, params);
    const revenueMap = { cash: 0, card: 0, upi: 0, razorpay: 0, bajaj_pay: 0 };
    result.rows.forEach(r => {
      if (revenueMap[r.payment_method] !== undefined) {
        revenueMap[r.payment_method] = parseFloat(r.total);
      }
    });

    const grandTotal = Object.values(revenueMap).reduce((acc, v) => acc + v, 0);

    return res.json(formatResponse(true, {
      breakdown: revenueMap,
      grand_total: grandTotal
    }, 'Revenue report retrieved successfully'));
  } catch (err) {
    console.error('getRevenueReport error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

/**
 * Generates and streams an A4 portrait Payment Receipt PDF for a given billId / bill_number.
 * Supports optional query params: ?payment_id=... (single payment receipt) or ?patient_id=... (consultation fallback).
 */
async function downloadReceiptPdf(req, res) {
  try {
    const rawBillParam = String(req.params.billId || '').trim();
    const numericBillId = /^\d+$/.test(rawBillParam) ? parseInt(rawBillParam, 10) : null;
    const requestedPaymentId = req.query.payment_id ? parseInt(req.query.payment_id, 10) : null;
    const fallbackPatientId = req.query.patient_id ? parseInt(req.query.patient_id, 10) : null;

    let billRow = null;
    if (rawBillParam && rawBillParam !== '0') {
      const bRes = await db.query(
        `
        SELECT b.*,
               p.patient_id as p_id,
               p.full_name as patient_name,
               p.registration_id,
               p.mobile_number as patient_mobile,
               p.age as patient_age,
               p.gender as patient_gender,
               COALESCE(b.branch_id, p.branch_id, 1) as resolved_branch_id,
               br.branch_name,
               br.branch_code,
               br.address as branch_address,
               br.phone_number as branch_phone,
               br.email as branch_email,
               COALESCE(rec_u.full_name, rec_u.username) as created_by_name,
               cp.coupon_code,
               CASE
                 WHEN pkg.to_date IS NOT NULL THEN
                   GREATEST(COALESCE(pkg.from_date, pkg.to_date), (pkg.to_date - INTERVAL '5 days')::date)
                 ELSE NULL
               END as renewal_date
        FROM bills b
        JOIN patients p ON b.patient_id = p.patient_id
        LEFT JOIN branches br ON COALESCE(b.branch_id, p.branch_id, 1) = br.branch_id
        LEFT JOIN users rec_u ON b.created_by = rec_u.user_id
        LEFT JOIN coupons cp ON b.coupon_id = cp.id
        LEFT JOIN packages pkg ON b.package_id = pkg.package_id
        WHERE ($1::int IS NOT NULL AND b.bill_id = $1::int)
           OR b.bill_number = $2
        LIMIT 1
        `,
        [numericBillId, rawBillParam]
      );
      if (bRes.rows.length > 0) {
        billRow = bRes.rows[0];
      }
    }

    // Consultation appointment fallback (mirrors getPatientInvoices fallback when bill_id = 0)
    if (!billRow && fallbackPatientId) {
      const ptRes = await db.query(
        `
        SELECT p.*, br.branch_name, br.branch_code, br.address as branch_address,
               br.phone_number as branch_phone, br.email as branch_email
        FROM patients p
        LEFT JOIN branches br ON COALESCE(p.branch_id, 1) = br.branch_id
        WHERE p.patient_id = $1
        LIMIT 1
        `,
        [fallbackPatientId]
      );
      if (ptRes.rows.length > 0) {
        const pt = ptRes.rows[0];
        const apptRes = await db.query(
          `SELECT d.new_consultation_fee, a.created_at FROM appointments a LEFT JOIN doctors d ON a.doctor_id = d.doctor_id WHERE a.patient_id = $1 ORDER BY a.appointment_id DESC LIMIT 1`,
          [fallbackPatientId]
        );
        const fee = parseFloat(apptRes.rows[0]?.new_consultation_fee || 500);
        billRow = {
          bill_id: 0,
          bill_number: `INV-${String(pt.patient_id).padStart(5, '0')}`,
          bill_type: 'consultation',
          amount: fee,
          discount_amount: 0,
          final_amount: fee,
          created_at: apptRes.rows[0]?.created_at || new Date(),
          patient_name: pt.full_name,
          registration_id: pt.registration_id || `REG-${String(pt.patient_id).padStart(5, '0')}`,
          patient_mobile: pt.mobile_number,
          patient_age: pt.age,
          patient_gender: pt.gender,
          resolved_branch_id: pt.branch_id || 1,
          branch_name: pt.branch_name || CLINIC_INFO.defaultBranchName,
          ...sanitizeBranchContact(pt),
          created_by_name: req.user.full_name || req.user.username,
          payments_override: [{ payment_method: 'cash', amount: fee, payment_date: apptRes.rows[0]?.created_at || new Date(), received_by_name: req.user.full_name || req.user.username }]
        };
      }
    }

    if (!billRow) {
      return res.status(404).json(formatResponse(false, null, 'Receipt / Bill record not found'));
    }

    // Enforce branch isolation for non-super_admin roles
    if (
      req.user.role !== 'super_admin' &&
      billRow.resolved_branch_id &&
      req.user.branch_id &&
      Number(billRow.resolved_branch_id) !== Number(req.user.branch_id)
    ) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot access receipt from another branch'));
    }

    let payments = billRow.payments_override || [];
    let dueAmount = null;
    if (billRow.bill_id && !billRow.payments_override) {
      const payRes = await db.query(
        `
        SELECT py.payment_id, py.payment_method, py.amount, py.payment_date, py.status,
               COALESCE(pu.full_name, pu.username) as received_by_name
        FROM payments py
        LEFT JOIN users pu ON py.received_by = pu.user_id
        WHERE py.bill_id = $1 AND py.status = 'success'
        ORDER BY py.payment_id ASC
        `,
        [billRow.bill_id]
      );
      payments = payRes.rows;

      const dueRes = await db.query(
        `SELECT due_amount FROM due_patients WHERE bill_id = $1 AND status = 'pending' ORDER BY id DESC LIMIT 1`,
        [billRow.bill_id]
      );
      if (dueRes.rows.length > 0) {
        dueAmount = parseFloat(dueRes.rows[0].due_amount);
      }
    }

    const totalPaid = payments.reduce((sum, p) => sum + parseFloat(p.amount || 0), 0);
    const baseAmount = parseFloat(billRow.amount ?? billRow.final_amount ?? 0);
    const discountAmount = parseFloat(billRow.discount_amount || 0);
    const taxAmount = parseFloat(billRow.tax_amount || 0);
    const finalAmount = parseFloat(billRow.final_amount ?? Math.max(0, baseAmount - discountAmount));
    const balanceAmount = dueAmount !== null ? dueAmount : Math.max(0, finalAmount - totalPaid);

    const focusedPayment = requestedPaymentId
      ? payments.find((p) => Number(p.payment_id) === requestedPaymentId)
      : payments[payments.length - 1];

    const distinctMethods = [...new Set(payments.map((p) => p.payment_method).filter(Boolean))];
    const paymentMethod = focusedPayment?.payment_method
      ? distinctMethods.length > 1 && !requestedPaymentId
        ? distinctMethods.join(' + ')
        : focusedPayment.payment_method
      : billRow.payment_method || 'Cash';

    const cashierName =
      focusedPayment?.received_by_name ||
      billRow.created_by_name ||
      req.user.full_name ||
      req.user.username ||
      'Cashier';

    const receiptNumber = focusedPayment?.payment_id
      ? `REC-${focusedPayment.payment_id} / ${billRow.bill_number}`
      : billRow.bill_number;

    const dtSource = focusedPayment?.payment_date || billRow.created_at || new Date();
    const dateFormatted = new Date(dtSource).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });

    const hsRes = await db.query(
      `SELECT setting_key, setting_value FROM hospital_settings WHERE setting_key IN ('hospital_address', 'hospital_phone', 'hospital_email')`
    );
    const settingsOverride = {};
    hsRes.rows.forEach((r) => { settingsOverride[r.setting_key] = r.setting_value; });
    const sanitizedPdfContact = sanitizeBranchContact(billRow, settingsOverride);

    const isConsult = String(billRow.bill_type || '').toLowerCase() === 'consultation';
    const isFreeConsult = isConsult && baseAmount === 0 && finalAmount === 0;
    const pdfBuffer = await buildPaymentReceiptPdfBuffer({
      branchName: billRow.branch_name || sanitizedPdfContact.branch_name,
      branchAddress: sanitizedPdfContact.branch_address,
      branchPhone: sanitizedPdfContact.branch_phone,
      branchEmail: sanitizedPdfContact.branch_email,
      receiptNumber,
      dateFormatted,
      patientName: billRow.patient_name,
      regNo: billRow.registration_id || `REG-${String(billRow.patient_id).padStart(5, '0')}`,
      age: billRow.patient_age,
      gender: billRow.patient_gender,
      patientMobile: billRow.patient_mobile,
      renewalDate: billRow.renewal_date
        ? new Date(billRow.renewal_date).toLocaleDateString('en-IN', {
            day: '2-digit',
            month: 'short',
            year: 'numeric'
          })
        : null,
      feeLabel: isConsult
        ? (isFreeConsult ? 'Consultation Fee (Free Consultation):' : 'Consultation Fee:')
        : 'Treatment Fee:',
      baseAmount,
      discountAmount,
      couponCode: billRow.coupon_code || null,
      taxAmount,
      paidAmount: totalPaid,
      balanceAmount,
      paymentMethod,
      grandTotal: finalAmount,
      cashierName
    });

    const safeFileCode = String(billRow.bill_number || billRow.bill_id || 'receipt').replace(/[^a-zA-Z0-9_-]/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Payment_Receipt_${safeFileCode}.pdf"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    return res.send(pdfBuffer);
  } catch (err) {
    console.error('downloadReceiptPdf error:', err);
    return res.status(500).json(formatResponse(false, null, 'Failed to generate payment receipt PDF'));
  }
}

module.exports = {
  getConsultationFees,
  setConsultationFee,
  getBillingRules,
  createBill,
  recordPayment,
  getRevenueReport,
  downloadReceiptPdf
};
