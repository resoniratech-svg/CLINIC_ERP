const db = require('../db');
const { formatResponse, escapeLike } = require('../utils/helpers');
const xlsx = require('xlsx');
const {
  parseOptionalQuantity,
  resolveOptionalSerial,
  parseMedicineWorkbook
} = require('../utils/medicineImportParser');
const { sanitizeBranchContact } = require('../config/clinicInfo');

// Branch scoping helper for Pharmacy endpoints
function isPharmacyCrossBranchForbidden(req, resourceBranchId) {
  if (!req.user || req.user.role === 'super_admin') return false;
  const userBranchId = Number(req.user.branch_id || 1);
  const targetBranchId = Number(resourceBranchId || 1);
  return userBranchId !== targetBranchId;
}

function getEffectiveBranchId(req, fallbackBranchId = 1) {
  if (req.user?.role === 'super_admin') {
    const queryBranch = parseInt(req.query?.branch_id || req.body?.branch_id, 10);
    if (queryBranch && !isNaN(queryBranch)) return queryBranch;
    return Number(fallbackBranchId || req.user?.branch_id || 1);
  }
  return Number(req.user?.branch_id || fallbackBranchId || 1);
}

let dispenseSlipsSchemaEnsured = false;
let nullableExpiryEnsured = false;
async function ensureMedicineStockNullableExpiry(runner = db) {
  if (nullableExpiryEnsured) return;
  try {
    await runner.query(`ALTER TABLE medicine_stock ALTER COLUMN expiry_date DROP NOT NULL`);
  } catch {
    // ignore if already nullable
  }
  nullableExpiryEnsured = true;
}
async function ensureDispenseSlipsTable(runner = db) {
  if (dispenseSlipsSchemaEnsured) return;
  await runner.query(`
    CREATE TABLE IF NOT EXISTS prescription_dispense_slips (
      id SERIAL PRIMARY KEY,
      prescription_id INTEGER NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
      branch_id INTEGER NOT NULL DEFAULT 1 REFERENCES branches(branch_id),
      round_number INTEGER NOT NULL DEFAULT 1,
      slip_number VARCHAR(60) NOT NULL,
      dispensed_by INTEGER REFERENCES users(user_id),
      dispensed_by_name VARCHAR(150),
      dispensed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      pharmacy_status_after VARCHAR(40),
      payment_status_snapshot VARCHAR(40),
      paid_amount_snapshot NUMERIC(12,2),
      due_amount_snapshot NUMERIC(12,2),
      items_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
      print_count INTEGER NOT NULL DEFAULT 0,
      first_printed_at TIMESTAMPTZ,
      last_printed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  await runner.query(`CREATE INDEX IF NOT EXISTS idx_dispense_slips_rx ON prescription_dispense_slips(prescription_id, round_number)`);
  dispenseSlipsSchemaEnsured = true;
}

// -------------------------------------------------------------
// Prohibited Action Blockers
// -------------------------------------------------------------
async function blockClinicalModification(req, res) {
  return res.status(403).json(formatResponse(false, null, 'Forbidden: Clinical prescription modifications (medicine, dosage, frequency) are restricted to Doctor approval'));
}

async function blockProhibitedAction(req, res) {
  return res.status(403).json(formatResponse(false, null, 'Forbidden: Pharmacy role is restricted from performing registration, billing, payment, or doctor consultations'));
}

// -------------------------------------------------------------
// 1. Dashboard
// -------------------------------------------------------------
async function getDashboard(req, res) {
  try {
    const branchId = req.user.branch_id || 1;
    const today = new Date().toISOString().split('T')[0];

    // Read alert threshold setting
    const settingRes = await db.query(`SELECT setting_value FROM hospital_settings WHERE setting_key = 'pharmacy_expiry_alert_days'`);
    const alertDays = settingRes.rows.length > 0 ? parseInt(settingRes.rows[0].setting_value) : 30;

    const pendingRxRes = await db.query(`
      SELECT COUNT(DISTINCT p.id) FROM prescriptions p
      LEFT JOIN appointments a ON p.appointment_id = a.appointment_id
      LEFT JOIN packages pkg ON p.package_id = pkg.package_id
      WHERE ((a.status = 'pro_completed') OR (p.package_id IS NOT NULL AND (pkg.status IS NULL OR pkg.status != 'cancelled')))
        AND (p.pharmacy_status = 'pending' OR p.pharmacy_status IS NULL)
    `);
    const pendingRx = parseInt(pendingRxRes.rows[0].count);

    const processingRes = await db.query(`
      SELECT COUNT(DISTINCT p.id) FROM prescriptions p
      LEFT JOIN appointments a ON p.appointment_id = a.appointment_id
      LEFT JOIN packages pkg ON p.package_id = pkg.package_id
      WHERE ((a.status = 'pro_completed') OR (p.package_id IS NOT NULL AND (pkg.status IS NULL OR pkg.status != 'cancelled')))
        AND p.pharmacy_status = 'processing'
    `);
    const processing = parseInt(processingRes.rows[0].count);

    const dispensedTodayRes = await db.query(`
      SELECT COUNT(DISTINCT prescription_id) FROM prescription_items
      WHERE dispensed = true AND DATE(dispensed_at) = $1
    `, [today]);
    const dispensedToday = parseInt(dispensedTodayRes.rows[0].count);

    const lowStockRes = await db.query(`
      SELECT COUNT(DISTINCT mm.id)
      FROM medicine_master mm
      LEFT JOIN (
        SELECT medicine_id, COALESCE(SUM(quantity), 0) as total_qty
        FROM medicine_stock
        WHERE branch_id = $1 AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
        GROUP BY medicine_id
      ) s ON mm.id = s.medicine_id
      WHERE COALESCE(s.total_qty, 0) <= mm.reorder_level AND mm.status = 'active'
    `, [branchId]);
    const lowStock = parseInt(lowStockRes.rows[0].count);

    const expiringRes = await db.query(`
      SELECT COUNT(*) FROM medicine_stock
      WHERE branch_id = $1 AND quantity > 0
        AND expiry_date >= CURRENT_DATE
        AND expiry_date <= (CURRENT_DATE + ($2 || ' days')::INTERVAL)
    `, [branchId, alertDays]);
    const expiring = parseInt(expiringRes.rows[0].count);

    const outOfStockRes = await db.query(`
      SELECT COUNT(DISTINCT mm.id)
      FROM medicine_master mm
      LEFT JOIN (
        SELECT medicine_id, COALESCE(SUM(quantity), 0) as total_qty
        FROM medicine_stock
        WHERE branch_id = $1 AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
        GROUP BY medicine_id
      ) s ON mm.id = s.medicine_id
      WHERE COALESCE(s.total_qty, 0) = 0 AND mm.status = 'active'
    `, [branchId]);
    const outOfStock = parseInt(outOfStockRes.rows[0].count);

    const expiredRes = await db.query(`
      SELECT COUNT(*) FROM medicine_stock
      WHERE branch_id = $1 AND quantity > 0 AND expiry_date < CURRENT_DATE
    `, [branchId]);
    const expired = parseInt(expiredRes.rows[0].count);

    const returnsRes = await db.query(`
      SELECT COUNT(*) FROM medicine_returns WHERE branch_id = $1 AND DATE(created_at) = $2
    `, [branchId, today]);
    const returnsToday = parseInt(returnsRes.rows[0].count);

    const totalStockQtyRes = await db.query(`
      SELECT COALESCE(SUM(quantity), 0) as total_qty FROM medicine_stock WHERE branch_id = $1 AND expiry_date >= CURRENT_DATE
    `, [branchId]);
    const totalStockQuantity = parseInt(totalStockQtyRes.rows[0].total_qty);

    return res.json(formatResponse(true, {
      pending_rx: pendingRx,
      processing,
      dispensed_today: dispensedToday,
      low_stock: lowStock,
      expiring,
      out_of_stock: outOfStock,
      expired,
      returns_today: returnsToday,
      total_stock_quantity: totalStockQuantity
    }, 'Pharmacy dashboard metrics retrieved successfully'));
  } catch (err) {
    console.error('getDashboard error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// -------------------------------------------------------------
// 2. Prescription Queue & Process Prescription
// -------------------------------------------------------------
async function getPrescriptionQueue(req, res) {
  try {
    const { status, search, date } = req.query;
    let query = `
      WITH ranked_rx AS (
        SELECT p.*,
               ROW_NUMBER() OVER (
                 PARTITION BY COALESCE(p.appointment_id, p.id), p.pharmacy_status
                 ORDER BY
                   CASE
                     WHEN p.pharmacy_status = 'pending' THEN 1
                     WHEN p.pharmacy_status = 'processing' THEN 2
                     WHEN p.pharmacy_status = 'partially_dispensed' THEN 3
                     WHEN p.pharmacy_status = 'on_hold' THEN 4
                     WHEN p.pharmacy_status = 'dispensed' THEN 5
                     ELSE 6
                   END ASC,
                   p.id DESC
               ) as rn
        FROM prescriptions p
        WHERE p.appointment_id IS NOT NULL OR p.package_id IS NOT NULL
      )
      SELECT p.id as prescription_id, p.patient_id, p.doctor_id, p.package_id, p.created_at as prescription_date,
             COALESCE(p.pharmacy_status, 'pending'::pharmacy_status_enum) as pharmacy_status,
             pt.full_name as patient_name, pt.mobile_number,
             pt.patient_id as registration_id,
             COALESCE(u.full_name, 'PRO Desk') as doctor_name,
             a.appointment_id as token_no,
             COALESCE(a.status, 'pro_completed') as appointment_status,
             COALESCE(a.status, 'pro_completed') as pro_status,
             CASE
               WHEN pkg.package_id IS NOT NULL THEN
                 CASE WHEN pkg.payment_status = 'paid' THEN 'paid' ELSE 'pending' END
               WHEN b.status = 'refunded' THEN 'refunded'
               WHEN b.status = 'cancelled' THEN 'cancelled'
               WHEN b.bill_id IS NULL THEN 'unbilled'
               WHEN b.paid_amount >= b.final_amount AND b.final_amount > 0 THEN 'paid'
               WHEN b.paid_amount > 0 THEN 'partially_paid'
               WHEN b.status = 'created' THEN 'paid'
               ELSE 'pending'
             END as payment_status,
             (SELECT COUNT(*) FROM prescription_items pi WHERE pi.prescription_id = p.id) as items_count,
             (SELECT COUNT(*) FROM prescription_clarifications pc WHERE pc.prescription_id = p.id AND pc.status = 'open') as open_clarifications_count,
             pkg.package_name
      FROM ranked_rx p
      LEFT JOIN appointments a ON p.appointment_id = a.appointment_id
      JOIN patients pt ON p.patient_id = pt.patient_id
      LEFT JOIN doctors d ON p.doctor_id = d.doctor_id
      LEFT JOIN users u ON d.user_id = u.user_id
      LEFT JOIN packages pkg ON p.package_id = pkg.package_id
      LEFT JOIN LATERAL (
        SELECT b_sub.bill_id, b_sub.status, b_sub.final_amount,
               COALESCE(SUM(py_sub.amount) FILTER (WHERE py_sub.status = 'success'), 0) as paid_amount
        FROM bills b_sub
        LEFT JOIN payments py_sub ON b_sub.bill_id = py_sub.bill_id
        WHERE b_sub.patient_id = p.patient_id AND b_sub.bill_type = 'treatment'
        GROUP BY b_sub.bill_id, b_sub.status, b_sub.final_amount
        ORDER BY b_sub.bill_id DESC
        LIMIT 1
      ) b ON true
      WHERE (
        (a.status = 'pro_completed' AND p.rn = 1)
        OR (a.status = 'completed' AND p.pharmacy_status IN ('dispensed', 'partially_dispensed') AND p.rn = 1)
        OR (p.package_id IS NOT NULL AND (pkg.status IS NULL OR pkg.status != 'cancelled'))
      )
    `;
    const params = [];

    if (status) {
      if (status === 'processing') {
        query += ` AND p.pharmacy_status IN ('processing', 'partially_dispensed', 'on_hold')`;
      } else {
        params.push(status);
        query += ` AND p.pharmacy_status = $${params.length}`;
      }
    }

    if (date) {
      params.push(date);
      query += ` AND DATE(p.created_at) = $${params.length}`;
    }

    if (search && search.trim() !== '') {
      params.push(`%${search.trim()}%`);
      query += ` AND (pt.full_name ILIKE $${params.length} OR pt.mobile_number ILIKE $${params.length} OR CAST(p.id AS TEXT) ILIKE $${params.length} OR u.full_name ILIKE $${params.length} OR CAST(a.appointment_id AS TEXT) ILIKE $${params.length})`;
    }

    query += ` GROUP BY p.id, p.patient_id, p.doctor_id, p.package_id, p.created_at, p.pharmacy_status, pt.patient_id, pt.full_name, pt.mobile_number, u.full_name, a.appointment_id, a.status, b.bill_id, b.status, b.final_amount, b.paid_amount, pkg.package_id, pkg.package_name, pkg.payment_status ORDER BY p.id DESC`;
    const result = await db.query(query, params);
    const formattedRows = result.rows.map(row => ({
      ...row,
      items_count: parseInt(row.items_count) || 0
    }));
    return res.json(formatResponse(true, formattedRows, 'Pharmacy prescription queue retrieved successfully'));
  } catch (err) {
    console.error('getPrescriptionQueue error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function processPrescription(req, res) {
  try {
    const rxId = parseInt(req.params.id, 10);
    if (!rxId || isNaN(rxId)) {
      return res.status(400).json(formatResponse(false, null, 'Valid prescription ID is required'));
    }

    const rxRes = await db.query(`
      SELECT p.id as prescription_id, p.patient_id, p.doctor_id, p.appointment_id, p.package_id, p.created_at,
             COALESCE(p.branch_id, pt.branch_id, 1) as resolved_branch_id,
             COALESCE(p.pharmacy_status, 'pending'::pharmacy_status_enum) as pharmacy_status,
             pt.full_name as patient_name, pt.registration_id, pt.mobile_number, pt.age, pt.gender,
             COALESCE(u.full_name, 'PRO Desk') as doctor_name,
             a.appointment_date, COALESCE(a.status, 'pro_completed') as appointment_status,
             b.bill_id, b.bill_number, b.status as bill_status, b.final_amount,
             pkg.package_name, pkg.payment_status as package_payment_status,
             br.branch_name, br.branch_code,
             br.address as branch_address, br.phone_number as branch_phone, br.email as branch_email
      FROM prescriptions p
      LEFT JOIN appointments a ON p.appointment_id = a.appointment_id
      JOIN patients pt ON p.patient_id = pt.patient_id
      LEFT JOIN branches br ON COALESCE(p.branch_id, pt.branch_id, 1) = br.branch_id
      LEFT JOIN doctors d ON p.doctor_id = d.doctor_id
      LEFT JOIN users u ON d.user_id = u.user_id
      LEFT JOIN packages pkg ON p.package_id = pkg.package_id
      LEFT JOIN bills b ON p.patient_id = b.patient_id AND (b.bill_type IN ('treatment', 'package') OR b.package_id = p.package_id) AND COALESCE(b.status::text, '') NOT IN ('refunded', 'cancelled')
      WHERE p.id = $1
      ORDER BY b.bill_id DESC NULLS LAST
      LIMIT 1
    `, [rxId]);

    if (rxRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Prescription not found'));
    }

    const rx = rxRes.rows[0];
    if (isPharmacyCrossBranchForbidden(req, rx.resolved_branch_id)) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot access prescription from another branch'));
    }

    // Gating check: PRO completion required for consultation prescriptions; completed/already-dispensed/package prescriptions remain viewable
    if (!['pro_completed', 'completed'].includes(rx.appointment_status) && !rx.package_id && !['dispensed', 'partially_dispensed'].includes(rx.pharmacy_status)) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Prescription cannot be processed prior to PRO completed status'));
    }

    // Compute read-only billing/due summary for display (never blocks Pharmacy partial-payment dispensing)
    let resolvedPaymentStatus = 'paid';
    let dueAmount = 0;
    let paidAmount = 0;

    if (rx.package_id && rx.package_payment_status) {
      resolvedPaymentStatus = rx.package_payment_status === 'paid' ? 'paid' : rx.package_payment_status === 'partially_paid' ? 'partially_paid' : 'pending';
    } else if (rx.bill_id) {
      const payRes = await db.query(`
        SELECT
          GREATEST(0,
            COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.bill_id = $1 AND py.status = 'success'), 0) -
            COALESCE((SELECT SUM(rf.amount) FROM refunds rf WHERE rf.bill_id = $1), 0)
          ) as net_paid,
          COALESCE((SELECT due_amount FROM due_patients WHERE bill_id = $1 AND due_amount > 0 AND COALESCE(status, '') != 'paid' ORDER BY id DESC LIMIT 1), 0) as open_due
      `, [rx.bill_id]);
      paidAmount = parseFloat(payRes.rows[0]?.net_paid || 0);
      const finalAmt = parseFloat(rx.final_amount || 0);
      const calcDue = Math.max(0, Number((finalAmt - paidAmount).toFixed(2)));
      dueAmount = Math.max(calcDue, parseFloat(payRes.rows[0]?.open_due || 0));

      if (paidAmount >= finalAmt && finalAmt > 0 && dueAmount <= 0.01) {
        resolvedPaymentStatus = 'paid';
      } else if (paidAmount > 0 && dueAmount > 0.01) {
        resolvedPaymentStatus = 'partially_paid';
      } else if (dueAmount > 0.01) {
        resolvedPaymentStatus = 'due';
      } else {
        resolvedPaymentStatus = rx.bill_status === 'created' ? 'paid' : (rx.bill_status || 'paid');
      }
    }

    // Note: Fetching/viewing a prescription must NEVER mutate its status. Status remains strictly unchanged on GET.

    // Get items with open clarifications count per item
    const itemsRes = await db.query(`
      SELECT pi.*, mm.medicine_name, mm.generic_name, mm.strength as potency, mm.unit,
             (SELECT COUNT(*) FROM prescription_clarifications pc WHERE pc.prescription_item_id = pi.id AND pc.status = 'open') as open_clarifications_count
      FROM prescription_items pi
      JOIN medicine_master mm ON pi.medicine_id = mm.id
      WHERE pi.prescription_id = $1
      ORDER BY pi.id ASC
    `, [rxId]);

    const rxContact = sanitizeBranchContact(rx);
    return res.json(formatResponse(true, {
      prescription: {
        ...rx,
        ...rxContact,
        payment_status: resolvedPaymentStatus,
        due_amount: dueAmount,
        paid_amount: paidAmount
      },
      items: itemsRes.rows,
      pro_status: 'completed',
      payment_status: resolvedPaymentStatus,
      due_amount: dueAmount,
      paid_amount: paidAmount
    }, 'Prescription processed details retrieved successfully'));
  } catch (err) {
    console.error('processPrescription error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// -------------------------------------------------------------
// 3. Modify Days & Prescription Audit
// -------------------------------------------------------------
async function modifyPrescriptionItemDays(req, res) {
  const client = await db.pool.connect();
  try {
    const itemId = parseInt(req.params.item_id);
    const modified_days = req.body.modified_days || req.body.duration_days;
    const { reason } = req.body;

    if (!modified_days || !reason) {
      return res.status(400).json(formatResponse(false, null, 'modified_days (or duration_days) and reason are required'));
    }

    await client.query('BEGIN');

    const itemRes = await client.query(`
      SELECT pi.*, COALESCE(p.branch_id, pt.branch_id, 1) as rx_branch_id
      FROM prescription_items pi
      JOIN prescriptions p ON pi.prescription_id = p.id
      JOIN patients pt ON p.patient_id = pt.patient_id
      WHERE pi.id = $1
    `, [itemId]);
    if (itemRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Prescription item not found'));
    }

    const item = itemRes.rows[0];
    if (isPharmacyCrossBranchForbidden(req, item.rx_branch_id)) {
      await client.query('ROLLBACK');
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot modify prescription item from another branch'));
    }
    const origDays = item.duration_days || Math.max(1, Math.round(item.quantity / 2));
    const newDays = parseInt(modified_days);

    // Calculate daily multiplier from frequency (e.g. "2/day" or "1-0-1" -> 2)
    let dailyFreq = 2;
    if (item.frequency) {
      const match = item.frequency.match(/\d+/g);
      if (match) {
        dailyFreq = match.reduce((sum, n) => sum + parseInt(n), 0) || 2;
      }
    }

    const newQty = dailyFreq * newDays;

    // Record audit in prescription_modifications table
    const modRes = await client.query(`
      INSERT INTO prescription_modifications (
        prescription_item_id, field_changed, original_value, modified_value,
        modified_by, modifier_role, reason, status, branch_id
      ) VALUES ($1, 'duration', $2, $3, $4, 'pharmacy', $5, 'applied', 1)
      RETURNING *
    `, [itemId, String(origDays), String(newDays), req.user.user_id, reason]);

    // Update prescription_items duration_days and recalculated quantity
    const updatedItemRes = await client.query(`
      UPDATE prescription_items
      SET duration_days = $1, quantity = $2
      WHERE id = $3 RETURNING *
    `, [newDays, newQty, itemId]);

    await client.query('COMMIT');

    res.locals.auditEntry = { module: 'Pharmacy Prescription', action: 'Modify Duration Days', recordId: itemId, newValue: { original_days: origDays, modified_days: newDays, new_quantity: newQty } };
    return res.json(formatResponse(true, {
      modification: modRes.rows[0],
      updated_item: updatedItemRes.rows[0]
    }, 'Prescription item duration modified and quantity recalculated successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('modifyPrescriptionItemDays error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getItemModifications(req, res) {
  try {
    const itemId = parseInt(req.params.item_id);
    const result = await db.query(`
      SELECT pm.*, u.full_name as modified_by_name
      FROM prescription_modifications pm
      JOIN users u ON pm.modified_by = u.user_id
      WHERE pm.prescription_item_id = $1
      ORDER BY pm.id DESC
    `, [itemId]);
    return res.json(formatResponse(true, result.rows, 'Prescription item modifications audit trail retrieved successfully'));
  } catch (err) {
    console.error('getItemModifications error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// -------------------------------------------------------------
// 4. Stock Check & FEFO Batch Selection
// -------------------------------------------------------------
function isBatchExpired(expiryDate) {
  if (!expiryDate) return true;
  const expObj = new Date(expiryDate);
  if (isNaN(expObj.getTime())) return true;
  const expYear = expObj.getFullYear();
  const expMonth = String(expObj.getMonth() + 1).padStart(2, '0');
  const expDay = String(expObj.getDate()).padStart(2, '0');
  const expStr = `${expYear}-${expMonth}-${expDay}`;

  const now = new Date();
  const nowYear = now.getFullYear();
  const nowMonth = String(now.getMonth() + 1).padStart(2, '0');
  const nowDay = String(now.getDate()).padStart(2, '0');
  const todayStr = `${nowYear}-${nowMonth}-${nowDay}`;

  return expStr < todayStr;
}

async function checkPrescriptionStock(req, res) {
  try {
    const rxId = parseInt(req.params.id, 10);
    const rxCheck = await db.query(`
      SELECT p.id, COALESCE(p.branch_id, pt.branch_id, 1) as resolved_branch_id
      FROM prescriptions p
      JOIN patients pt ON p.patient_id = pt.patient_id
      WHERE p.id = $1
    `, [rxId]);
    if (rxCheck.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Prescription not found'));
    }
    if (isPharmacyCrossBranchForbidden(req, rxCheck.rows[0].resolved_branch_id)) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot check stock for prescription from another branch'));
    }
    const branchId = getEffectiveBranchId(req, rxCheck.rows[0].resolved_branch_id);

    const itemsRes = await db.query(`
      SELECT pi.*, mm.medicine_name, mm.generic_name, mm.strength as potency
      FROM prescription_items pi
      JOIN medicine_master mm ON pi.medicine_id = mm.id
      WHERE pi.prescription_id = $1
      ORDER BY pi.id ASC
    `, [rxId]);

    const results = [];
    for (const item of itemsRes.rows) {
      // Aggregate both non-expired positive stock and expired positive stock in this branch
      const stockSumRes = await db.query(`
        SELECT
          COALESCE(SUM(quantity) FILTER (WHERE (expiry_date IS NULL OR expiry_date >= CURRENT_DATE) AND quantity > 0), 0) as avail_qty,
          COALESCE(SUM(quantity) FILTER (WHERE expiry_date < CURRENT_DATE AND quantity > 0), 0) as expired_qty,
          COUNT(*) as total_batches_count
        FROM medicine_stock
        WHERE medicine_id = $1 AND branch_id = $2
      `, [item.medicine_id, branchId]);

      const availQty = parseInt(stockSumRes.rows[0].avail_qty, 10);
      const expiredQty = parseInt(stockSumRes.rows[0].expired_qty, 10);
      const totalBatchesCount = parseInt(stockSumRes.rows[0].total_batches_count, 10);
      const alreadyDispensed = item.dispense_status === 'dispensed'
        ? item.quantity
        : item.dispense_status === 'partially_dispensed'
        ? parseInt(item.dispensed_quantity || 0, 10)
        : 0;
      const remainingReqQty = Math.max(0, item.quantity - alreadyDispensed);
      const targetCheckQty = item.dispense_status === 'partially_dispensed' ? remainingReqQty : item.quantity;

      let status = 'available';
      if (availQty === 0) status = 'out_of_stock';
      else if (availQty < targetCheckQty) status = 'partially_available';

      // Check selected batch if present
      let selectedBatch = null;
      if (item.selected_batch_id) {
        const selRes = await db.query(`
          SELECT id, batch_number, quantity, expiry_date
          FROM medicine_stock
          WHERE id = $1 AND branch_id = $2 AND medicine_id = $3
        `, [item.selected_batch_id, branchId, item.medicine_id]);
        if (selRes.rows.length > 0) {
          const sb = selRes.rows[0];
          selectedBatch = {
            id: sb.id,
            batch_number: sb.batch_number,
            quantity: sb.quantity,
            expiry_date: sb.expiry_date,
            is_expired: isBatchExpired(sb.expiry_date)
          };
        }
      }

      results.push({
        item_id: item.id,
        medicine_id: item.medicine_id,
        medicine_name: item.medicine_name,
        potency: item.potency,
        required_quantity: item.quantity,
        remaining_required_quantity: remainingReqQty,
        available_quantity: availQty,
        expired_quantity: expiredQty,
        total_batches_count: totalBatchesCount,
        status,
        selected_batch: selectedBatch
      });
    }

    return res.json(formatResponse(true, results, 'Stock check completed successfully'));
  } catch (err) {
    console.error('checkPrescriptionStock error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getMedicineBatches(req, res) {
  try {
    const medicineId = parseInt(req.params.id, 10);
    const branchId = getEffectiveBranchId(req, 1);

    // FEFO: Order by expiry_date ASC
    const result = await db.query(`
      SELECT ms.*, mm.medicine_name, mm.strength as potency
      FROM medicine_stock ms
      JOIN medicine_master mm ON ms.medicine_id = mm.id
      WHERE ms.medicine_id = $1 AND ms.branch_id = $2 AND ms.quantity > 0 AND (ms.expiry_date IS NULL OR ms.expiry_date >= CURRENT_DATE)
      ORDER BY ms.expiry_date ASC
    `, [medicineId, branchId]);

    return res.json(formatResponse(true, result.rows, 'Medicine stock batches retrieved in FEFO order'));
  } catch (err) {
    console.error('getMedicineBatches error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function selectBatch(req, res) {
  try {
    const itemId = parseInt(req.params.item_id, 10);
    const stock_id = req.body.stock_id || req.body.selected_batch_id || req.body.batch_id;
    const dispensed_quantity = req.body.dispensed_quantity || req.body.dispense_quantity;
    const override = Boolean(req.body.override);
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';

    if (!stock_id) {
      return res.status(400).json(formatResponse(false, null, 'stock_id (or selected_batch_id) is required'));
    }

    const itemRes = await db.query(`
      SELECT pi.*, COALESCE(p.branch_id, pt.branch_id, 1) as rx_branch_id
      FROM prescription_items pi
      JOIN prescriptions p ON pi.prescription_id = p.id
      JOIN patients pt ON p.patient_id = pt.patient_id
      WHERE pi.id = $1
    `, [itemId]);
    if (itemRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Prescription item not found'));
    }
    const item = itemRes.rows[0];
    if (isPharmacyCrossBranchForbidden(req, item.rx_branch_id)) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot modify batch for prescription from another branch'));
    }
    const branchId = getEffectiveBranchId(req, item.rx_branch_id);

    const stockRes = await db.query(`SELECT * FROM medicine_stock WHERE id = $1`, [stock_id]);
    if (stockRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Stock batch not found'));
    }

    const stock = stockRes.rows[0];

    // Branch isolation check
    if (stock.branch_id !== branchId) {
      return res.status(422).json(formatResponse(false, null, `Stock batch does not belong to branch ${branchId}`));
    }

    // Medicine match check
    if (stock.medicine_id !== item.medicine_id) {
      return res.status(422).json(formatResponse(false, null, 'Stock batch does not belong to the prescribed medicine'));
    }

    // Reject expired or 0-qty batch
    if (stock.quantity <= 0 || isBatchExpired(stock.expiry_date)) {
      return res.status(422).json(formatResponse(false, null, 'Cannot select expired or zero-quantity stock batch for dispensing'));
    }

    // Enforce FEFO override permission: skipping an earlier-expiry usable batch requires Super Admin + reason
    const earliestRes = await db.query(`
      SELECT id, batch_number, expiry_date
      FROM medicine_stock
      WHERE medicine_id = $1 AND branch_id = $2 AND quantity > 0 AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
      ORDER BY expiry_date ASC
      LIMIT 1
    `, [item.medicine_id, branchId]);
    const earliestBatch = earliestRes.rows[0] || null;
    const isSkippingEarlierFefo = Boolean(
      earliestBatch &&
      earliestBatch.id !== stock.id &&
      new Date(stock.expiry_date) > new Date(earliestBatch.expiry_date)
    );

    if (override || isSkippingEarlierFefo) {
      if (req.user.role !== 'super_admin') {
        return res.status(403).json(formatResponse(false, null, 'Forbidden: Manual FEFO batch override requires Super Admin authorization'));
      }
      if (!reason) {
        return res.status(400).json(formatResponse(false, null, 'Reason is required when overriding FEFO batch selection'));
      }
    }

    const result = await db.query(`
      UPDATE prescription_items
      SET selected_batch_id = $1,
          dispense_status = CASE WHEN dispense_status IN ('dispensed', 'partially_dispensed') THEN dispense_status ELSE 'available' END,
          dispensed_quantity = CASE WHEN dispense_status = 'partially_dispensed' THEN dispensed_quantity ELSE COALESCE($2, quantity) END
      WHERE id = $3 RETURNING *
    `, [stock.id, dispensed_quantity || null, itemId]);

    if (override || isSkippingEarlierFefo) {
      res.locals.auditEntry = {
        module: 'Pharmacy FEFO Override',
        action: 'Override Batch Selection',
        recordId: itemId,
        oldValue: {
          prescription_id: item.prescription_id,
          previous_batch_id: item.selected_batch_id,
          fefo_recommended_batch_id: earliestBatch?.id || null,
          fefo_recommended_batch_number: earliestBatch?.batch_number || null
        },
        newValue: {
          selected_batch_id: stock.id,
          batch_number: stock.batch_number,
          expiry_date: stock.expiry_date
        },
        remarks: reason
      };
    }

    return res.json(formatResponse(true, result.rows[0], 'Batch selected successfully'));
  } catch (err) {
    console.error('selectBatch error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// -------------------------------------------------------------
// 5. Dispensing Workflow
// -------------------------------------------------------------
async function saveDispenseDraft(req, res) {
  try {
    const rxId = parseInt(req.params.id, 10);
    const { items } = req.body; // array of { item_id, stock_id, dispense_quantity, dispense_status, hold_reason }

    const rxCheck = await db.query(`
      SELECT p.id, p.pharmacy_status, COALESCE(p.branch_id, pt.branch_id, 1) as resolved_branch_id
      FROM prescriptions p
      JOIN patients pt ON p.patient_id = pt.patient_id
      WHERE p.id = $1
    `, [rxId]);
    if (rxCheck.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Prescription not found'));
    }
    if (isPharmacyCrossBranchForbidden(req, rxCheck.rows[0].resolved_branch_id)) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot save draft for prescription from another branch'));
    }
    if (['dispensed', 'cancelled'].includes(rxCheck.rows[0].pharmacy_status)) {
      return res.status(400).json(formatResponse(false, null, `Cannot save draft on a ${rxCheck.rows[0].pharmacy_status} prescription`));
    }

    if (items && Array.isArray(items)) {
      const allowedDraftStatuses = ['pending', 'available', 'partially_available', 'out_of_stock', 'on_hold', 'unavailable', 'clarification_requested'];
      for (const it of items) {
        if (!it.item_id) continue;
        const curItemRes = await db.query(
          `SELECT id, quantity, dispense_status, dispensed_quantity, selected_batch_id, hold_reason FROM prescription_items WHERE id = $1 AND prescription_id = $2`,
          [it.item_id, rxId]
        );
        if (curItemRes.rows.length === 0) continue;
        const curItem = curItemRes.rows[0];
        if (curItem.dispense_status === 'dispensed') continue;

        const nextBatchId = it.stock_id !== undefined ? (it.stock_id ? parseInt(it.stock_id, 10) : null) : curItem.selected_batch_id;
        const nextStatus = it.dispense_status && allowedDraftStatuses.includes(it.dispense_status)
          ? it.dispense_status
          : curItem.dispense_status;
        const nextHoldReason = it.hold_reason !== undefined ? (it.hold_reason || null) : curItem.hold_reason;

        // Preserve already-dispensed count for partially_dispensed items; otherwise save draft qty
        if (curItem.dispense_status === 'partially_dispensed') {
          await db.query(`
            UPDATE prescription_items
            SET selected_batch_id = $1, hold_reason = $2
            WHERE id = $3 AND prescription_id = $4
          `, [nextBatchId, nextHoldReason, curItem.id, rxId]);
        } else {
          let nextQty = curItem.dispensed_quantity || 0;
          if (it.dispense_quantity !== undefined && it.dispense_quantity !== null && it.dispense_quantity !== '') {
            const parsedQty = parseInt(it.dispense_quantity, 10);
            if (!isNaN(parsedQty) && parsedQty >= 0 && parsedQty <= curItem.quantity) {
              nextQty = parsedQty;
            }
          }
          await db.query(`
            UPDATE prescription_items
            SET selected_batch_id = $1,
                dispensed_quantity = $2,
                dispense_status = $3,
                hold_reason = $4
            WHERE id = $5 AND prescription_id = $6
          `, [nextBatchId, nextQty, nextStatus, nextHoldReason, curItem.id, rxId]);
        }
      }
    }

    return res.json(formatResponse(true, { prescription_id: rxId }, 'Dispensing draft saved successfully without deducting stock'));
  } catch (err) {
    console.error('saveDispenseDraft error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function completeDispensing(req, res) {
  const client = await db.pool.connect();
  try {
    const rxId = parseInt(req.params.id, 10);
    const { items } = req.body; // optional array of { item_id, stock_id, dispense_quantity }

    await client.query('BEGIN');

    const rxRes = await client.query(`
      SELECT p.*, COALESCE(p.branch_id, pt.branch_id, 1) as resolved_branch_id
      FROM prescriptions p
      JOIN patients pt ON p.patient_id = pt.patient_id
      WHERE p.id = $1 FOR UPDATE OF p
    `, [rxId]);
    if (rxRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Prescription not found'));
    }

    const rx = rxRes.rows[0];
    if (isPharmacyCrossBranchForbidden(req, rx.resolved_branch_id)) {
      await client.query('ROLLBACK');
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot dispense prescription from another branch'));
    }
    const branchId = getEffectiveBranchId(req, rx.resolved_branch_id);

    if (rx.pharmacy_status === 'dispensed') {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Prescription has already been dispensed'));
    }
    if (rx.pharmacy_status === 'cancelled') {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Cannot dispense a cancelled prescription'));
    }

    const allRxItems = await client.query(`
      SELECT pi.*, mm.medicine_name, mm.strength as potency, mm.unit
      FROM prescription_items pi
      JOIN medicine_master mm ON pi.medicine_id = mm.id
      WHERE pi.prescription_id = $1
      ORDER BY pi.id ASC
    `, [rxId]);
    if (allRxItems.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'No items found on prescription'));
    }

    const itemMetaById = new Map(allRxItems.rows.map(r => [r.id, r]));

    const itemsToProcess = items || allRxItems.rows
      .filter(i => !['dispensed', 'unavailable', 'on_hold', 'clarification_requested'].includes(i.dispense_status))
      .map(i => ({
        item_id: i.id,
        stock_id: i.dispense_status === 'partially_dispensed' ? null : i.selected_batch_id,
        dispense_quantity: i.dispense_status === 'partially_dispensed'
          ? Math.max(0, i.quantity - (i.dispensed_quantity || 0))
          : i.quantity
      }));

    if (!itemsToProcess || itemsToProcess.length === 0) {
      await client.query('ROLLBACK');
      return res.status(422).json(formatResponse(false, null, 'No dispensable items selected or remaining to dispense'));
    }

    let dispensedCount = 0;
    const roundItemsSnapshot = [];

    for (const it of itemsToProcess) {
      const itemRowRes = await client.query(`SELECT * FROM prescription_items WHERE id = $1 AND prescription_id = $2 FOR UPDATE`, [it.item_id, rxId]);
      if (itemRowRes.rows.length === 0) continue;
      const itemRow = itemRowRes.rows[0];
      const itemMeta = itemMetaById.get(itemRow.id) || {};

      // Skip already fully dispensed item
      if (itemRow.dispense_status === 'dispensed') {
        continue;
      }

      const alreadyDispensed = itemRow.dispense_status === 'partially_dispensed'
        ? parseInt(itemRow.dispensed_quantity || 0, 10)
        : 0;
      const remainingAllowed = Math.max(0, itemRow.quantity - alreadyDispensed);

      const stockId = it.stock_id !== undefined
        ? it.stock_id
        : (itemRow.dispense_status === 'partially_dispensed' ? null : itemRow.selected_batch_id);
      const dQty = parseInt(it.dispense_quantity !== undefined ? it.dispense_quantity : remainingAllowed, 10);

      if (isNaN(dQty) || dQty <= 0) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, `Dispense quantity must be greater than 0 for item ID ${itemRow.id}`));
      }
      if (dQty > remainingAllowed) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, `Dispense quantity (${dQty}) exceeds remaining prescribed quantity (${remainingAllowed}) for item ID ${itemRow.id}`));
      }

      const newDispensedQty = alreadyDispensed + dQty;

      if (!stockId) {
        // Auto-select FEFO batch(es) if stock_id not explicitly set
        // 1. Check if a single batch can fulfill dQty
        const singleBatchRes = await client.query(`
          SELECT * FROM medicine_stock
          WHERE medicine_id = $1 AND branch_id = $2 AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE) AND quantity >= $3
          ORDER BY expiry_date ASC LIMIT 1 FOR UPDATE
        `, [itemRow.medicine_id, branchId, dQty]);

        if (singleBatchRes.rows.length > 0) {
          const autoBatch = singleBatchRes.rows[0];
          await client.query(`
            UPDATE medicine_stock
            SET quantity = quantity - $1, updated_at = now()
            WHERE id = $2
          `, [dQty, autoBatch.id]);

          await client.query(`
            INSERT INTO stock_transactions (
              medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
            ) VALUES ($1, 'out', $2, $3, $4, $5, $6)
          `, [itemRow.medicine_id, -dQty, autoBatch.batch_number, `Rx #${rxId}`, req.user.user_id, branchId]);

          // Mark item dispensed once pharmacist dispenses any valid quantity
          const finalStatus = 'dispensed';
          await client.query(`
            UPDATE prescription_items
            SET dispensed = true, dispensed_quantity = $1, dispense_status = $2::item_dispense_status, selected_batch_id = $3,
                hold_reason = CASE WHEN $2::text = 'dispensed' THEN NULL ELSE hold_reason END,
                dispensed_at = now(), dispensed_by = $4
            WHERE id = $5
          `, [newDispensedQty, finalStatus, autoBatch.id, req.user.user_id, itemRow.id]);

          roundItemsSnapshot.push({
            item_id: itemRow.id,
            medicine_id: itemRow.medicine_id,
            medicine_name: itemMeta.medicine_name || null,
            potency: itemMeta.potency || null,
            dosage: itemRow.dosage || null,
            frequency: itemRow.frequency || null,
            duration_days: itemRow.duration_days || null,
            prescribed_qty: itemRow.quantity,
            dispensed_qty: dQty,
            cumulative_dispensed_qty: newDispensedQty,
            batch_number: autoBatch.batch_number || null,
            expiry_date: autoBatch.expiry_date || null,
            item_status: finalStatus
          });

          dispensedCount++;
          continue;
        }

        // 2. Rule 8: Partial stock across multiple valid batches -> allocate in FEFO order
        const multiBatchesRes = await client.query(`
          SELECT * FROM medicine_stock
          WHERE medicine_id = $1 AND branch_id = $2 AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE) AND quantity > 0
          ORDER BY expiry_date ASC FOR UPDATE
        `, [itemRow.medicine_id, branchId]);

        const totalAvailable = multiBatchesRes.rows.reduce((sum, b) => sum + b.quantity, 0);
        if (totalAvailable < dQty) {
          await client.query('ROLLBACK');
          return res.status(422).json(formatResponse(false, null, `Insufficient or expired stock for medicine ID ${itemRow.medicine_id}`));
        }

        let remainingToDeduct = dQty;
        const primaryBatchId = multiBatchesRes.rows[0].id;
        // Mark item dispensed once pharmacist dispenses any valid quantity
        const finalStatusMulti = 'dispensed';

        for (const mBatch of multiBatchesRes.rows) {
          if (remainingToDeduct <= 0) break;
          const deductFromThis = Math.min(mBatch.quantity, remainingToDeduct);

          await client.query(`
            UPDATE medicine_stock
            SET quantity = quantity - $1, updated_at = now()
            WHERE id = $2
          `, [deductFromThis, mBatch.id]);

          await client.query(`
            INSERT INTO stock_transactions (
              medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
            ) VALUES ($1, 'out', $2, $3, $4, $5, $6)
          `, [itemRow.medicine_id, -deductFromThis, mBatch.batch_number, `Rx #${rxId}`, req.user.user_id, branchId]);

          roundItemsSnapshot.push({
            item_id: itemRow.id,
            medicine_id: itemRow.medicine_id,
            medicine_name: itemMeta.medicine_name || null,
            potency: itemMeta.potency || null,
            dosage: itemRow.dosage || null,
            frequency: itemRow.frequency || null,
            duration_days: itemRow.duration_days || null,
            prescribed_qty: itemRow.quantity,
            dispensed_qty: deductFromThis,
            cumulative_dispensed_qty: newDispensedQty,
            batch_number: mBatch.batch_number || null,
            expiry_date: mBatch.expiry_date || null,
            item_status: finalStatusMulti
          });

          remainingToDeduct -= deductFromThis;
        }

        await client.query(`
          UPDATE prescription_items
          SET dispensed = true, dispensed_quantity = $1, dispense_status = $2::item_dispense_status, selected_batch_id = $3,
              hold_reason = CASE WHEN $2::text = 'dispensed' THEN NULL ELSE hold_reason END,
              dispensed_at = now(), dispensed_by = $4
          WHERE id = $5
        `, [newDispensedQty, finalStatusMulti, primaryBatchId, req.user.user_id, itemRow.id]);

        dispensedCount++;
        continue;
      }

      // Explicit stock_id provided
      const stockLockRes = await client.query(`
        SELECT * FROM medicine_stock WHERE id = $1 FOR UPDATE
      `, [stockId]);

      if (stockLockRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(422).json(formatResponse(false, null, `Stock batch ID ${stockId} not found`));
      }

      const stockRow = stockLockRes.rows[0];

      // Branch isolation check (Case 5)
      if (stockRow.branch_id !== branchId) {
        await client.query('ROLLBACK');
        return res.status(422).json(formatResponse(false, null, `Batch ${stockRow.batch_number} does not belong to branch ${branchId}`));
      }

      // Wrong medicine check (Case 6)
      if (stockRow.medicine_id !== itemRow.medicine_id) {
        await client.query('ROLLBACK');
        return res.status(422).json(formatResponse(false, null, `Batch ${stockRow.batch_number} does not belong to prescribed medicine ID ${itemRow.medicine_id}`));
      }

      // Validate quantity & expiry (Cases 1, 2, 3, 4)
      const expired = isBatchExpired(stockRow.expiry_date);
      if (stockRow.quantity < dQty || expired) {
        await client.query('ROLLBACK');
        return res.status(422).json(formatResponse(false, null, `Insufficient or expired stock for batch ${stockRow.batch_number}`));
      }

      // Decrement stock
      await client.query(`
        UPDATE medicine_stock
        SET quantity = quantity - $1, updated_at = now()
        WHERE id = $2
      `, [dQty, stockRow.id]);

      // Record stock transaction (out)
      await client.query(`
        INSERT INTO stock_transactions (
          medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
        ) VALUES ($1, 'out', $2, $3, $4, $5, $6)
      `, [itemRow.medicine_id, -dQty, stockRow.batch_number, `Rx #${rxId}`, req.user.user_id, branchId]);

      // Mark item dispensed once pharmacist dispenses any valid quantity
      const finalStatus = 'dispensed';
      await client.query(`
        UPDATE prescription_items
        SET dispensed = true, dispensed_quantity = $1, dispense_status = $2::item_dispense_status, selected_batch_id = $3,
            hold_reason = CASE WHEN $2::text = 'dispensed' THEN NULL ELSE hold_reason END,
            dispensed_at = now(), dispensed_by = $4
        WHERE id = $5
      `, [newDispensedQty, finalStatus, stockRow.id, req.user.user_id, itemRow.id]);

      roundItemsSnapshot.push({
        item_id: itemRow.id,
        medicine_id: itemRow.medicine_id,
        medicine_name: itemMeta.medicine_name || null,
        potency: itemMeta.potency || null,
        dosage: itemRow.dosage || null,
        frequency: itemRow.frequency || null,
        duration_days: itemRow.duration_days || null,
        prescribed_qty: itemRow.quantity,
        dispensed_qty: dQty,
        cumulative_dispensed_qty: newDispensedQty,
        batch_number: stockRow.batch_number || null,
        expiry_date: stockRow.expiry_date || null,
        item_status: finalStatus
      });

      dispensedCount++;
    }

    if (dispensedCount === 0) {
      await client.query('ROLLBACK');
      return res.status(422).json(formatResponse(false, null, 'No eligible items could be dispensed (items may already be dispensed or out of stock)'));
    }

    // Determine overall prescription pharmacy status
    const postItemsRes = await client.query(`SELECT * FROM prescription_items WHERE prescription_id = $1`, [rxId]);
    const totalItems = postItemsRes.rows.length;
    const fullyDispensed = postItemsRes.rows.filter(i => i.dispense_status === 'dispensed').length;

    let overallStatus = 'partially_dispensed';
    if (fullyDispensed === totalItems) overallStatus = 'dispensed';

    await client.query(`UPDATE prescriptions SET pharmacy_status = $1 WHERE id = $2`, [overallStatus, rxId]);

    // Persist dispense round slip snapshot so it can be viewed & reprinted accurately at any time
    await ensureDispenseSlipsTable(client);
    const roundAgg = await client.query(
      `SELECT COALESCE(MAX(round_number), 0) AS max_round FROM prescription_dispense_slips WHERE prescription_id = $1`,
      [rxId]
    );
    const nextRound = parseInt(roundAgg.rows[0]?.max_round || 0, 10) + 1;
    const slipNumber = `SLIP-RX-${rxId}-R${nextRound}`;
    const dispUserName = req.user.full_name || req.user.username || 'Pharmacist';

    const slipInsert = await client.query(
      `INSERT INTO prescription_dispense_slips (
         prescription_id, branch_id, round_number, slip_number,
         dispensed_by, dispensed_by_name, pharmacy_status_after,
         items_snapshot
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       RETURNING *`,
      [rxId, branchId, nextRound, slipNumber, req.user.user_id, dispUserName, overallStatus, JSON.stringify(roundItemsSnapshot)]
    );

    await client.query('COMMIT');

    res.locals.auditEntry = { module: 'Pharmacy Dispensing', action: 'Complete Dispensing', recordId: rxId, newValue: { status: overallStatus, items_dispensed: dispensedCount, slip_number: slipNumber } };
    return res.json(formatResponse(true, {
      prescription_id: rxId,
      pharmacy_status: overallStatus,
      dispensed_items_count: dispensedCount,
      dispense_slip: slipInsert.rows[0]
    }, overallStatus === 'dispensed'
      ? 'Prescription dispensing completed successfully'
      : 'Partial prescription dispensing completed successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('completeDispensing error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function updateItemDispenseStatus(req, res) {
  try {
    const itemId = parseInt(req.params.item_id, 10);
    const { dispense_status, hold_reason } = req.body;

    const VALID_ITEM_STATUSES = [
      'pending', 'available', 'partially_available', 'out_of_stock',
      'on_hold', 'clarification_requested', 'dispensed', 'partially_dispensed', 'unavailable'
    ];
    if (!dispense_status || !VALID_ITEM_STATUSES.includes(dispense_status)) {
      return res.status(400).json(formatResponse(false, null, `Valid dispense_status is required (${VALID_ITEM_STATUSES.join(', ')})`));
    }

    const trimmedReason = typeof hold_reason === 'string' ? hold_reason.trim() : '';
    if (['unavailable', 'on_hold'].includes(dispense_status) && !trimmedReason) {
      return res.status(400).json(formatResponse(false, null, 'A reason is required when marking an item unavailable or on hold'));
    }

    const existingRes = await db.query(`
      SELECT pi.*, COALESCE(p.branch_id, pt.branch_id, 1) as rx_branch_id
      FROM prescription_items pi
      JOIN prescriptions p ON pi.prescription_id = p.id
      JOIN patients pt ON p.patient_id = pt.patient_id
      WHERE pi.id = $1
    `, [itemId]);
    if (existingRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Prescription item not found'));
    }

    const existing = existingRes.rows[0];
    if (isPharmacyCrossBranchForbidden(req, existing.rx_branch_id)) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot update item status for another branch'));
    }

    const result = await db.query(`
      UPDATE prescription_items
      SET dispense_status = $1::item_dispense_status,
          hold_reason = $2,
          dispensed = CASE WHEN $1::text = 'pending' THEN false ELSE dispensed END
      WHERE id = $3 RETURNING *
    `, [dispense_status, trimmedReason || null, itemId]);

    res.locals.auditEntry = {
      module: 'Pharmacy Dispensing',
      action: 'Update Item Dispense Status',
      recordId: itemId,
      oldValue: {
        prescription_id: existing.prescription_id,
        medicine_id: existing.medicine_id,
        dispense_status: existing.dispense_status,
        hold_reason: existing.hold_reason
      },
      newValue: {
        prescription_id: existing.prescription_id,
        medicine_id: existing.medicine_id,
        dispense_status: result.rows[0].dispense_status,
        hold_reason: result.rows[0].hold_reason
      },
      remarks: trimmedReason || null
    };

    return res.json(formatResponse(true, result.rows[0], 'Prescription item dispense status updated successfully'));
  } catch (err) {
    console.error('updateItemDispenseStatus error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// -------------------------------------------------------------
// 6. Prescription Clarification Workflow
// -------------------------------------------------------------
async function createClarification(req, res) {
  const client = await db.pool.connect();
  try {
    const { prescription_id, prescription_item_id, issue_type, description, priority, remarks } = req.body;
    if (!prescription_id || !issue_type || !description || !description.trim()) {
      return res.status(400).json(formatResponse(false, null, 'prescription_id, issue_type, and description are required'));
    }

    const validIssueTypes = [
      'medicine_unavailable', 'dosage_clarification', 'quantity_clarification',
      'prescription_error', 'duration_clarification', 'substitution_request', 'other'
    ];
    let mappedIssueType = issue_type;
    if (issue_type === 'dosage' || issue_type === 'potency') mappedIssueType = 'dosage_clarification';
    else if (issue_type === 'stock_unavailable') mappedIssueType = 'medicine_unavailable';
    else if (issue_type === 'interaction') mappedIssueType = 'other';
    else if (issue_type === 'substitution') mappedIssueType = 'substitution_request';

    if (!validIssueTypes.includes(mappedIssueType)) {
      return res.status(400).json(formatResponse(false, null, `Invalid issue_type. Must be one of: ${validIssueTypes.join(', ')}`));
    }

    const validPriorities = ['low', 'normal', 'high', 'urgent'];
    let mappedPriority = (priority || 'normal').toLowerCase();
    if (mappedPriority === 'medium') mappedPriority = 'normal';
    if (!validPriorities.includes(mappedPriority)) {
      return res.status(400).json(formatResponse(false, null, `Invalid priority. Must be one of: ${validPriorities.join(', ')}`));
    }

    const branchId = req.user.branch_id || 1;

    await client.query('BEGIN');

    const rxRes = await client.query(`
      SELECT p.id, p.patient_id, COALESCE(p.branch_id, pt.branch_id, 1) as resolved_branch_id
      FROM prescriptions p
      JOIN patients pt ON p.patient_id = pt.patient_id
      WHERE p.id = $1
    `, [prescription_id]);

    if (rxRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Prescription not found'));
    }
    if (isPharmacyCrossBranchForbidden(req, rxRes.rows[0].resolved_branch_id)) {
      await client.query('ROLLBACK');
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot submit clarification for another branch'));
    }

    const patientId = rxRes.rows[0].patient_id;

    if (prescription_item_id) {
      const itemCheck = await client.query(`
        SELECT id, medicine_id FROM prescription_items 
        WHERE id = $1 AND prescription_id = $2
      `, [prescription_item_id, prescription_id]);

      if (itemCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json(formatResponse(false, null, 'Prescription item not found on this prescription'));
      }
    }

    const result = await client.query(`
      INSERT INTO prescription_clarifications (
        prescription_id, prescription_item_id, patient_id, raised_by,
        issue_type, description, priority, remarks, status, branch_id
      ) VALUES ($1, $2, $3, $4, $5::clarification_issue_type, $6, $7::clarification_priority, $8, 'open', $9)
      RETURNING *
    `, [prescription_id, prescription_item_id || null, patientId, req.user.user_id, mappedIssueType, description.trim(), mappedPriority, remarks ? remarks.trim() : null, branchId]);

    if (prescription_item_id) {
      await client.query(`
        UPDATE prescription_items SET dispense_status = 'clarification_requested' WHERE id = $1
      `, [prescription_item_id]);
    }

    await client.query('COMMIT');
    res.locals.auditEntry = { module: 'Pharmacy Clarification', action: 'Create Clarification', recordId: result.rows[0].id, newValue: result.rows[0] };
    return res.status(201).json(formatResponse(true, result.rows[0], 'Prescription clarification request submitted to Doctor successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('createClarification error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getClarifications(req, res) {
  try {
    const { status, priority, search } = req.query;
    const branchId = req.user.branch_id || 1;

    let query = `
      SELECT 
        pc.*, 
        pc.doctor_response as response,
        p.full_name as patient_name, 
        p.mobile_number,
        u.full_name as raised_by_name, 
        du.full_name as responded_by_name,
        doc_u.full_name as doctor_name,
        pr.appointment_id,
        pi.dosage as item_dosage,
        pi.quantity as item_quantity,
        pi.dispense_status as item_dispense_status,
        mm.medicine_name,
        mm.strength as medicine_strength
      FROM prescription_clarifications pc
      JOIN patients p ON pc.patient_id = p.patient_id
      JOIN users u ON pc.raised_by = u.user_id
      LEFT JOIN users du ON pc.responded_by = du.user_id
      LEFT JOIN prescriptions pr ON pc.prescription_id = pr.id
      LEFT JOIN doctors d ON pr.doctor_id = d.doctor_id
      LEFT JOIN users doc_u ON d.user_id = doc_u.user_id
      LEFT JOIN prescription_items pi ON pc.prescription_item_id = pi.id
      LEFT JOIN medicine_master mm ON pi.medicine_id = mm.id
      WHERE pc.branch_id = $1
    `;
    const params = [branchId];

    if (status) {
      let mappedStatus = status.toLowerCase();
      if (mappedStatus === 'pending') mappedStatus = 'open';
      params.push(mappedStatus);
      query += ` AND pc.status = $${params.length}::clarification_status`;
    }

    if (priority) {
      let mappedPriority = priority.toLowerCase();
      if (mappedPriority === 'medium') mappedPriority = 'normal';
      params.push(mappedPriority);
      query += ` AND pc.priority = $${params.length}::clarification_priority`;
    }

    if (search && search.trim()) {
      const s = search.trim();
      params.push(`%${s}%`);
      const sIndex = params.length;
      if (!isNaN(s) && Number.isInteger(Number(s))) {
        params.push(parseInt(s));
        const numIndex = params.length;
        query += ` AND (p.full_name ILIKE $${sIndex} OR p.mobile_number ILIKE $${sIndex} OR doc_u.full_name ILIKE $${sIndex} OR mm.medicine_name ILIKE $${sIndex} OR pc.prescription_id = $${numIndex} OR pc.id = $${numIndex})`;
      } else {
        query += ` AND (p.full_name ILIKE $${sIndex} OR p.mobile_number ILIKE $${sIndex} OR doc_u.full_name ILIKE $${sIndex} OR mm.medicine_name ILIKE $${sIndex})`;
      }
    }

    query += ` ORDER BY pc.id DESC`;
    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'Prescription clarifications list retrieved successfully'));
  } catch (err) {
    console.error('getClarifications error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function closeClarification(req, res) {
  const client = await db.pool.connect();
  try {
    const cId = parseInt(req.params.id || req.body.clarification_id);
    const { remarks, resolution_notes } = req.body;
    const finalRemarks = remarks || resolution_notes || null;

    if (isNaN(cId)) {
      return res.status(400).json(formatResponse(false, null, 'Valid clarification ID is required'));
    }

    await client.query('BEGIN');

    const cCheck = await client.query(`SELECT * FROM prescription_clarifications WHERE id = $1`, [cId]);
    if (cCheck.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Clarification request not found'));
    }

    const clar = cCheck.rows[0];

    const result = await client.query(`
      UPDATE prescription_clarifications
      SET status = 'closed', remarks = COALESCE($1, remarks)
      WHERE id = $2 RETURNING *
    `, [finalRemarks ? finalRemarks.trim() : null, cId]);

    // If linked to an item that was clarification_requested, unblock it for dispensing
    if (clar.prescription_item_id) {
      await client.query(`
        UPDATE prescription_items
        SET dispense_status = 'pending'
        WHERE id = $1 AND dispense_status = 'clarification_requested'
      `, [clar.prescription_item_id]);
    }

    await client.query('COMMIT');
    res.locals.auditEntry = { module: 'Pharmacy Clarification', action: 'Close Clarification', recordId: cId, newValue: result.rows[0] };
    return res.json(formatResponse(true, result.rows[0], 'Clarification request closed successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('closeClarification error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

// -------------------------------------------------------------
// 7. Inventory & Medicine Master
// -------------------------------------------------------------

// Helper to generate padded sequential medicine serial number (collision-proof)
async function generateMedicineSerial(client = null) {
  const runner = client || db;
  const maxRes = await runner.query(`
    SELECT COALESCE(MAX(CAST(SUBSTRING(serial_number FROM '^MED-([0-9]+)$') AS INTEGER)), 0) as max_num 
    FROM medicine_master
  `);
  let nextNum = parseInt(maxRes.rows[0]?.max_num || 0) + 1;
  let candidate = `MED-${String(nextNum).padStart(5, '0')}`;

  let check = await runner.query(`SELECT 1 FROM medicine_master WHERE serial_number = $1`, [candidate]);
  while (check.rows.length > 0) {
    nextNum++;
    candidate = `MED-${String(nextNum).padStart(5, '0')}`;
    check = await runner.query(`SELECT 1 FROM medicine_master WHERE serial_number = $1`, [candidate]);
  }
  return candidate;
}

async function getNextMedicineSerial(req, res) {
  try {
    const nextSerial = await generateMedicineSerial();
    return res.json(formatResponse(true, { serial_number: nextSerial }, 'Next medicine serial number retrieved successfully'));
  } catch (err) {
    console.error('getNextMedicineSerial error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getMedicines(req, res) {
  try {
    const { search, category, status } = req.query;
    let query = `
      SELECT mm.*,
             COALESCE(mm.serial_number, 'MED-' || LPAD(mm.id::text, 5, '0')) as serial_number,
             COALESCE((SELECT SUM(ms.quantity) FROM medicine_stock ms WHERE ms.medicine_id = mm.id), 0)::integer as quantity,
             (SELECT ms.expiry_date
              FROM medicine_stock ms
              WHERE ms.medicine_id = mm.id AND ms.quantity > 0
              ORDER BY ms.expiry_date ASC NULLS LAST
              LIMIT 1) as expiry_date
      FROM medicine_master mm
      WHERE 1=1
    `;
    const params = [];

    if (category) {
      params.push(category);
      query += ` AND mm.category = $${params.length}`;
    }
    if (status) {
      params.push(status);
      query += ` AND mm.status = $${params.length}`;
    } else {
      query += ` AND mm.status != 'deleted'`;
    }
    const rawSearch = (search || req.query.q || '').trim();
    if (rawSearch && rawSearch !== '%') {
      const esc = escapeLike(rawSearch);
      params.push(`%${esc}%`);
      query += ` AND (mm.medicine_name ILIKE $${params.length} OR mm.generic_name ILIKE $${params.length} OR mm.serial_number ILIKE $${params.length} OR mm.strength ILIKE $${params.length} OR mm.manufacturer ILIKE $${params.length})`;

      const exactIdx = params.length + 1;
      params.push(rawSearch);
      const prefixIdx = params.length + 1;
      params.push(`${esc}%`);

      query += ` ORDER BY 
        CASE 
          WHEN LOWER(mm.medicine_name) = LOWER($${exactIdx}) OR LOWER(mm.serial_number) = LOWER($${exactIdx}) THEN 1
          WHEN LOWER(mm.medicine_name) ILIKE $${prefixIdx} OR LOWER(mm.serial_number) ILIKE $${prefixIdx} THEN 2
          ELSE 3
        END,
        mm.updated_at DESC NULLS LAST, mm.id DESC`;
    } else {
      query += ` ORDER BY mm.updated_at DESC NULLS LAST, mm.id DESC`;
    }
    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'Medicine master list retrieved successfully'));
  } catch (err) {
    console.error('getMedicines error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function createMedicine(req, res) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const { 
      medicine_name, 
      strength, 
      potency, 
      quantity,
      expiry_date,
      generic_name, 
      medicine_type, 
      unit, 
      category, 
      manufacturer, 
      reorder_level 
    } = req.body;

    if (!medicine_name || !medicine_name.trim()) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Medicine Name is required'));
    }

    const rawStrength = strength !== undefined && strength !== null
      ? strength
      : (potency !== undefined && potency !== null ? potency : '');
    const trimmedStrength = String(rawStrength).trim();
    const medStrength = trimmedStrength !== '' ? trimmedStrength : null;

    let numQty = null;
    if (quantity !== undefined && quantity !== null && quantity !== '') {
      numQty = parseInt(quantity, 10);
      if (isNaN(numQty) || numQty < 0) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, 'Quantity must be a valid non-negative number (0 or greater)'));
      }
    }

    const cleanExpiryDate = expiry_date ? String(expiry_date).trim() : null;
    if (numQty !== null && numQty > 0 && !cleanExpiryDate) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Expiry Date is required when adding stock quantity'));
    }

    // Duplicate check: if duplicate exists (treating NULL and "" strength identically), MERGE instead of erroring
    const dupCheck = await client.query(
      `SELECT id, serial_number, medicine_name, strength 
       FROM medicine_master 
       WHERE LOWER(REGEXP_REPLACE(TRIM(medicine_name), '\\s+', ' ', 'g')) = LOWER(REGEXP_REPLACE(TRIM($1), '\\s+', ' ', 'g'))
         AND COALESCE(LOWER(TRIM(strength)), '') = LOWER(TRIM(COALESCE($2, '')))
         AND status != 'deleted'
       ORDER BY id ASC
       LIMIT 1`,
      [medicine_name.trim(), medStrength || '']
    );

    if (dupCheck.rows.length > 0) {
      const existingMed = dupCheck.rows[0];
      const branchId = req.user?.branch_id || 1;

      // Add incoming quantity to existing medicine's stock if provided
      if (numQty !== null && numQty > 0) {
        const batchNum = `INIT-${existingMed.id}`;

        await client.query(`
          INSERT INTO medicine_stock (
            medicine_id, batch_number, expiry_date, quantity, branch_id, received_date
          ) VALUES ($1, $2, $3::date, $4, $5, CURRENT_DATE)
          ON CONFLICT (medicine_id, batch_number) 
          DO UPDATE SET quantity = medicine_stock.quantity + $4, expiry_date = EXCLUDED.expiry_date, updated_at = now()
        `, [existingMed.id, batchNum, cleanExpiryDate, numQty, branchId]);

        await client.query(`
          INSERT INTO stock_transactions (
            medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
          ) VALUES ($1, 'in', $2, $3, 'Quantity added via duplicate medicine formulary entry', $4, $5)
        `, [existingMed.id, numQty, batchNum, req.user?.user_id, branchId]);
      }

      // Touch updated_at so it moves to top of list
      const updateRes = await client.query(`
        UPDATE medicine_master
        SET updated_at = now()
        WHERE id = $1
        RETURNING *
      `, [existingMed.id]);

      // Calculate total current stock quantity
      const qtyRes = await client.query(
        `SELECT SUM(quantity) as quantity FROM medicine_stock WHERE medicine_id = $1`,
        [existingMed.id]
      );
      const totalQty = qtyRes.rows[0]?.quantity !== null ? parseInt(qtyRes.rows[0]?.quantity, 10) : null;

      const mergedRecord = {
        ...updateRes.rows[0],
        quantity: totalQty,
        merged: true
      };

      await client.query('COMMIT');

      res.locals.auditEntry = { 
        module: 'Pharmacy Master', 
        action: 'Merge Medicine Master Item', 
        recordId: existingMed.id, 
        newValue: mergedRecord 
      };

      const strengthLabel = existingMed.strength ? ` (${existingMed.strength})` : '';
      const msg = numQty !== null && numQty > 0
        ? `Medicine "${existingMed.medicine_name}"${strengthLabel} already exists with Serial Number ${existingMed.serial_number}. Added ${numQty} to existing quantity (Total: ${totalQty}).`
        : `Medicine "${existingMed.medicine_name}"${strengthLabel} already exists with Serial Number ${existingMed.serial_number}. Formulary record moved to top.`;

      return res.status(200).json(formatResponse(true, mergedRecord, msg));
    }

    // Generate atomic sequential serial number for new medicine
    const serialNumber = await generateMedicineSerial(client);

    const result = await client.query(`
      INSERT INTO medicine_master (
        serial_number, medicine_name, generic_name, medicine_type, strength, unit, category, manufacturer, reorder_level, status, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active', now())
      RETURNING *
    `, [
      serialNumber,
      medicine_name.trim(),
      generic_name ? generic_name.trim() : null,
      medicine_type || 'dilution',
      medStrength,
      unit || 'pcs',
      category || 'General',
      manufacturer || null,
      reorder_level ? parseInt(reorder_level, 10) : 10
    ]);

    const createdMed = result.rows[0];

    // If optional quantity is provided and > 0, record initial stock
    if (numQty !== null && numQty > 0) {
      const branchId = req.user?.branch_id || 1;
      const batchNum = `INIT-${createdMed.id}`;

      const stockRes = await client.query(`
        INSERT INTO medicine_stock (
          medicine_id, batch_number, expiry_date, quantity, branch_id, received_date
        ) VALUES ($1, $2, $3::date, $4, $5, CURRENT_DATE)
        ON CONFLICT (medicine_id, batch_number) 
        DO UPDATE SET quantity = medicine_stock.quantity + $4, expiry_date = EXCLUDED.expiry_date, updated_at = now()
        RETURNING *
      `, [createdMed.id, batchNum, cleanExpiryDate, numQty, branchId]);

      await client.query(`
        INSERT INTO stock_transactions (
          medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
        ) VALUES ($1, 'in', $2, $3, 'Initial stock on formulary creation', $4, $5)
      `, [createdMed.id, numQty, batchNum, req.user?.user_id, branchId]);

      createdMed.initial_stock = stockRes.rows[0];
      createdMed.quantity = numQty;
    } else {
      createdMed.quantity = null;
    }

    await client.query('COMMIT');

    res.locals.auditEntry = { 
      module: 'Pharmacy Master', 
      action: 'Create Medicine Master Item', 
      recordId: createdMed.id, 
      newValue: createdMed 
    };
    return res.status(201).json(formatResponse(true, createdMed, 'Medicine added to pharmacy formulary successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('createMedicine error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function updateMedicine(req, res) {
  const client = await db.pool.connect();
  try {
    const medId = parseInt(req.params.id, 10);
    if (isNaN(medId)) {
      return res.status(400).json(formatResponse(false, null, 'Invalid medicine ID'));
    }

    const { 
      medicine_name, 
      medicineName,
      strength, 
      potency, 
      quantity, 
      generic_name, 
      medicine_type, 
      unit, 
      category, 
      manufacturer, 
      reorder_level, 
      status,
      expiry_date 
    } = req.body;

    await client.query('BEGIN');

    // 1. Fetch current medicine
    const currentRes = await client.query(`SELECT * FROM medicine_master WHERE id = $1`, [medId]);
    if (currentRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Medicine not found'));
    }
    const current = currentRes.rows[0];

    const rawName = medicine_name !== undefined ? medicine_name : (medicineName !== undefined ? medicineName : current.medicine_name);
    const rawStrength = strength !== undefined ? strength : (potency !== undefined ? potency : current.strength);

    const newName = (rawName !== null && rawName !== undefined ? String(rawName).trim() : '');
    const trimmedStrength = (rawStrength !== null && rawStrength !== undefined ? String(rawStrength).trim() : '');
    const newStrength = trimmedStrength !== '' ? trimmedStrength : null;

    if (!newName) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Medicine Name cannot be empty'));
    }

    let parsedQty = undefined;
    if (quantity !== undefined && quantity !== null && quantity !== '') {
      const q = parseInt(quantity, 10);
      if (isNaN(q) || q < 0) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, 'Quantity must be a valid non-negative number'));
      }
      parsedQty = q;
    }

    let parsedExpiryDate = null;
    if (expiry_date !== undefined && expiry_date !== null && String(expiry_date).trim() !== '') {
      const trimmedExp = String(expiry_date).trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmedExp)) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, 'Expiry Date must be a valid YYYY-MM-DD date'));
      }
      parsedExpiryDate = trimmedExp;
    }

    const branchId = req.user?.branch_id || 1;
    const userId = req.user?.user_id || 1;

    // 2. Check collision with ANOTHER active medicine in the formulary (case-insensitive, normalized whitespace, NULL == '')
    const collisionCheck = await client.query(
      `SELECT * FROM medicine_master 
       WHERE LOWER(REGEXP_REPLACE(TRIM(medicine_name), '\\s+', ' ', 'g')) = LOWER(REGEXP_REPLACE(TRIM($1), '\\s+', ' ', 'g')) 
         AND (
           LOWER(REGEXP_REPLACE(TRIM(COALESCE(strength, '')), '\\s+', '', 'g')) = LOWER(REGEXP_REPLACE(TRIM($2), '\\s+', '', 'g'))
           OR LOWER(REGEXP_REPLACE(TRIM(COALESCE(strength, '')), '\\s+', ' ', 'g')) = LOWER(REGEXP_REPLACE(TRIM($2), '\\s+', ' ', 'g'))
         )
         AND id != $3 
         AND status != 'deleted'
       ORDER BY id ASC
       LIMIT 1`,
      [newName, newStrength || '', medId]
    );

    // CASE A: COLLISION DETECTED -> MERGE CURRENT (SOURCE) INTO EXISTING TARGET
    if (collisionCheck.rows.length > 0) {
      const targetMed = collisionCheck.rows[0];
      const sourceId = current.id;
      const targetId = targetMed.id;

      // If user explicitly modified the quantity in the edit form, adjust source's stock before consolidation
      if (parsedQty !== undefined) {
        const curSourceStockRes = await client.query(
          `SELECT COALESCE(SUM(quantity), 0) as total FROM medicine_stock WHERE medicine_id = $1`,
          [sourceId]
        );
        const curSourceStock = parseInt(curSourceStockRes.rows[0].total, 10);
        const diff = parsedQty - curSourceStock;

        if (diff > 0) {
          const batchNum = `INIT-${sourceId}`;
          await client.query(`
            INSERT INTO medicine_stock (
              medicine_id, batch_number, expiry_date, quantity, branch_id, received_date
            ) VALUES ($1, $2, CURRENT_DATE + INTERVAL '2 years', $3, $4, CURRENT_DATE)
            ON CONFLICT (medicine_id, batch_number)
            DO UPDATE SET quantity = medicine_stock.quantity + $3, updated_at = now()
          `, [sourceId, batchNum, diff, branchId]);

          await client.query(`
            INSERT INTO stock_transactions (
              medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
            ) VALUES ($1, 'in', $2, $3, 'Quantity adjusted prior to merge', $4, $5)
          `, [sourceId, diff, batchNum, userId, branchId]);
        } else if (diff < 0) {
          let remaining = Math.abs(diff);
          const sourceBatches = await client.query(
            `SELECT id, quantity, batch_number FROM medicine_stock WHERE medicine_id = $1 AND quantity > 0 ORDER BY id DESC`,
            [sourceId]
          );
          for (const b of sourceBatches.rows) {
            if (remaining <= 0) break;
            const deduct = Math.min(b.quantity, remaining);
            await client.query(
              `UPDATE medicine_stock SET quantity = quantity - $1, updated_at = now() WHERE id = $2`,
              [deduct, b.id]
            );
            await client.query(`
              INSERT INTO stock_transactions (
                medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
              ) VALUES ($1, 'out', $2, $3, 'Quantity adjusted prior to merge', $4, $5)
            `, [sourceId, deduct, b.batch_number || `INIT-${sourceId}`, userId, branchId]);
            remaining -= deduct;
          }
        }
      }

      // Handle stock migration from source to target
      const sourceStocks = await client.query(
        `SELECT * FROM medicine_stock WHERE medicine_id = $1`,
        [sourceId]
      );

      for (const sStock of sourceStocks.rows) {
        const targetStockCheck = await client.query(
          `SELECT id, quantity FROM medicine_stock WHERE medicine_id = $1 AND batch_number = $2`,
          [targetId, sStock.batch_number]
        );

        if (targetStockCheck.rows.length > 0) {
          // Combine stock into target batch
          await client.query(
            `UPDATE medicine_stock SET quantity = quantity + $1, updated_at = now() WHERE id = $2`,
            [sStock.quantity, targetStockCheck.rows[0].id]
          );
          // Re-link stock_id in dependent tables before deleting duplicate source batch
          await client.query(`UPDATE stock_adjustments SET stock_id = $1 WHERE stock_id = $2`, [targetStockCheck.rows[0].id, sStock.id]);
          await client.query(`UPDATE medicine_returns SET stock_id = $1 WHERE stock_id = $2`, [targetStockCheck.rows[0].id, sStock.id]);
          await client.query(`DELETE FROM medicine_stock WHERE id = $1`, [sStock.id]);
        } else {
          // Point batch directly to target medicine
          await client.query(
            `UPDATE medicine_stock SET medicine_id = $1, updated_at = now() WHERE id = $2`,
            [targetId, sStock.id]
          );
        }
      }

      // Re-link all related records across historical tables safely
      await client.query(`UPDATE prescription_items SET medicine_id = $1 WHERE medicine_id = $2`, [targetId, sourceId]);
      await client.query(`UPDATE stock_transactions SET medicine_id = $1 WHERE medicine_id = $2`, [targetId, sourceId]);
      await client.query(`UPDATE medicine_returns SET medicine_id = $1 WHERE medicine_id = $2`, [targetId, sourceId]);
      await client.query(`UPDATE stock_adjustments SET medicine_id = $1 WHERE medicine_id = $2`, [targetId, sourceId]);

      // Soft delete the duplicate source medicine
      await client.query(
        `UPDATE medicine_master SET status = 'deleted', updated_at = now() WHERE id = $1`,
        [sourceId]
      );

      // Touch target medicine timestamp to move to top of the list
      const targetUpdateRes = await client.query(
        `UPDATE medicine_master SET updated_at = now() WHERE id = $1 RETURNING *`,
        [targetId]
      );

      // Get target total quantity
      const targetQtyRes = await client.query(
        `SELECT SUM(quantity) as quantity FROM medicine_stock WHERE medicine_id = $1`,
        [targetId]
      );
      const finalTargetQty = targetQtyRes.rows[0]?.quantity !== null ? parseInt(targetQtyRes.rows[0]?.quantity, 10) : 0;

      const mergedResult = {
        ...targetUpdateRes.rows[0],
        quantity: finalTargetQty,
        merged: true,
        previous_serial: current.serial_number
      };

      await client.query('COMMIT');

      res.locals.auditEntry = { 
        module: 'Pharmacy Master', 
        action: 'Collision Merge Medicine Item', 
        recordId: targetId, 
        newValue: mergedResult 
      };

      const targetStrengthLabel = targetMed.strength ? ` (${targetMed.strength})` : '';
      return res.json(formatResponse(
        true, 
        mergedResult, 
        `Medicine merged into existing "${targetMed.medicine_name}"${targetStrengthLabel} with Serial Number ${targetMed.serial_number}. Records and quantities consolidated.`
      ));
    }

    // CASE B: NO COLLISION -> NORMAL UPDATE (Preserves serial_number, touches updated_at)
    const updateMasterRes = await client.query(`
      UPDATE medicine_master
      SET medicine_name = $1,
          strength = $2,
          generic_name = COALESCE($3, generic_name),
          medicine_type = COALESCE($4, medicine_type),
          unit = COALESCE($5, unit),
          category = COALESCE($6, category),
          manufacturer = COALESCE($7, manufacturer),
          reorder_level = COALESCE($8, reorder_level),
          status = COALESCE($9, status),
          updated_at = now()
      WHERE id = $10 
      RETURNING *
    `, [
      newName, 
      newStrength, 
      generic_name !== undefined ? (generic_name ? String(generic_name).trim() : null) : current.generic_name, 
      medicine_type || current.medicine_type, 
      unit || current.unit, 
      category || current.category, 
      manufacturer !== undefined ? (manufacturer ? String(manufacturer).trim() : null) : current.manufacturer, 
      reorder_level !== undefined ? parseInt(reorder_level, 10) : current.reorder_level, 
      status || current.status, 
      medId
    ]);

    const updatedMed = updateMasterRes.rows[0];

    // Handle quantity update if provided
    if (parsedQty !== undefined) {
      const curStockRes = await client.query(
        `SELECT COALESCE(SUM(quantity), 0) as total FROM medicine_stock WHERE medicine_id = $1`,
        [medId]
      );
      const curStock = parseInt(curStockRes.rows[0].total, 10);
      const diff = parsedQty - curStock;

      if (diff !== 0) {
        const batchNum = `INIT-${medId}`;
        if (diff > 0) {
          await client.query(`
            INSERT INTO medicine_stock (
              medicine_id, batch_number, expiry_date, quantity, branch_id, received_date
            ) VALUES ($1, $2, COALESCE($5::date, CURRENT_DATE + INTERVAL '2 years'), $3, $4, CURRENT_DATE)
            ON CONFLICT (medicine_id, batch_number)
            DO UPDATE SET quantity = medicine_stock.quantity + $3, updated_at = now()
          `, [medId, batchNum, diff, branchId, parsedExpiryDate]);

          await client.query(`
            INSERT INTO stock_transactions (
              medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
            ) VALUES ($1, 'in', $2, $3, 'Quantity updated via formulary edit', $4, $5)
          `, [medId, diff, batchNum, userId, branchId]);
        } else {
          let remaining = Math.abs(diff);
          const batches = await client.query(
            `SELECT id, quantity, batch_number FROM medicine_stock WHERE medicine_id = $1 AND quantity > 0 ORDER BY id DESC`,
            [medId]
          );
          for (const b of batches.rows) {
            if (remaining <= 0) break;
            const deduct = Math.min(b.quantity, remaining);
            await client.query(
              `UPDATE medicine_stock SET quantity = quantity - $1, updated_at = now() WHERE id = $2`,
              [deduct, b.id]
            );
            await client.query(`
              INSERT INTO stock_transactions (
                medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
              ) VALUES ($1, 'out', $2, $3, 'Quantity updated via formulary edit', $4, $5)
            `, [medId, deduct, b.batch_number || batchNum, userId, branchId]);
            remaining -= deduct;
          }
        }
      }
    }

    if (parsedExpiryDate) {
      await client.query(
        `UPDATE medicine_stock SET expiry_date = $1::date, updated_at = now() WHERE medicine_id = $2`,
        [parsedExpiryDate, medId]
      );
      updatedMed.expiry_date = parsedExpiryDate;
    }

    const finalQtyRes = await client.query(
      `SELECT SUM(quantity) as quantity FROM medicine_stock WHERE medicine_id = $1`,
      [medId]
    );
    updatedMed.quantity = finalQtyRes.rows[0]?.quantity !== null ? parseInt(finalQtyRes.rows[0]?.quantity, 10) : 0;

    await client.query('COMMIT');

    res.locals.auditEntry = { 
      module: 'Pharmacy Master', 
      action: 'Update Medicine Master Item', 
      recordId: medId, 
      newValue: updatedMed 
    };

    return res.json(formatResponse(true, updatedMed, 'Medicine updated successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('updateMedicine error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function deleteMedicine(req, res) {
  const client = await db.pool.connect();
  try {
    const medId = parseInt(req.params.id, 10);
    if (isNaN(medId) || medId <= 0) {
      return res.status(400).json(formatResponse(false, null, 'Invalid medicine ID'));
    }

    await client.query('BEGIN');

    const currentRes = await client.query(
      `SELECT * FROM medicine_master WHERE id = $1 AND status != 'deleted'`,
      [medId]
    );
    if (currentRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Medicine not found'));
    }
    const current = currentRes.rows[0];
    const userBranchId = req.user?.branch_id || 1;
    const isPharmacyRole = req.user?.role === 'pharmacy';

    // 1. Branch scoping check for Pharmacy role: block if medicine is referenced in any other branch
    if (isPharmacyRole) {
      const otherBranchRes = await client.query(
        `SELECT
           EXISTS(SELECT 1 FROM medicine_stock WHERE medicine_id = $1 AND branch_id IS NOT NULL AND branch_id != $2) AS has_other_stock,
           EXISTS(SELECT 1 FROM stock_transactions WHERE medicine_id = $1 AND branch_id IS NOT NULL AND branch_id != $2) AS has_other_txn,
           EXISTS(SELECT 1 FROM stock_adjustments WHERE medicine_id = $1 AND branch_id IS NOT NULL AND branch_id != $2) AS has_other_adj,
           EXISTS(SELECT 1 FROM medicine_returns WHERE medicine_id = $1 AND branch_id IS NOT NULL AND branch_id != $2) AS has_other_ret,
           EXISTS(
             SELECT 1 FROM prescription_items pi
             JOIN prescriptions p ON p.id = pi.prescription_id
             WHERE pi.medicine_id = $1 AND p.branch_id IS NOT NULL AND p.branch_id != $2
           ) AS has_other_rx`,
        [medId, userBranchId]
      );
      const ob = otherBranchRes.rows[0];
      if (ob.has_other_stock || ob.has_other_txn || ob.has_other_adj || ob.has_other_ret || ob.has_other_rx) {
        await client.query('ROLLBACK');
        return res.status(403).json(
          formatResponse(false, null, 'Cannot delete: this medicine has stock or transaction records in another branch')
        );
      }
    }

    // 2. Safety check: block deletion if medicine has live stock > 0 or linked history
    const refRes = await client.query(
      `SELECT
         COALESCE((SELECT SUM(quantity) FROM medicine_stock WHERE medicine_id = $1), 0)::integer AS total_qty,
         (SELECT COUNT(*)::integer FROM medicine_stock WHERE medicine_id = $1) AS stock_batch_count,
         (SELECT COUNT(*)::integer FROM prescription_items WHERE medicine_id = $1) AS rx_item_count,
         (SELECT COUNT(*)::integer FROM stock_transactions WHERE medicine_id = $1) AS txn_count,
         (SELECT COUNT(*)::integer FROM stock_adjustments WHERE medicine_id = $1) AS adj_count,
         (SELECT COUNT(*)::integer FROM medicine_returns WHERE medicine_id = $1) AS return_count`,
      [medId]
    );
    const refs = refRes.rows[0];
    if (
      refs.total_qty > 0 ||
      refs.stock_batch_count > 0 ||
      refs.rx_item_count > 0 ||
      refs.txn_count > 0 ||
      refs.adj_count > 0 ||
      refs.return_count > 0
    ) {
      await client.query('ROLLBACK');
      return res.status(409).json(
        formatResponse(false, null, 'Cannot delete: this medicine has stock/transaction history')
      );
    }

    // 3. Soft delete (preserves serial_number & audit integrity while hiding from active lists/dropdowns)
    const delRes = await client.query(
      `UPDATE medicine_master
       SET status = 'deleted', updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [medId]
    );

    await client.query('COMMIT');

    const serialDisplay = current.serial_number || `MED-${String(medId).padStart(5, '0')}`;
    res.locals.auditEntry = {
      module: 'Pharmacy Master',
      action: 'Delete Medicine Master Item',
      recordId: medId,
      oldValue: current,
      newValue: delRes.rows[0],
      remarks: `Soft deleted medicine "${current.medicine_name}" (${serialDisplay})`
    };

    return res.json(formatResponse(true, delRes.rows[0], `Medicine "${current.medicine_name}" (${serialDisplay}) deleted successfully`));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('deleteMedicine error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getMedicineStockDetail(req, res) {
  try {
    const medId = parseInt(req.params.id, 10);
    const branchId = getEffectiveBranchId(req, 1);

    const medRes = await db.query(`SELECT * FROM medicine_master WHERE id = $1`, [medId]);
    if (medRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Medicine not found'));
    }

    const stockRes = await db.query(`
      SELECT *,
             CASE
               WHEN quantity <= 0 THEN 'depleted'
               WHEN expiry_date < CURRENT_DATE THEN 'expired'
               WHEN expiry_date <= (CURRENT_DATE + INTERVAL '30 days') THEN 'near_expiry'
               ELSE 'valid'
             END as batch_status
      FROM medicine_stock
      WHERE medicine_id = $1 AND branch_id = $2
      ORDER BY expiry_date ASC
    `, [medId, branchId]);

    const batches = stockRes.rows;
    const clinicTotal = batches
      .filter(b => b.quantity > 0 && !isBatchExpired(b.expiry_date))
      .reduce((sum, b) => sum + parseInt(b.quantity || 0, 10), 0);
    const expiredQuantity = batches
      .filter(b => b.quantity > 0 && isBatchExpired(b.expiry_date))
      .reduce((sum, b) => sum + parseInt(b.quantity || 0, 10), 0);
    const nearExpiryQuantity = batches
      .filter(b => b.batch_status === 'near_expiry')
      .reduce((sum, b) => sum + parseInt(b.quantity || 0, 10), 0);

    return res.json(formatResponse(true, {
      medicine: medRes.rows[0],
      batches,
      summary: {
        clinic_total: clinicTotal,
        expired_quantity: expiredQuantity,
        near_expiry_quantity: nearExpiryQuantity,
        valid_batches_count: batches.filter(b => b.quantity > 0 && !isBatchExpired(b.expiry_date)).length,
        expired_batches_count: batches.filter(b => b.quantity > 0 && isBatchExpired(b.expiry_date)).length,
        total_batches_count: batches.length
      }
    }, 'Medicine stock detail retrieved successfully'));
  } catch (err) {
    console.error('getMedicineStockDetail error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// -------------------------------------------------------------
// 7b. Pharmacy Master - Medicine Formulary Excel/CSV Import
// -------------------------------------------------------------

async function previewMedicineImport(req, res) {
  try {
    let parseResult;
    let fileName = 'medicine_import.xlsx';

    let file = req.file;
    if (!file && req.files && req.files.length > 0) {
      file = req.files.find((f) => f.fieldname === 'file') || req.files[0];
    }

    if (file && (file.buffer || file.path)) {
      fileName = file.originalname || 'medicine_import.xlsx';
      const buffer = file.buffer || (file.path ? require('fs').readFileSync(file.path) : null);
      if (!buffer) {
        return res.status(400).json(formatResponse(false, null, 'Uploaded file buffer could not be read'));
      }
      try {
        parseResult = parseMedicineWorkbook(buffer);
      } catch (err) {
        return res.status(err.status || 400).json(formatResponse(false, null, err.message));
      }
    } else {
      return res.status(400).json(formatResponse(false, null, 'Please upload an Excel (.xlsx, .xls) or CSV (.csv) file'));
    }

    const { headerResolution, dataRows } = parseResult;
    const totalRows = dataRows.length;
    let invalidRows = 0;
    let skippedRows = 0;
    let mergedCount = 0;
    let newCount = 0;

    const rowIssues = [];
    const failedRows = [];
    const skippedItems = [];
    const validItemsMap = new Map();
    const seenExplicitSerials = new Map();

    // Load existing medicines from DB:
    // - active/inactive medicines for name+potency merge
    // - ALL serial_numbers (including deleted) to prevent duplicate/reused serials
    const dbMedsRes = await db.query(
      `SELECT id,
              LOWER(REGEXP_REPLACE(TRIM(medicine_name), '\\s+', ' ', 'g')) as name,
              COALESCE(LOWER(TRIM(strength)), '') as strength,
              serial_number,
              medicine_name as raw_name,
              status
       FROM medicine_master`
    );
    const existingDbMap = new Map();
    const existingSerialMap = new Map();
    for (const m of dbMedsRes.rows) {
      if (m.serial_number) {
        existingSerialMap.set(m.serial_number.toUpperCase(), m);
      }
      if (m.status !== 'deleted') {
        existingDbMap.set(`${m.name}|${m.strength}`, m);
      }
    }

    for (const item of dataRows) {
      const { rowNum, rawSerial, medicineName, potency, quantityStr, expiryDate } = item;
      const normalizedPotency = (potency || '').trim();
      const serialCheck = resolveOptionalSerial(rawSerial);
      const explicitSerial = serialCheck.serial;

      // 1. Missing Medicine Name (ONLY mandatory field)
      if (!medicineName) {
        invalidRows++;
        const issue = {
          row: rowNum,
          source_serial: explicitSerial,
          medicine_name: medicineName,
          potency: normalizedPotency || null,
          quantity: quantityStr,
          status: 'invalid',
          reason: 'Medicine Name is missing'
        };
        rowIssues.push(issue);
        failedRows.push(issue);
        continue;
      }

      // 2. Validate Quantity (strips commas/spaces; blank = 0)
      const qtyCheck = parseOptionalQuantity(quantityStr);
      if (!qtyCheck.valid) {
        invalidRows++;
        const issue = {
          row: rowNum,
          source_serial: explicitSerial,
          medicine_name: medicineName,
          potency: normalizedPotency || null,
          quantity: quantityStr,
          status: 'invalid',
          reason: qtyCheck.reason
        };
        rowIssues.push(issue);
        failedRows.push(issue);
        continue;
      }
      const parsedQty = qtyCheck.quantity;

      // 3. Explicit MED-xxxxx Serial uniqueness safety check
      if (explicitSerial) {
        const dbSerialOwner = existingSerialMap.get(explicitSerial);
        if (dbSerialOwner) {
          skippedRows++;
          const skipIssue = {
            row: rowNum,
            source_serial: explicitSerial,
            medicine_name: medicineName,
            potency: normalizedPotency || null,
            quantity: parsedQty,
            status: 'skipped',
            reason: `Serial Number ${explicitSerial} already exists in formulary (${dbSerialOwner.raw_name}). Skipped to avoid overwrite/duplicate.`
          };
          rowIssues.push(skipIssue);
          skippedItems.push(skipIssue);
          continue;
        }
        if (seenExplicitSerials.has(explicitSerial)) {
          skippedRows++;
          const firstRow = seenExplicitSerials.get(explicitSerial);
          const skipIssue = {
            row: rowNum,
            source_serial: explicitSerial,
            medicine_name: medicineName,
            potency: normalizedPotency || null,
            quantity: parsedQty,
            status: 'skipped',
            reason: `Duplicate Serial Number ${explicitSerial} in file (first seen at row ${firstRow}). Skipped.`
          };
          rowIssues.push(skipIssue);
          skippedItems.push(skipIssue);
          continue;
        }
        seenExplicitSerials.set(explicitSerial, rowNum);
      }

      const normalizedNameKey = medicineName.toLowerCase().trim().replace(/\s+/g, ' ');
      const medKey = `${normalizedNameKey}|${normalizedPotency.toLowerCase()}`;

      // 4. Intra-file duplicate (name + potency): aggregate into first occurrence
      if (validItemsMap.has(medKey)) {
        const existingItem = validItemsMap.get(medKey);
        if (parsedQty > 0) {
          existingItem.quantity = (existingItem.quantity || 0) + parsedQty;
        }
        mergedCount++;
        skippedRows++;
        const dupIssue = {
          row: rowNum,
          source_serial: explicitSerial,
          medicine_name: medicineName,
          potency: normalizedPotency || null,
          quantity: parsedQty,
          status: 'duplicate',
          reason: `Duplicate in file — aggregated with row ${existingItem.row} (combined quantity: ${existingItem.quantity || 0})`
        };
        rowIssues.push(dupIssue);
        skippedItems.push(dupIssue);
        continue;
      }

      // 5. Existing DB check (name + potency): mark for merge or create
      const dbMatch = existingDbMap.get(medKey);
      if (dbMatch) {
        mergedCount++;
        validItemsMap.set(medKey, {
          row: rowNum,
          source_serial: explicitSerial,
          medicine_name: medicineName.trim(),
          strength: normalizedPotency || null,
          quantity: parsedQty,
          expiry_date: expiryDate || null,
          action: 'merge',
          existing_id: dbMatch.id,
          existing_serial: dbMatch.serial_number
        });
        rowIssues.push({
          row: rowNum,
          source_serial: explicitSerial,
          medicine_name: medicineName,
          potency: normalizedPotency || null,
          quantity: parsedQty,
          status: 'will_merge',
          reason: `Matches existing formulary item (${dbMatch.serial_number}). Stock will be merged.`
        });
      } else {
        newCount++;
        validItemsMap.set(medKey, {
          row: rowNum,
          source_serial: explicitSerial,
          medicine_name: medicineName.trim(),
          strength: normalizedPotency || null,
          quantity: parsedQty,
          expiry_date: expiryDate || null,
          action: 'create'
        });
      }
    }

    const validItems = Array.from(validItemsMap.values());

    return res.json(formatResponse(true, {
      file_name: fileName,
      total_rows: totalRows,
      valid_rows: validItems.length,
      new_items_count: newCount,
      merged_count: mergedCount,
      duplicate_rows: mergedCount,
      skipped_rows: skippedRows,
      invalid_rows: invalidRows,
      warnings: headerResolution.warnings || [],
      detected_columns: {
        serial: headerResolution.detectedColumns.serial || null,
        medicine_name: headerResolution.detectedColumns.medicine_name,
        potency: headerResolution.detectedColumns.potency || null,
        quantity: headerResolution.detectedColumns.quantity || null
      },
      row_issues: rowIssues,
      skipped_items: skippedItems,
      failed_rows: failedRows,
      valid_items: validItems
    }, 'Formulary Excel/CSV import validated successfully'));
  } catch (err) {
    console.error('previewMedicineImport error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function confirmMedicineImport(req, res) {
  const client = await db.pool.connect();
  try {
    await ensureMedicineStockNullableExpiry(client);
    let itemsToImport = [];
    let fileName = req.body.file_name || 'excel_import.xlsx';
    let rowIssues = [];
    let initialInvalidCount = 0;
    let initialSkippedCount = 0;
    let warnings = Array.isArray(req.body.warnings) ? req.body.warnings : [];

    let file = req.file;
    if (!file && req.files && req.files.length > 0) {
      file = req.files.find((f) => f.fieldname === 'file') || req.files[0];
    }

    if (file && (file.buffer || file.path)) {
      fileName = file.originalname || 'excel_import.xlsx';
      const buffer = file.buffer || (file.path ? require('fs').readFileSync(file.path) : null);
      if (!buffer) {
        return res.status(400).json(formatResponse(false, null, 'Uploaded file buffer could not be read'));
      }
      let parseResult;
      try {
        parseResult = parseMedicineWorkbook(buffer);
      } catch (err) {
        return res.status(err.status || 400).json(formatResponse(false, null, err.message));
      }
      const { headerResolution, dataRows } = parseResult;
      warnings = headerResolution.warnings || [];

      const inMemMap = new Map();

      for (const itm of dataRows) {
        const { rowNum, rawSerial, medicineName, potency, quantityStr } = itm;
        const normalizedPotency = (potency || '').trim();
        const serialCheck = resolveOptionalSerial(rawSerial);
        const explicitSerial = serialCheck.serial;

        if (!medicineName) {
          initialInvalidCount++;
          rowIssues.push({ row: rowNum, medicine_name: '', potency: normalizedPotency || null, status: 'invalid', reason: 'Medicine Name is missing' });
          continue;
        }
        const qtyCheck = parseOptionalQuantity(quantityStr);
        if (!qtyCheck.valid) {
          initialInvalidCount++;
          rowIssues.push({ row: rowNum, medicine_name: medicineName, potency: normalizedPotency || null, status: 'invalid', reason: qtyCheck.reason });
          continue;
        }
        const pQty = qtyCheck.quantity;
        const k = `${medicineName.toLowerCase().trim().replace(/\s+/g, ' ')}|${normalizedPotency.toLowerCase()}`;
        if (inMemMap.has(k)) {
          const prev = inMemMap.get(k);
          if (pQty > 0) {
            prev.quantity = (prev.quantity || 0) + pQty;
          }
          initialSkippedCount++;
          rowIssues.push({ row: rowNum, medicine_name: medicineName, potency: normalizedPotency || null, status: 'skipped', reason: `Duplicate in file — aggregated with row ${prev.row}` });
          continue;
        }
        inMemMap.set(k, {
          row: rowNum,
          source_serial: explicitSerial,
          medicine_name: medicineName.trim(),
          strength: normalizedPotency || null,
          quantity: pQty
        });
      }
      itemsToImport = Array.from(inMemMap.values());
    } else if (Array.isArray(req.body.items)) {
      itemsToImport = req.body.items;
      rowIssues = Array.isArray(req.body.row_issues) ? req.body.row_issues : [];
      initialInvalidCount = parseInt(req.body.invalid_rows || 0, 10);
      initialSkippedCount = parseInt(req.body.skipped_rows || 0, 10);
    } else {
      return res.status(400).json(formatResponse(false, null, 'No items or file payload provided for import'));
    }

    if (itemsToImport.length === 0 && initialInvalidCount === 0 && initialSkippedCount === 0) {
      return res.status(400).json(formatResponse(false, null, 'No valid items to import'));
    }

    await client.query('BEGIN');

    // Fetch existing medicines in DB inside transaction (ALL serials + active/inactive name+strength)
    const currentDbRes = await client.query(
      `SELECT id,
              LOWER(REGEXP_REPLACE(TRIM(medicine_name), '\\s+', ' ', 'g')) as name,
              COALESCE(LOWER(TRIM(strength)), '') as strength,
              serial_number,
              medicine_name as raw_name,
              status
       FROM medicine_master`
    );
    const activeDbMap = new Map();
    const usedSerialSet = new Set();
    for (const m of currentDbRes.rows) {
      if (m.serial_number) {
        usedSerialSet.add(m.serial_number.toUpperCase());
      }
      if (m.status !== 'deleted') {
        activeDbMap.set(`${m.name}|${m.strength}`, m);
      }
    }

    const branchId = req.user?.branch_id || 1;
    let successfullyImported = 0;
    let successfullyMerged = 0;
    let skippedCount = initialSkippedCount;
    let invalidCount = initialInvalidCount;
    const importedMedicines = [];
    const details = [];
    const skippedItems = rowIssues.filter((r) => r.status === 'skipped' || r.status === 'duplicate');
    const failedRows = rowIssues.filter((r) => r.status === 'invalid');

    for (const item of itemsToImport) {
      const medName = String(item.medicine_name || '').trim();
      const rawPotency = item.strength !== undefined && item.strength !== null
        ? item.strength
        : (item.potency !== undefined && item.potency !== null ? item.potency : '');
      const potency = String(rawPotency).trim();
      const potencyOrNull = potency !== '' ? potency : null;
      const qtyCheck = parseOptionalQuantity(item.quantity);
      const explicitSerial = resolveOptionalSerial(item.source_serial).serial;

      if (!medName) {
        invalidCount++;
        const failDetail = {
          row: item.row,
          medicine_name: medName,
          potency: potencyOrNull,
          status: 'invalid',
          reason: 'Medicine Name is missing'
        };
        details.push(failDetail);
        failedRows.push(failDetail);
        continue;
      }

      if (!qtyCheck.valid) {
        invalidCount++;
        const failDetail = {
          row: item.row,
          medicine_name: medName,
          potency: potencyOrNull,
          status: 'invalid',
          reason: qtyCheck.reason
        };
        details.push(failDetail);
        failedRows.push(failDetail);
        continue;
      }
      const qty = qtyCheck.quantity;

      // Skip if explicit MED-xxxxx serial already exists (never overwrite/duplicate)
      if (explicitSerial && usedSerialSet.has(explicitSerial)) {
        skippedCount++;
        const skipDetail = {
          row: item.row,
          source_serial: explicitSerial,
          medicine_name: medName,
          potency: potencyOrNull,
          serial_number: explicitSerial,
          status: 'skipped',
          reason: `Serial Number ${explicitSerial} already exists in formulary — skipped to avoid overwrite/duplicate.`
        };
        details.push(skipDetail);
        skippedItems.push(skipDetail);
        continue;
      }

      const key = `${medName.toLowerCase().replace(/\s+/g, ' ')}|${potency.toLowerCase()}`;
      const existingMatch = activeDbMap.get(key);

      const itemExpiryDate = item.expiry_date ? String(item.expiry_date).trim() : null;

      // CASE 1: MATCHES EXISTING DB MEDICINE -> MERGE STOCK & TOUCH TIMESTAMP
      if (existingMatch) {
        if (qty > 0) {
          const batchNum = `INIT-${existingMatch.id}`;
          await client.query(`
            INSERT INTO medicine_stock (
              medicine_id, batch_number, expiry_date, quantity, branch_id, received_date
            ) VALUES ($1, $2, $3::date, $4, $5, CURRENT_DATE)
            ON CONFLICT (medicine_id, batch_number)
            DO UPDATE SET quantity = medicine_stock.quantity + $4, expiry_date = COALESCE(EXCLUDED.expiry_date, medicine_stock.expiry_date), updated_at = now()
          `, [existingMatch.id, batchNum, itemExpiryDate, qty, branchId]);

          await client.query(`
            INSERT INTO stock_transactions (
              medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
            ) VALUES ($1, 'in', $2, $3, 'Quantity added via formulary Excel import merge', $4, $5)
          `, [existingMatch.id, qty, batchNum, req.user?.user_id, branchId]);
        }

        await client.query(`
          UPDATE medicine_master
          SET updated_at = now()
          WHERE id = $1
        `, [existingMatch.id]);

        successfullyMerged++;
        details.push({
          row: item.row,
          source_serial: explicitSerial,
          medicine_name: medName,
          potency: potencyOrNull,
          serial_number: existingMatch.serial_number,
          quantity: qty,
          status: 'merged',
          reason: `Merged into existing formulary item (${existingMatch.serial_number})`
        });
        continue;
      }

      // CASE 2: NEW MEDICINE -> USE VALID UNIQUE EXPLICIT SERIAL OR AUTO-GENERATE
      const serialNumber = explicitSerial || await generateMedicineSerial(client);
      usedSerialSet.add(serialNumber.toUpperCase());

      const insRes = await client.query(`
        INSERT INTO medicine_master (
          serial_number, medicine_name, generic_name, medicine_type, strength, unit, category, manufacturer, reorder_level, status, updated_at
        ) VALUES ($1, $2, null, 'dilution', $3, 'pcs', 'General', null, 10, 'active', now())
        RETURNING *
      `, [serialNumber, medName, potencyOrNull]);

      const createdMed = insRes.rows[0];
      activeDbMap.set(key, createdMed);

      if (qty > 0) {
        const batchNum = `INIT-${createdMed.id}`;
        await client.query(`
          INSERT INTO medicine_stock (
            medicine_id, batch_number, expiry_date, quantity, branch_id, received_date
          ) VALUES ($1, $2, $3::date, $4, $5, CURRENT_DATE)
          ON CONFLICT (medicine_id, batch_number)
          DO UPDATE SET quantity = medicine_stock.quantity + $4, expiry_date = COALESCE(EXCLUDED.expiry_date, medicine_stock.expiry_date), updated_at = now()
        `, [createdMed.id, batchNum, itemExpiryDate, qty, branchId]);

        await client.query(`
          INSERT INTO stock_transactions (
            medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
          ) VALUES ($1, 'in', $2, $3, 'Initial stock on formulary import', $4, $5)
        `, [createdMed.id, qty, batchNum, req.user?.user_id, branchId]);

        createdMed.quantity = qty;
      } else {
        createdMed.quantity = 0;
      }

      successfullyImported++;
      importedMedicines.push(createdMed);
      details.push({
        row: item.row,
        source_serial: explicitSerial,
        medicine_name: medName,
        potency: potencyOrNull,
        serial_number: serialNumber,
        quantity: qty,
        status: 'imported'
      });
    }

    await client.query('COMMIT');

    res.locals.auditEntry = {
      module: 'Pharmacy Master',
      action: 'Import Medicine Formularies',
      recordId: null,
      newValue: {
        file_name: fileName,
        imported: successfullyImported,
        merged: successfullyMerged,
        skipped: skippedCount,
        invalid: invalidCount
      }
    };

    const totalProcessed = successfullyImported + successfullyMerged + skippedCount + invalidCount;
    return res.status(201).json(formatResponse(true, {
      total_processed: totalProcessed,
      total_rows: totalProcessed,
      successfully_imported: successfullyImported,
      successfully_merged: successfullyMerged,
      skipped_rows: skippedCount,
      skipped_duplicates: skippedCount,
      invalid_rows: invalidCount,
      warnings,
      skipped_items: skippedItems,
      failed_rows: failedRows,
      imported_medicines: importedMedicines,
      details
    }, 'Medicine formulary import completed successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('confirmMedicineImport error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

// -------------------------------------------------------------
// 8. Manual Stock Entry & Excel Stock Import
// -------------------------------------------------------------
async function getStock(req, res) {
  try {
    const { low_stock, expiring, search } = req.query;
    const branchId = req.user.branch_id || 1;

    let query = `
      SELECT ms.*, mm.medicine_name, mm.generic_name, mm.strength, mm.unit, mm.reorder_level, mm.category, mm.manufacturer
      FROM medicine_stock ms
      JOIN medicine_master mm ON ms.medicine_id = mm.id
      WHERE ms.branch_id = $1 AND mm.status != 'deleted'
    `;
    const params = [branchId];

    if (low_stock === 'true') {
      query += ` AND ms.quantity <= mm.reorder_level`;
    }

    if (expiring === 'true') {
      query += ` AND ms.expiry_date <= (CURRENT_DATE + INTERVAL '30 days') AND ms.quantity > 0`;
    }

    if (search && search.trim() !== '') {
      params.push(`%${search.trim()}%`);
      query += ` AND (mm.medicine_name ILIKE $${params.length} OR mm.generic_name ILIKE $${params.length} OR ms.batch_number ILIKE $${params.length} OR mm.manufacturer ILIKE $${params.length})`;
    }

    query += ` ORDER BY ms.expiry_date ASC`;
    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'Medicine stock levels retrieved successfully'));
  } catch (err) {
    console.error('getStock error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function addStock(req, res) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const { medicine_id, batch_number, manufacture_date, expiry_date, quantity, purchase_rate, mrp, supplier, invoice_number, remarks } = req.body;

    if (!medicine_id || !batch_number || !expiry_date || quantity === undefined) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'medicine_id, batch_number, expiry_date, and quantity are required'));
    }

    const mDate = manufacture_date ? new Date(manufacture_date) : null;
    const eDate = new Date(expiry_date);

    if (mDate && eDate <= mDate) {
      await client.query('ROLLBACK');
      return res.status(422).json(formatResponse(false, null, 'Validation failed: Expiry date must be after manufacture date'));
    }

    const branchId = req.user.branch_id || 1;
    const qty = parseInt(quantity);

    // Check existing stock by (medicine_id, batch_number)
    const existingRes = await client.query(`
      SELECT * FROM medicine_stock WHERE medicine_id = $1 AND batch_number = $2 AND branch_id = $3
    `, [medicine_id, batch_number, branchId]);

    let stockItem;
    if (existingRes.rows.length > 0) {
      const updateRes = await client.query(`
        UPDATE medicine_stock
        SET quantity = quantity + $1, updated_at = now()
        WHERE id = $2 RETURNING *
      `, [qty, existingRes.rows[0].id]);
      stockItem = updateRes.rows[0];
    } else {
      const insRes = await client.query(`
        INSERT INTO medicine_stock (
          medicine_id, batch_number, manufacture_date, expiry_date, quantity,
          purchase_rate, mrp, supplier, invoice_number, branch_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING *
      `, [
        medicine_id, batch_number, manufacture_date || null, expiry_date, qty,
        purchase_rate || null, mrp || null, supplier || null, invoice_number || null, branchId
      ]);
      stockItem = insRes.rows[0];
    }

    // Record stock transaction
    await client.query(`
      INSERT INTO stock_transactions (
        medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
      ) VALUES ($1, 'in', $2, $3, $4, $5, $6)
    `, [medicine_id, qty, batch_number, remarks || 'Manual Add Stock', req.user.user_id, branchId]);

    await client.query('COMMIT');

    res.locals.auditEntry = { module: 'Pharmacy Stock', action: 'Add Stock', recordId: stockItem.id, newValue: stockItem };
    return res.status(201).json(formatResponse(true, stockItem, 'Medicine stock added and transaction logged successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('addStock error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function previewStockImport(req, res) {
  try {
    let rows = [];
    let fileName = 'excel_import.xlsx';

    if (req.file) {
      fileName = req.file.originalname;
      const workbook = xlsx.read(req.file.buffer, { type: 'buffer' });
      const sheetName = workbook.SheetNames[0];
      rows = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName]);
    } else if (req.body.rows && Array.isArray(req.body.rows)) {
      rows = req.body.rows;
      fileName = req.body.file_name || 'json_import.json';
    } else {
      return res.status(400).json(formatResponse(false, null, 'No file or rows payload provided for stock import'));
    }

    let totalRows = rows.length;
    let validRows = 0;
    let invalidRows = 0;
    let newMedicines = 0;
    let existingStock = 0;
    const failedReport = [];
    const batchTracker = new Set();

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const rowNum = i + 1;
      const medName = r['Medicine Name'] || r['medicine_name'] || r['Drug Name'];
      const rawPotency = r['Potency'] || r['strength'] || r['Potency / Strength'] || '';
      const potency = String(rawPotency).trim() || null;
      const batchNo = r['Batch Number'] || r['batch_number'] || r['Batch'];
      const mDateStr = r['Manufacture Date'] || r['manufacture_date'];
      const eDateStr = r['Expiry Date'] || r['expiry_date'];
      const qty = parseInt(r['Quantity'] || r['quantity'] || 0);

      // Row Validation Rules
      if (!medName || String(medName).trim() === '') {
        failedReport.push({ row: rowNum, reason: 'Missing medicine/drug name' });
        invalidRows++;
        continue;
      }
      if (!batchNo || String(batchNo).trim() === '') {
        failedReport.push({ row: rowNum, reason: 'Missing batch number' });
        invalidRows++;
        continue;
      }
      if (!qty || isNaN(qty) || qty <= 0) {
        failedReport.push({ row: rowNum, reason: 'Invalid or non-positive quantity' });
        invalidRows++;
        continue;
      }
      if (!eDateStr) {
        failedReport.push({ row: rowNum, reason: 'Missing expiry date' });
        invalidRows++;
        continue;
      }

      const eDate = new Date(eDateStr);
      const mDate = mDateStr ? new Date(mDateStr) : null;
      if (isNaN(eDate.getTime())) {
        failedReport.push({ row: rowNum, reason: 'Invalid expiry date format' });
        invalidRows++;
        continue;
      }
      if (mDate && !isNaN(mDate.getTime()) && eDate <= mDate) {
        failedReport.push({ row: rowNum, reason: 'Expiry date must be after manufacture date' });
        invalidRows++;
        continue;
      }

      const batchKey = `${medName}_${potency}_${batchNo}`.toLowerCase();
      if (batchTracker.has(batchKey)) {
        failedReport.push({ row: rowNum, reason: `Duplicate batch ${batchNo} for ${medName} within same file` });
        invalidRows++;
        continue;
      }
      batchTracker.add(batchKey);

      // Check existing drug master
      const drugRes = await db.query(`
        SELECT id FROM medicine_master WHERE LOWER(medicine_name) = LOWER($1)
      `, [medName]);

      if (drugRes.rows.length === 0) {
        newMedicines++;
      } else {
        const stockRes = await db.query(`
          SELECT id FROM medicine_stock WHERE medicine_id = $1 AND batch_number = $2
        `, [drugRes.rows[0].id, batchNo]);
        if (stockRes.rows.length > 0) {
          existingStock++;
        }
      }

      validRows++;
    }

    return res.json(formatResponse(true, {
      file_name: fileName,
      total_rows: totalRows,
      valid_rows: validRows,
      invalid_rows: invalidRows,
      new_medicines_count: newMedicines,
      existing_stock_updates_count: existingStock,
      failed_rows_report: failedReport
    }, 'Stock import preview generated successfully'));
  } catch (err) {
    console.error('previewStockImport error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function confirmStockImport(req, res) {
  const client = await db.pool.connect();
  try {
    const { file_name, rows } = req.body;
    if (!rows || !Array.isArray(rows)) {
      return res.status(400).json(formatResponse(false, null, 'rows payload array is required for import confirmation'));
    }

    await client.query('BEGIN');
    const branchId = req.user.branch_id || 1;

    let totalRows = rows.length;
    let validRows = 0;
    let invalidRows = 0;
    let newMedicines = 0;
    let existingStock = 0;
    const failedReport = [];

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const rowNum = i + 1;
      const medName = r['Medicine Name'] || r['medicine_name'] || r['Drug Name'];
      const rawPotency = r['Potency'] || r['strength'] || r['Potency / Strength'] || '';
      const potency = String(rawPotency).trim() || null;
      const batchNo = r['Batch Number'] || r['batch_number'] || r['Batch'];
      const mDateStr = r['Manufacture Date'] || r['manufacture_date'];
      const eDateStr = r['Expiry Date'] || r['expiry_date'];
      const qty = parseInt(r['Quantity'] || r['quantity'] || 0);

      if (!medName || !batchNo || !qty || qty <= 0 || !eDateStr) {
        failedReport.push({ row: rowNum, reason: 'Invalid or missing fields' });
        invalidRows++;
        continue;
      }

      // Check/Create Medicine Master
      let medRes = await client.query(`
        SELECT id FROM medicine_master WHERE LOWER(medicine_name) = LOWER($1)
      `, [medName]);

      let medId;
      if (medRes.rows.length === 0) {
        const newMedRes = await client.query(`
          INSERT INTO medicine_master (medicine_name, strength, unit, category, status)
          VALUES ($1, $2, $3, $4, 'active') RETURNING id
        `, [medName, potency, r['Unit'] || 'pcs', r['Category'] || 'General']);
        medId = newMedRes.rows[0].id;
        newMedicines++;
      } else {
        medId = medRes.rows[0].id;
      }

      // Check/Create Stock Batch
      const stockRes = await client.query(`
        SELECT id FROM medicine_stock WHERE medicine_id = $1 AND batch_number = $2 AND branch_id = $3
      `, [medId, batchNo, branchId]);

      const purchaseRate = parseFloat(r['Purchase Price'] || r['Purchase Rate'] || r['purchase_rate'] || r['purchase_price'] || 0) || null;
      const mrp = parseFloat(r['MRP'] || r['mrp'] || 0) || null;
      const supplier = r['Supplier'] || r['supplier'] || null;
      const invoiceNumber = r['Invoice Number'] || r['invoice_number'] || null;

      if (stockRes.rows.length > 0) {
        await client.query(`
          UPDATE medicine_stock
          SET quantity = quantity + $1,
              purchase_rate = COALESCE($2, purchase_rate),
              mrp = COALESCE($3, mrp),
              supplier = COALESCE($4, supplier),
              invoice_number = COALESCE($5, invoice_number),
              updated_at = now()
          WHERE id = $6
        `, [qty, purchaseRate, mrp, supplier, invoiceNumber, stockRes.rows[0].id]);
        existingStock++;
      } else {
        await client.query(`
          INSERT INTO medicine_stock (
            medicine_id, batch_number, manufacture_date, expiry_date, quantity,
            purchase_rate, mrp, supplier, invoice_number, branch_id
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        `, [medId, batchNo, mDateStr || null, eDateStr, qty, purchaseRate, mrp, supplier, invoiceNumber, branchId]);
      }

      // Record transaction
      await client.query(`
        INSERT INTO stock_transactions (
          medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
        ) VALUES ($1, 'in', $2, $3, $4, $5, $6)
      `, [medId, qty, batchNo, `Excel Import: ${file_name || 'Stock'}`, req.user.user_id, branchId]);

      validRows++;
    }

    // Insert stock_import_batches record
    const batchRes = await client.query(`
      INSERT INTO stock_import_batches (
        imported_by, file_name, total_rows, valid_rows, invalid_rows,
        new_medicines_created, existing_stock_updated, failed_rows_report, branch_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *
    `, [
      req.user.user_id, file_name || 'excel_import.xlsx', totalRows, validRows, invalidRows,
      newMedicines, existingStock, JSON.stringify(failedReport), branchId
    ]);

    await client.query('COMMIT');

    res.locals.auditEntry = { module: 'Pharmacy Import', action: 'Confirm Stock Import', recordId: batchRes.rows[0].batch_id, newValue: batchRes.rows[0] };
    return res.status(201).json(formatResponse(true, batchRes.rows[0], 'Excel stock import completed successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('confirmStockImport error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getImportHistory(req, res) {
  try {
    const result = await db.query(`
      SELECT ib.*, u.full_name as imported_by_name
      FROM stock_import_batches ib
      JOIN users u ON ib.imported_by = u.user_id
      ORDER BY ib.batch_id DESC
    `);
    return res.json(formatResponse(true, result.rows, 'Stock import history retrieved successfully'));
  } catch (err) {
    console.error('getImportHistory error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getImportBatchDetail(req, res) {
  try {
    const batchId = parseInt(req.params.batch_id);
    const result = await db.query(`SELECT * FROM stock_import_batches WHERE batch_id = $1`, [batchId]);
    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Import batch record not found'));
    }
    return res.json(formatResponse(true, result.rows[0], 'Import batch detail retrieved successfully'));
  } catch (err) {
    console.error('getImportBatchDetail error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// -------------------------------------------------------------
// 9. Stock Alerts
// -------------------------------------------------------------
async function getLowStock(req, res) {
  try {
    const branchId = req.user.branch_id || 1;
    const result = await db.query(`
      SELECT mm.id as medicine_id, mm.medicine_name, mm.generic_name, mm.strength as potency,
             mm.reorder_level, COALESCE(SUM(ms.quantity), 0) as available_quantity
      FROM medicine_master mm
      LEFT JOIN medicine_stock ms ON mm.id = ms.medicine_id AND ms.branch_id = $1 AND ms.expiry_date >= CURRENT_DATE
      WHERE mm.status = 'active'
      GROUP BY mm.id
      HAVING COALESCE(SUM(ms.quantity), 0) <= mm.reorder_level
      ORDER BY available_quantity ASC
    `, [branchId]);
    return res.json(formatResponse(true, result.rows, 'Low stock medicines retrieved successfully'));
  } catch (err) {
    console.error('getLowStock error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getExpiringStock(req, res) {
  try {
    const branchId = req.user.branch_id || 1;
    const daysParam = req.query.days ? parseInt(req.query.days) : 30;

    const result = await db.query(`
      SELECT ms.*, mm.medicine_name, mm.generic_name, mm.strength as potency, mm.reorder_level
      FROM medicine_stock ms
      JOIN medicine_master mm ON ms.medicine_id = mm.id
      WHERE ms.branch_id = $1 AND ms.quantity > 0
        AND ms.expiry_date >= CURRENT_DATE
        AND ms.expiry_date <= (CURRENT_DATE + ($2 || ' days')::INTERVAL)
      ORDER BY ms.expiry_date ASC
    `, [branchId, daysParam]);
    return res.json(formatResponse(true, result.rows, 'Expiring stock batches retrieved successfully'));
  } catch (err) {
    console.error('getExpiringStock error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getExpiredStock(req, res) {
  try {
    const branchId = req.user.branch_id || 1;
    const result = await db.query(`
      SELECT ms.*, mm.medicine_name, mm.generic_name, mm.strength as potency, mm.reorder_level
      FROM medicine_stock ms
      JOIN medicine_master mm ON ms.medicine_id = mm.id
      WHERE ms.branch_id = $1 AND ms.quantity > 0 AND ms.expiry_date < CURRENT_DATE
      ORDER BY ms.expiry_date ASC
    `, [branchId]);
    return res.json(formatResponse(true, result.rows, 'Expired stock batches retrieved successfully'));
  } catch (err) {
    console.error('getExpiredStock error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getOutOfStock(req, res) {
  try {
    const branchId = req.user.branch_id || 1;
    const result = await db.query(`
      SELECT mm.id as medicine_id, mm.medicine_name, mm.generic_name, mm.strength as potency, mm.reorder_level
      FROM medicine_master mm
      LEFT JOIN medicine_stock ms ON mm.id = ms.medicine_id AND ms.branch_id = $1 AND ms.expiry_date >= CURRENT_DATE
      WHERE mm.status = 'active'
      GROUP BY mm.id
      HAVING COALESCE(SUM(ms.quantity), 0) = 0
      ORDER BY mm.medicine_name ASC
    `, [branchId]);
    return res.json(formatResponse(true, result.rows, 'Out of stock medicines retrieved successfully'));
  } catch (err) {
    console.error('getOutOfStock error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// -------------------------------------------------------------
// 10. Stock Transactions
// -------------------------------------------------------------
async function getStockTransactions(req, res) {
  try {
    const { medicine_id, batch_number, type, date, search } = req.query;
    const branchId = req.user.branch_id || 1;

    // Validate type parameter against known enum values to avoid PostgreSQL cast exception
    const validTypes = ['in', 'out', 'adjustment', 'return'];
    if (type && !validTypes.includes(type.toLowerCase())) {
      return res.json(formatResponse(true, [], 'Stock transactions log retrieved successfully'));
    }

    let query = `
      SELECT st.*, mm.medicine_name, mm.strength as potency, u.full_name as performed_by_name
      FROM stock_transactions st
      LEFT JOIN medicine_master mm ON st.medicine_id = mm.id
      LEFT JOIN users u ON st.performed_by = u.user_id
      WHERE st.branch_id = $1
    `;
    const params = [branchId];

    if (medicine_id) {
      params.push(medicine_id);
      query += ` AND st.medicine_id = $${params.length}`;
    }

    const searchTerm = search || batch_number;
    if (searchTerm && searchTerm.trim() !== '') {
      params.push(`%${searchTerm.trim()}%`);
      query += ` AND (st.batch_number ILIKE $${params.length} OR mm.medicine_name ILIKE $${params.length} OR st.reference ILIKE $${params.length})`;
    }

    if (type) {
      params.push(type.toLowerCase());
      query += ` AND st.transaction_type = $${params.length}::stock_txn_type`;
    }

    if (date) {
      params.push(date);
      query += ` AND DATE(st.created_at) = $${params.length}`;
    }

    query += ` ORDER BY st.id DESC`;
    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'Stock transactions log retrieved successfully'));
  } catch (err) {
    console.error('getStockTransactions error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// -------------------------------------------------------------
// 11. Stock Adjustments
// -------------------------------------------------------------
async function createStockAdjustment(req, res) {
  const client = await db.pool.connect();
  try {
    const { medicine_id, stock_id, physical_quantity, reason, remarks } = req.body;
    if (!medicine_id || !stock_id || physical_quantity === undefined || physical_quantity === null || !reason) {
      return res.status(400).json(formatResponse(false, null, 'medicine_id, stock_id, physical_quantity, and reason are required'));
    }

    const physQty = parseInt(physical_quantity, 10);
    if (isNaN(physQty) || physQty < 0) {
      return res.status(400).json(formatResponse(false, null, 'physical_quantity must be a non-negative integer'));
    }

    await client.query('BEGIN');
    const branchId = req.user.branch_id || 1;

    const stockRes = await client.query(`SELECT * FROM medicine_stock WHERE id = $1 FOR UPDATE`, [stock_id]);
    if (stockRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Stock record not found'));
    }

    const stock = stockRes.rows[0];
    if (Number(stock.medicine_id) !== Number(medicine_id)) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Stock batch does not match selected medicine'));
    }

    const sysQty = stock.quantity;
    const diff = physQty - sysQty;

    // Read threshold setting (default 10)
    const thresholdRes = await client.query(`SELECT setting_value FROM hospital_settings WHERE setting_key = 'pharmacy_adjustment_approval_threshold'`);
    const threshold = thresholdRes.rows.length > 0 ? parseInt(thresholdRes.rows[0].setting_value, 10) : 10;

    const requiresApproval = Math.abs(diff) > threshold;
    const approvalStatus = requiresApproval ? 'pending' : 'approved';

    const adjRes = await client.query(`
      INSERT INTO stock_adjustments (
        medicine_id, stock_id, system_quantity, physical_quantity, difference,
        reason, remarks, requires_approval, approval_status, performed_by, branch_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *
    `, [
      medicine_id, stock_id, sysQty, physQty, diff,
      reason, remarks || null, requiresApproval, approvalStatus, req.user.user_id, branchId
    ]);

    if (!requiresApproval) {
      // Auto-apply stock quantity update immediately
      await client.query(`
        UPDATE medicine_stock SET quantity = $1, updated_at = now() WHERE id = $2
      `, [physQty, stock_id]);

      // Record transaction
      await client.query(`
        INSERT INTO stock_transactions (
          medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
        ) VALUES ($1, 'adjustment', $2, $3, $4, $5, $6)
      `, [medicine_id, diff, stock.batch_number, `Adjustment: ${reason}`, req.user.user_id, branchId]);
    }

    await client.query('COMMIT');

    res.locals.auditEntry = { module: 'Pharmacy Adjustment', action: 'Create Stock Adjustment', recordId: adjRes.rows[0].id, newValue: adjRes.rows[0] };
    return res.status(201).json(formatResponse(true, adjRes.rows[0], requiresApproval ? 'Stock adjustment requested and pending Super Admin approval' : 'Stock adjustment applied successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('createStockAdjustment error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getStockAdjustments(req, res) {
  try {
    const { status, search, date } = req.query;
    const branchId = req.user?.branch_id || 1;
    let query = `
      SELECT sa.*, 
             mm.medicine_name, 
             mm.strength as potency, 
             COALESCE(mm.serial_number, 'MED-' || LPAD(mm.id::text, 5, '0')) as serial_number,
             ms.batch_number, 
             u.full_name as performed_by_name,
             u2.full_name as approved_by_name
      FROM stock_adjustments sa
      LEFT JOIN medicine_master mm ON sa.medicine_id = mm.id
      LEFT JOIN medicine_stock ms ON sa.stock_id = ms.id
      LEFT JOIN users u ON sa.performed_by = u.user_id
      LEFT JOIN users u2 ON sa.approved_by = u2.user_id
      WHERE sa.branch_id = $1
    `;
    const params = [branchId];

    if (status) {
      params.push(status);
      query += ` AND sa.approval_status = $${params.length}::reset_status`;
    }

    if (date) {
      params.push(date);
      query += ` AND DATE(sa.created_at) = $${params.length}`;
    }

    if (search && search.trim()) {
      const term = `%${search.trim()}%`;
      const isNum = !isNaN(Number(search.trim()));
      params.push(term);
      const termIdx = params.length;

      if (isNum) {
        params.push(Number(search.trim()));
        const numIdx = params.length;
        query += ` AND (
          mm.medicine_name ILIKE $${termIdx} OR
          mm.serial_number ILIKE $${termIdx} OR
          ms.batch_number ILIKE $${termIdx} OR
          sa.reason ILIKE $${termIdx} OR
          u.full_name ILIKE $${termIdx} OR
          sa.id = $${numIdx}
        )`;
      } else {
        query += ` AND (
          mm.medicine_name ILIKE $${termIdx} OR
          mm.serial_number ILIKE $${termIdx} OR
          ms.batch_number ILIKE $${termIdx} OR
          sa.reason ILIKE $${termIdx} OR
          u.full_name ILIKE $${termIdx}
        )`;
      }
    }

    query += ` ORDER BY sa.id DESC`;
    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'Stock adjustments retrieved successfully'));
  } catch (err) {
    console.error('getStockAdjustments error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function approveStockAdjustment(req, res) {
  const client = await db.pool.connect();
  try {
    const adjId = parseInt(req.params.id, 10);
    await client.query('BEGIN');

    const adjRes = await client.query(`SELECT * FROM stock_adjustments WHERE id = $1 FOR UPDATE`, [adjId]);
    if (adjRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Stock adjustment request not found'));
    }

    const adj = adjRes.rows[0];
    if (adj.approval_status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, `Adjustment is already ${adj.approval_status}`));
    }

    // Apply stock quantity update
    await client.query(`
      UPDATE medicine_stock SET quantity = $1, updated_at = now() WHERE id = $2
    `, [adj.physical_quantity, adj.stock_id]);

    // Update adjustment status
    const updatedRes = await client.query(`
      UPDATE stock_adjustments
      SET approval_status = 'approved', approved_by = $1
      WHERE id = $2 RETURNING *
    `, [req.user.user_id, adjId]);

    // Get batch number
    const stockRes = await client.query(`SELECT batch_number FROM medicine_stock WHERE id = $1`, [adj.stock_id]);
    const batchNo = stockRes.rows.length > 0 ? stockRes.rows[0].batch_number : null;

    // Log transaction
    await client.query(`
      INSERT INTO stock_transactions (
        medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
      ) VALUES ($1, 'adjustment', $2, $3, $4, $5, $6)
    `, [adj.medicine_id, adj.difference, batchNo, `Approved Adjustment #${adjId}`, req.user.user_id, adj.branch_id]);

    await client.query('COMMIT');

    res.locals.auditEntry = { module: 'Pharmacy Adjustment', action: 'Approve Stock Adjustment', recordId: adjId, newValue: updatedRes.rows[0] };
    return res.json(formatResponse(true, updatedRes.rows[0], 'Stock adjustment approved and stock updated successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('approveStockAdjustment error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function rejectStockAdjustment(req, res) {
  const client = await db.pool.connect();
  try {
    const adjId = parseInt(req.params.id, 10);
    await client.query('BEGIN');

    const adjRes = await client.query(`SELECT * FROM stock_adjustments WHERE id = $1 FOR UPDATE`, [adjId]);
    if (adjRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Stock adjustment request not found'));
    }

    const adj = adjRes.rows[0];
    if (adj.approval_status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, `Adjustment is already ${adj.approval_status}`));
    }

    // Update adjustment status to rejected without modifying stock
    const updatedRes = await client.query(`
      UPDATE stock_adjustments
      SET approval_status = 'rejected', approved_by = $1
      WHERE id = $2 RETURNING *
    `, [req.user.user_id, adjId]);

    await client.query('COMMIT');

    res.locals.auditEntry = { module: 'Pharmacy Adjustment', action: 'Reject Stock Adjustment', recordId: adjId, newValue: updatedRes.rows[0] };
    return res.json(formatResponse(true, updatedRes.rows[0], 'Stock adjustment rejected'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('rejectStockAdjustment error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

// -------------------------------------------------------------
// 12. Medicine Returns
// -------------------------------------------------------------
async function createMedicineReturn(req, res) {
  const client = await db.pool.connect();
  try {
    const { patient_id, prescription_id, medicine_id, stock_id, return_quantity, return_reason, condition, remarks } = req.body;
    if (!patient_id || !medicine_id || !stock_id || return_quantity === undefined || return_quantity === null || !return_reason || !condition) {
      return res.status(400).json(formatResponse(false, null, 'patient_id, medicine_id, stock_id, return_quantity, return_reason, and condition are required'));
    }

    const rQty = parseInt(return_quantity, 10);
    if (isNaN(rQty) || rQty <= 0) {
      return res.status(400).json(formatResponse(false, null, 'return_quantity must be a positive integer'));
    }

    const validConditions = ['good', 'damaged', 'expired', 'opened'];
    if (!validConditions.includes(condition)) {
      return res.status(400).json(formatResponse(false, null, `condition must be one of: ${validConditions.join(', ')}`));
    }

    await client.query('BEGIN');
    const branchId = req.user.branch_id || 1;

    // Validate patient
    const patientCheck = await client.query(`SELECT patient_id FROM patients WHERE patient_id = $1`, [patient_id]);
    if (patientCheck.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Patient not found'));
    }

    // Validate stock and medicine association
    const stockRes = await client.query(`SELECT id, medicine_id, batch_number FROM medicine_stock WHERE id = $1`, [stock_id]);
    if (stockRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Stock batch not found'));
    }

    if (Number(stockRes.rows[0].medicine_id) !== Number(medicine_id)) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Stock batch does not match selected medicine'));
    }
    const batchNo = stockRes.rows[0].batch_number;

    // Policy check: restocked true ONLY if condition === 'good'
    const isRestocked = condition === 'good';

    const returnRes = await client.query(`
      INSERT INTO medicine_returns (
        patient_id, prescription_id, medicine_id, stock_id, return_quantity,
        return_reason, condition, restocked, remarks, processed_by, branch_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *
    `, [
      patient_id, prescription_id || null, medicine_id, stock_id, rQty,
      return_reason, condition, isRestocked, remarks || null, req.user.user_id, branchId
    ]);

    if (isRestocked) {
      await client.query(`
        UPDATE medicine_stock SET quantity = quantity + $1, updated_at = now() WHERE id = $2
      `, [rQty, stock_id]);

      await client.query(`
        INSERT INTO stock_transactions (
          medicine_id, transaction_type, quantity, batch_number, reference, performed_by, branch_id
        ) VALUES ($1, 'return', $2, $3, $4, $5, $6)
      `, [medicine_id, rQty, batchNo, `Return: ${return_reason}`, req.user.user_id, branchId]);
    }

    await client.query('COMMIT');

    res.locals.auditEntry = { module: 'Pharmacy Returns', action: 'Create Return', recordId: returnRes.rows[0].id, newValue: returnRes.rows[0] };
    return res.status(201).json(formatResponse(true, returnRes.rows[0], 'Medicine return logged successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('createMedicineReturn error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getMedicineReturns(req, res) {
  try {
    const { patient_id, search, date, condition } = req.query;
    const branchId = req.user?.branch_id || 1;
    let query = `
      SELECT mr.*, 
             p.full_name as patient_name, 
             mm.medicine_name, 
             mm.strength as medicine_strength,
             ms.batch_number, 
             u.full_name as processed_by_name
      FROM medicine_returns mr
      LEFT JOIN patients p ON mr.patient_id = p.patient_id
      LEFT JOIN medicine_master mm ON mr.medicine_id = mm.id
      LEFT JOIN medicine_stock ms ON mr.stock_id = ms.id
      LEFT JOIN users u ON mr.processed_by = u.user_id
      WHERE mr.branch_id = $1
    `;
    const params = [branchId];

    if (patient_id) {
      params.push(patient_id);
      query += ` AND mr.patient_id = $${params.length}`;
    }

    if (condition) {
      params.push(condition);
      query += ` AND mr.condition = $${params.length}`;
    }

    if (date) {
      params.push(date);
      query += ` AND DATE(mr.created_at) = $${params.length}`;
    }

    if (search && search.trim()) {
      const term = `%${search.trim()}%`;
      const isNum = !isNaN(Number(search.trim()));
      params.push(term);
      const termIdx = params.length;

      if (isNum) {
        params.push(Number(search.trim()));
        const numIdx = params.length;
        query += ` AND (
          p.full_name ILIKE $${termIdx} OR
          mm.medicine_name ILIKE $${termIdx} OR
          ms.batch_number ILIKE $${termIdx} OR
          mr.return_reason ILIKE $${termIdx} OR
          mr.id = $${numIdx} OR
          mr.patient_id = $${numIdx}
        )`;
      } else {
        query += ` AND (
          p.full_name ILIKE $${termIdx} OR
          mm.medicine_name ILIKE $${termIdx} OR
          ms.batch_number ILIKE $${termIdx} OR
          mr.return_reason ILIKE $${termIdx}
        )`;
      }
    }

    query += ` ORDER BY mr.id DESC`;
    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'Medicine returns log retrieved successfully'));
  } catch (err) {
    console.error('getMedicineReturns error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// -------------------------------------------------------------
// 13. Dispensing History & Patient Search
// -------------------------------------------------------------
async function getDispensingHistory(req, res) {
  try {
    const { prescription_id, patient_id, registration_id, patient_name, mobile, doctor_id, date, status, search } = req.query;

    let query = `
      SELECT p.id as prescription_id, p.patient_id, p.doctor_id, p.created_at as prescription_date,
             COALESCE(p.pharmacy_status, 'pending'::pharmacy_status_enum) as status,
             pt.full_name as patient_name, pt.mobile_number, pt.patient_id as registration_id,
             u.full_name as doctor_name,
             COALESCE(
               (
                 SELECT json_agg(json_build_object(
                   'item_id', pi.id,
                   'medicine_name', mm.medicine_name,
                   'potency', mm.strength,
                   'dosage', pi.dosage,
                   'quantity', pi.quantity,
                   'dispensed', pi.dispensed,
                   'dispensed_quantity', pi.dispensed_quantity,
                   'dispense_status', pi.dispense_status,
                   'batch_number', ms.batch_number
                 ))
                 FROM prescription_items pi
                 JOIN medicine_master mm ON pi.medicine_id = mm.id
                 LEFT JOIN medicine_stock ms ON pi.selected_batch_id = ms.id
                 WHERE pi.prescription_id = p.id
               ),
               '[]'::json
             ) as items
      FROM prescriptions p
      JOIN patients pt ON p.patient_id = pt.patient_id
      JOIN doctors d ON p.doctor_id = d.doctor_id
      JOIN users u ON d.user_id = u.user_id
      WHERE 1=1
    `;
    const params = [];

    if (req.user?.role !== 'super_admin') {
      params.push(getEffectiveBranchId(req));
      query += ` AND COALESCE(p.branch_id, pt.branch_id, 1) = $${params.length}`;
    }

    if (prescription_id) {
      params.push(prescription_id);
      query += ` AND p.id = $${params.length}`;
    }
    if (patient_id) {
      params.push(patient_id);
      query += ` AND p.patient_id = $${params.length}`;
    }
    if (registration_id) {
      params.push(registration_id);
      query += ` AND pt.patient_id = $${params.length}`;
    }
    if (patient_name) {
      params.push(`%${patient_name}%`);
      query += ` AND pt.full_name ILIKE $${params.length}`;
    }
    if (mobile) {
      params.push(`%${mobile}%`);
      query += ` AND pt.mobile_number ILIKE $${params.length}`;
    }
    if (doctor_id) {
      params.push(doctor_id);
      query += ` AND p.doctor_id = $${params.length}`;
    }
    if (date) {
      params.push(date);
      query += ` AND DATE(p.created_at) = $${params.length}`;
    }
    if (status) {
      params.push(status);
      query += ` AND p.pharmacy_status = $${params.length}::pharmacy_status_enum`;
    }
    if (search && search.trim() !== '') {
      params.push(`%${search.trim()}%`);
      query += ` AND (pt.full_name ILIKE $${params.length} OR pt.mobile_number ILIKE $${params.length} OR CAST(p.id AS TEXT) ILIKE $${params.length} OR u.full_name ILIKE $${params.length})`;
    }

    query += ` ORDER BY p.id DESC`;
    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'Dispensing history retrieved successfully'));
  } catch (err) {
    console.error('getDispensingHistory error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function searchPatients(req, res) {
  try {
    const { patient_id, registration_id, name, mobile, prescription_id, search, q } = req.query;

    let query = `
      SELECT pt.patient_id, COALESCE(pt.registration_id, CAST(pt.patient_id AS TEXT)) as registration_id,
             pt.full_name, pt.mobile_number, pt.age, pt.gender, pt.address, pt.village, pt.mandal, pt.patient_type
      FROM patients pt
      WHERE 1=1
    `;
    const params = [];

    if (patient_id) {
      params.push(parseInt(patient_id));
      query += ` AND pt.patient_id = $${params.length}`;
    }
    if (registration_id) {
      params.push(`%${escapeLike(registration_id.trim())}%`);
      query += ` AND pt.registration_id ILIKE $${params.length}`;
    }
    if (name) {
      params.push(`%${escapeLike(name.trim())}%`);
      query += ` AND pt.full_name ILIKE $${params.length}`;
    }
    if (mobile) {
      params.push(`%${escapeLike(mobile.trim())}%`);
      query += ` AND pt.mobile_number ILIKE $${params.length}`;
    }
    if (prescription_id) {
      params.push(parseInt(prescription_id));
      query += ` AND EXISTS (SELECT 1 FROM prescriptions p WHERE p.patient_id = pt.patient_id AND p.id = $${params.length})`;
    }
    const rawSearch = (search || q || '').trim();
    if (rawSearch && rawSearch !== '%') {
      const esc = escapeLike(rawSearch);
      const cleanDigits = rawSearch.replace(/\D/g, '');
      const num = parseInt(rawSearch, 10);
      const isValidPatientId = !isNaN(num) && num > 0 && num <= 2147483647 && String(num) === rawSearch;

      const orClauses = [
        `pt.full_name ILIKE $${params.length + 1}`,
        `pt.mobile_number ILIKE $${params.length + 1}`,
        `pt.registration_id ILIKE $${params.length + 1}`,
        `CAST(pt.patient_id AS TEXT) ILIKE $${params.length + 1}`
      ];
      params.push(`%${esc}%`);

      if (isValidPatientId) {
        params.push(num);
        orClauses.push(`pt.patient_id = $${params.length}`);
      }

      if (cleanDigits && cleanDigits.length <= 6) {
        const paddedReg = `REG-${cleanDigits.padStart(5, '0')}`;
        params.push(`%${paddedReg}%`);
        orClauses.push(`pt.registration_id ILIKE $${params.length}`);
      }

      query += ` AND (${orClauses.join(' OR ')})`;
    }

    if (rawSearch && rawSearch !== '%') {
      const exactIdx = params.length + 1;
      params.push(rawSearch);
      const prefixIdx = params.length + 1;
      params.push(`${escapeLike(rawSearch)}%`);

      query += ` ORDER BY 
        CASE 
          WHEN LOWER(pt.full_name) = LOWER($${exactIdx}) OR pt.mobile_number = $${exactIdx} OR LOWER(pt.registration_id) = LOWER($${exactIdx}) THEN 1
          WHEN LOWER(pt.full_name) ILIKE $${prefixIdx} OR pt.mobile_number ILIKE $${prefixIdx} OR LOWER(pt.registration_id) ILIKE $${prefixIdx} THEN 2
          ELSE 3
        END,
        pt.patient_id DESC`;
    } else {
      query += ` ORDER BY pt.patient_id DESC`;
    }

    query += ` LIMIT 25`;
    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'Pharmacy patient search results retrieved successfully (excluding doctor notes)'));
  } catch (err) {
    console.error('searchPatients error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// -------------------------------------------------------------
// 14. Pharmacy Profile
// -------------------------------------------------------------
async function getProfile(req, res) {
  try {
    const userId = req.user.user_id;
    const result = await db.query(`
      SELECT u.user_id, u.employee_id, u.full_name, u.username, u.mobile_number, u.email,
             u.role, u.status, u.branch_id, b.branch_name, b.branch_code,
             u.department, u.designation, u.profile_photo as photo_url, u.profile_photo, u.created_at, u.last_login_at
      FROM users u
      LEFT JOIN branches b ON u.branch_id = b.branch_id
      WHERE u.user_id = $1
    `, [userId]);

    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'User profile not found'));
    }

    return res.json(formatResponse(true, result.rows[0], 'Pharmacy profile retrieved successfully'));
  } catch (err) {
    console.error('getProfile error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function updateProfile(req, res) {
  try {
    const userId = req.user.user_id;
    let { full_name, mobile_number, email } = req.body;

    if (full_name !== undefined) {
      full_name = String(full_name).trim();
      if (!full_name) {
        return res.status(400).json(formatResponse(false, null, 'Full name cannot be empty'));
      }
    }

    if (mobile_number !== undefined && mobile_number !== null) {
      mobile_number = String(mobile_number).trim();
      if (mobile_number && !/^[0-9]{10}$/.test(mobile_number)) {
        return res.status(400).json(formatResponse(false, null, 'Mobile number must be exactly 10 digits'));
      }
    }

    if (email !== undefined && email !== null) {
      email = String(email).trim().toLowerCase();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json(formatResponse(false, null, 'Invalid email format'));
      }
    }

    const result = await db.query(`
      UPDATE users
      SET full_name = COALESCE($1, full_name),
          mobile_number = COALESCE($2, mobile_number),
          email = COALESCE($3, email),
          updated_at = now()
      WHERE user_id = $4
      RETURNING user_id, employee_id, full_name, username, mobile_number, email, role, status, branch_id, department, designation
    `, [full_name !== undefined ? full_name : null, mobile_number !== undefined ? mobile_number : null, email !== undefined ? email : null, userId]);

    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'User profile not found'));
    }

    const branchRes = await db.query(`
      SELECT branch_name, branch_code FROM branches WHERE branch_id = $1
    `, [result.rows[0].branch_id]);

    const enriched = {
      ...result.rows[0],
      branch_name: branchRes.rows[0]?.branch_name || null,
      branch_code: branchRes.rows[0]?.branch_code || null,
    };

    res.locals.auditEntry = { module: 'Pharmacy Profile', action: 'Update Profile', recordId: userId, newValue: enriched };
    return res.json(formatResponse(true, enriched, 'Pharmacy profile updated successfully'));
  } catch (err) {
    console.error('updateProfile error:', err);
    if (err.code === '23505') {
      const field = err.detail && err.detail.includes('mobile_number') ? 'Mobile number' :
                    err.detail && err.detail.includes('email') ? 'Email' : 'Field';
      return res.status(400).json(formatResponse(false, null, `${field} already exists`));
    }
    if (err.code === '22001') {
      return res.status(400).json(formatResponse(false, null, 'Input value exceeds maximum allowed length'));
    }
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// -------------------------------------------------------------
// Legacy Functions (Re-exported)
// -------------------------------------------------------------
async function createPrescription(req, res) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const { patient_id, doctor_id, appointment_id, items } = req.body;

    if (!patient_id || !doctor_id || !items || !Array.isArray(items) || items.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'patient_id, doctor_id, and prescription items array are required'));
    }

    const rxRes = await client.query(`
      INSERT INTO prescriptions (patient_id, doctor_id, appointment_id, pharmacy_status)
      VALUES ($1, $2, $3, 'pending') RETURNING *
    `, [patient_id, doctor_id, appointment_id || null]);

    const rx = rxRes.rows[0];
    const createdItems = [];

    for (const item of items) {
      const itemRes = await client.query(`
        INSERT INTO prescription_items (
          prescription_id, medicine_id, dosage, frequency, duration_days, quantity, dispense_status
        ) VALUES ($1, $2, $3, $4, $5, $6, 'pending') RETURNING *
      `, [rx.id, item.medicine_id, item.dosage || '1-0-1', item.frequency || '2/day', item.duration_days || 5, item.quantity || 10]);
      createdItems.push(itemRes.rows[0]);
    }

    await client.query('COMMIT');
    return res.status(201).json(formatResponse(true, { prescription: rx, items: createdItems }, 'Prescription created successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('createPrescription error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function dispensePrescription(req, res) {
  return completeDispensing(req, res);
}

/**
 * Reusable saved-data endpoint returning persisted dispense slips (per-round + combined)
 * and reconstructed legacy rounds when dispensed before prescription_dispense_slips existed.
 */
async function getPrescriptionDispenseSlips(req, res) {
  try {
    const rxId = parseInt(req.params.id, 10);
    if (!rxId || isNaN(rxId)) {
      return res.status(400).json(formatResponse(false, null, 'Valid prescription ID is required'));
    }

    await ensureDispenseSlipsTable(db);

    const rxRes = await db.query(`
      SELECT p.id as prescription_id, p.patient_id, p.doctor_id, p.appointment_id, p.package_id, p.created_at,
             COALESCE(p.branch_id, pt.branch_id, 1) as resolved_branch_id,
             COALESCE(p.pharmacy_status, 'pending'::pharmacy_status_enum) as pharmacy_status,
             pt.full_name as patient_name, pt.registration_id, pt.mobile_number, pt.age, pt.gender,
             COALESCE(u.full_name, 'Doctor') as doctor_name,
             a.appointment_date,
             b.bill_id, b.bill_number, b.status as bill_status, b.final_amount,
             pkg.package_name, pkg.payment_status as package_payment_status,
             br.branch_name, br.branch_code,
             br.address as branch_address, br.phone_number as branch_phone, br.email as branch_email
      FROM prescriptions p
      LEFT JOIN appointments a ON p.appointment_id = a.appointment_id
      JOIN patients pt ON p.patient_id = pt.patient_id
      LEFT JOIN branches br ON COALESCE(p.branch_id, pt.branch_id, 1) = br.branch_id
      LEFT JOIN doctors d ON p.doctor_id = d.doctor_id
      LEFT JOIN users u ON d.user_id = u.user_id
      LEFT JOIN packages pkg ON p.package_id = pkg.package_id
      LEFT JOIN bills b ON p.patient_id = b.patient_id
        AND (b.bill_type IN ('treatment', 'package') OR b.package_id = p.package_id)
        AND COALESCE(b.status::text, '') NOT IN ('refunded', 'cancelled')
        AND (p.appointment_id IS NULL OR b.appointment_id = p.appointment_id OR b.appointment_id IS NULL)
      WHERE p.id = $1
      ORDER BY b.bill_id DESC NULLS LAST
      LIMIT 1
    `, [rxId]);

    if (rxRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Prescription not found'));
    }

    const rx = rxRes.rows[0];
    if (isPharmacyCrossBranchForbidden(req, rx.resolved_branch_id)) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot access dispense sheet from another branch'));
    }

    let resolvedPaymentStatus = 'paid';
    let dueAmount = 0;
    let paidAmount = 0;
    if (rx.package_id && rx.package_payment_status) {
      resolvedPaymentStatus = rx.package_payment_status === 'paid' ? 'paid' : rx.package_payment_status === 'partially_paid' ? 'partially_paid' : 'pending';
    } else if (rx.bill_id) {
      const payRes = await db.query(`
        SELECT
          GREATEST(0,
            COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.bill_id = $1 AND py.status = 'success'), 0) -
            COALESCE((SELECT SUM(rf.amount) FROM refunds rf WHERE rf.bill_id = $1), 0)
          ) as net_paid,
          COALESCE((SELECT due_amount FROM due_patients WHERE bill_id = $1 AND due_amount > 0 AND COALESCE(status, '') != 'paid' ORDER BY id DESC LIMIT 1), 0) as open_due
      `, [rx.bill_id]);
      paidAmount = parseFloat(payRes.rows[0]?.net_paid || 0);
      const finalAmt = parseFloat(rx.final_amount || 0);
      const calcDue = Math.max(0, Number((finalAmt - paidAmount).toFixed(2)));
      dueAmount = Math.max(calcDue, parseFloat(payRes.rows[0]?.open_due || 0));
      if (paidAmount >= finalAmt && finalAmt > 0 && dueAmount <= 0.01) resolvedPaymentStatus = 'paid';
      else if (paidAmount > 0 && dueAmount > 0.01) resolvedPaymentStatus = 'partially_paid';
      else if (dueAmount > 0.01) resolvedPaymentStatus = 'due';
    }

    const hsRes = await db.query(
      `SELECT setting_key, setting_value FROM hospital_settings WHERE setting_key IN ('hospital_address', 'hospital_phone', 'hospital_email')`
    );
    const settingsOverride = {};
    hsRes.rows.forEach((r) => { settingsOverride[r.setting_key] = r.setting_value; });
    const contact = sanitizeBranchContact(rx, settingsOverride);

    const slipsRes = await db.query(
      `SELECT * FROM prescription_dispense_slips WHERE prescription_id = $1 ORDER BY round_number ASC, id ASC`,
      [rxId]
    );

    let slips = slipsRes.rows;

    // Fallback reconstruction for legacy dispenses saved prior to prescription_dispense_slips table
    if (slips.length === 0 && ['dispensed', 'partially_dispensed'].includes(rx.pharmacy_status)) {
      const itemsRes = await db.query(`
        SELECT pi.*, mm.medicine_name, mm.strength as potency,
               ms.batch_number as selected_batch_number, ms.expiry_date as selected_expiry_date,
               COALESCE(du.full_name, du.username) as item_dispensed_by_name
        FROM prescription_items pi
        JOIN medicine_master mm ON pi.medicine_id = mm.id
        LEFT JOIN medicine_stock ms ON pi.selected_batch_id = ms.id
        LEFT JOIN users du ON pi.dispensed_by = du.user_id
        WHERE pi.prescription_id = $1
        ORDER BY pi.id ASC
      `, [rxId]);

      const txRes = await db.query(`
        SELECT st.*, mm.medicine_name, mm.strength as potency,
               COALESCE(u.full_name, u.username) as performed_by_name,
               (SELECT ms.expiry_date FROM medicine_stock ms
                WHERE ms.medicine_id = st.medicine_id AND ms.batch_number = st.batch_number AND ms.branch_id = st.branch_id
                ORDER BY ms.id DESC LIMIT 1) as expiry_date
        FROM stock_transactions st
        JOIN medicine_master mm ON st.medicine_id = mm.id
        LEFT JOIN users u ON st.performed_by = u.user_id
        WHERE st.reference = $1 AND st.transaction_type = 'out' AND st.branch_id = $2
        ORDER BY st.created_at ASC, st.id ASC
      `, [`Rx #${rxId}`, rx.resolved_branch_id]);

      const itemByMed = new Map();
      itemsRes.rows.forEach((it) => {
        if (!itemByMed.has(it.medicine_id)) itemByMed.set(it.medicine_id, it);
      });

      if (txRes.rows.length > 0) {
        // Group consecutive transactions within 2 minutes by same performer into historical rounds
        const groups = [];
        for (const tx of txRes.rows) {
          const txTs = new Date(tx.created_at).getTime();
          const lastGroup = groups[groups.length - 1];
          if (
            lastGroup &&
            lastGroup.performed_by === tx.performed_by &&
            Math.abs(txTs - lastGroup.lastTs) <= 120000
          ) {
            lastGroup.rows.push(tx);
            lastGroup.lastTs = txTs;
          } else {
            groups.push({
              performed_by: tx.performed_by,
              performed_by_name: tx.performed_by_name || null,
              dispensed_at: tx.created_at,
              lastTs: txTs,
              rows: [tx]
            });
          }
        }

        slips = groups.map((grp, idx) => ({
          id: null,
          is_historical_reconstructed: true,
          prescription_id: rxId,
          branch_id: rx.resolved_branch_id,
          round_number: idx + 1,
          slip_number: `SLIP-RX-${rxId}-R${idx + 1}`,
          dispensed_by: grp.performed_by,
          dispensed_by_name: grp.performed_by_name || null,
          dispensed_at: grp.dispensed_at,
          pharmacy_status_after: rx.pharmacy_status,
          print_count: 1,
          first_printed_at: grp.dispensed_at,
          last_printed_at: grp.dispensed_at,
          items_snapshot: grp.rows.map((tx) => {
            const matchedItem = itemByMed.get(tx.medicine_id);
            return {
              item_id: matchedItem?.id || null,
              medicine_id: tx.medicine_id,
              medicine_name: tx.medicine_name || matchedItem?.medicine_name || null,
              potency: tx.potency || matchedItem?.potency || null,
              dosage: matchedItem?.dosage || null,
              frequency: matchedItem?.frequency || null,
              duration_days: matchedItem?.duration_days || null,
              prescribed_qty: matchedItem?.quantity || null,
              dispensed_qty: Math.abs(parseInt(tx.quantity || 0, 10)),
              cumulative_dispensed_qty: matchedItem?.dispensed_quantity || Math.abs(parseInt(tx.quantity || 0, 10)),
              batch_number: tx.batch_number || null,
              expiry_date: tx.expiry_date || matchedItem?.selected_expiry_date || null,
              item_status: matchedItem?.dispense_status || 'dispensed'
            };
          })
        }));
      } else {
        const dispensedItems = itemsRes.rows.filter(
          (i) => i.dispensed || ['dispensed', 'partially_dispensed'].includes(i.dispense_status)
        );
        if (dispensedItems.length > 0) {
          const firstWithTime = dispensedItems.find((i) => i.dispensed_at) || dispensedItems[0];
          slips = [{
            id: null,
            is_historical_reconstructed: true,
            prescription_id: rxId,
            branch_id: rx.resolved_branch_id,
            round_number: 1,
            slip_number: `SLIP-RX-${rxId}-R1`,
            dispensed_by: firstWithTime?.dispensed_by || null,
            dispensed_by_name: firstWithTime?.item_dispensed_by_name || null,
            dispensed_at: firstWithTime?.dispensed_at || rx.created_at,
            pharmacy_status_after: rx.pharmacy_status,
            print_count: 1,
            first_printed_at: firstWithTime?.dispensed_at || rx.created_at,
            last_printed_at: firstWithTime?.dispensed_at || rx.created_at,
            items_snapshot: dispensedItems.map((it) => ({
              item_id: it.id,
              medicine_id: it.medicine_id,
              medicine_name: it.medicine_name || null,
              potency: it.potency || null,
              dosage: it.dosage || null,
              frequency: it.frequency || null,
              duration_days: it.duration_days || null,
              prescribed_qty: it.quantity || null,
              dispensed_qty: it.dispensed_quantity ?? it.quantity ?? null,
              cumulative_dispensed_qty: it.dispensed_quantity ?? it.quantity ?? null,
              batch_number: it.selected_batch_number || null,
              expiry_date: it.selected_expiry_date || null,
              item_status: it.dispense_status || 'dispensed'
            }))
          }];
        }
      }
    }

    const combinedItems = [];
    slips.forEach((slip) => {
      const arr = Array.isArray(slip.items_snapshot) ? slip.items_snapshot : [];
      arr.forEach((it) => {
        combinedItems.push({ ...it, round_number: slip.round_number });
      });
    });

    return res.json(formatResponse(true, {
      prescription: {
        prescription_id: rx.prescription_id,
        patient_id: rx.patient_id,
        patient_name: rx.patient_name,
        registration_id: rx.registration_id,
        mobile_number: rx.mobile_number,
        age: rx.age,
        gender: rx.gender,
        doctor_name: rx.doctor_name,
        pharmacy_status: rx.pharmacy_status,
        created_at: rx.created_at,
        appointment_date: rx.appointment_date,
        payment_status: resolvedPaymentStatus,
        paid_amount: paidAmount,
        due_amount: dueAmount,
        ...contact
      },
      slips,
      combined_items: combinedItems,
      has_dispense_history: slips.length > 0
    }, 'Dispense sheets retrieved successfully'));
  } catch (err) {
    console.error('getPrescriptionDispenseSlips error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

/**
 * Tracks original print vs reprint ("DUPLICATE COPY / REPRINT") and logs to System Mutation Logs.
 */
async function recordDispenseSlipPrint(req, res) {
  try {
    const rxId = parseInt(req.params.id, 10);
    if (!rxId || isNaN(rxId)) {
      return res.status(400).json(formatResponse(false, null, 'Valid prescription ID is required'));
    }

    await ensureDispenseSlipsTable(db);

    const rxRes = await db.query(
      `SELECT p.id, COALESCE(p.branch_id, pt.branch_id, 1) as resolved_branch_id
       FROM prescriptions p
       JOIN patients pt ON p.patient_id = pt.patient_id
       WHERE p.id = $1`,
      [rxId]
    );
    if (rxRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Prescription not found'));
    }
    if (isPharmacyCrossBranchForbidden(req, rxRes.rows[0].resolved_branch_id)) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot print dispense sheet from another branch'));
    }

    const { slip_id, round_number, is_reprint } = req.body || {};
    let updatedSlip = null;
    let wasReprint = Boolean(is_reprint);

    let targetSlipId = slip_id ? parseInt(slip_id, 10) : null;
    if (!targetSlipId && round_number) {
      const findRes = await db.query(
        `SELECT id FROM prescription_dispense_slips WHERE prescription_id = $1 AND round_number = $2 ORDER BY id DESC LIMIT 1`,
        [rxId, parseInt(round_number, 10)]
      );
      targetSlipId = findRes.rows[0]?.id || null;
    }
    if (!targetSlipId && !round_number) {
      const findLatest = await db.query(
        `SELECT id FROM prescription_dispense_slips WHERE prescription_id = $1 ORDER BY round_number DESC, id DESC LIMIT 1`,
        [rxId]
      );
      targetSlipId = findLatest.rows[0]?.id || null;
    }

    if (targetSlipId) {
      const preRes = await db.query(`SELECT print_count FROM prescription_dispense_slips WHERE id = $1 AND prescription_id = $2`, [targetSlipId, rxId]);
      if (preRes.rows.length > 0) {
        const prevCount = parseInt(preRes.rows[0].print_count || 0, 10);
        wasReprint = prevCount >= 1 || Boolean(is_reprint);
        const upd = await db.query(
          `UPDATE prescription_dispense_slips
           SET print_count = print_count + 1,
               first_printed_at = COALESCE(first_printed_at, now()),
               last_printed_at = now()
           WHERE id = $1 AND prescription_id = $2
           RETURNING *`,
          [targetSlipId, rxId]
        );
        updatedSlip = upd.rows[0] || null;
      }
    } else {
      wasReprint = true;
    }

    const printedAt = new Date().toISOString();
    res.locals.auditEntry = {
      module: 'Pharmacy Dispensing',
      action: wasReprint ? 'Reprint Dispense Sheet' : 'Print Dispense Sheet',
      recordId: rxId,
      newValue: {
        prescription_id: rxId,
        slip_id: updatedSlip?.id || null,
        slip_number: updatedSlip?.slip_number || `SLIP-RX-${rxId}-R${round_number || 1}`,
        is_duplicate_reprint: wasReprint,
        print_count: updatedSlip?.print_count ?? null,
        printed_by: req.user.user_id,
        printed_at: printedAt
      }
    };

    return res.json(formatResponse(true, {
      prescription_id: rxId,
      slip: updatedSlip,
      is_duplicate_reprint: wasReprint,
      printed_at: printedAt
    }, wasReprint ? 'Reprint logged successfully' : 'Original print logged successfully'));
  } catch (err) {
    console.error('recordDispenseSlipPrint error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getPatientDispensedMedicines(req, res) {
  try {
    const patientId = parseInt(req.params.patientId, 10);
    if (isNaN(patientId)) {
      return res.status(400).json(formatResponse(false, null, 'Invalid patient ID'));
    }
    const branchId = req.user?.branch_id || 1;
    const result = await db.query(`
      SELECT
        pi.id as item_id,
        pr.id as prescription_id,
        pr.package_id,
        pk.package_name,
        pi.medicine_id,
        mm.medicine_name,
        mm.strength,
        mm.medicine_type as dosage_form,
        COALESCE(mm.serial_number, 'MED-' || LPAD(mm.id::text, 5, '0')) as serial_number,
        pi.selected_batch_id as stock_id,
        ms.batch_number,
        ms.expiry_date,
        COALESCE(NULLIF(pi.dispensed_quantity, 0), pi.quantity, 0)::int as taken_qty,
        COALESCE((
          SELECT SUM(mr.return_quantity)
          FROM medicine_returns mr
          WHERE mr.patient_id = pr.patient_id
            AND mr.medicine_id = pi.medicine_id
            AND (mr.prescription_id = pr.id OR mr.prescription_id IS NULL)
        ), 0)::int as already_returned_qty,
        COALESCE(pi.dispensed_at, pr.created_at) as dispensed_at,
        pi.dispense_status
      FROM prescription_items pi
      JOIN prescriptions pr ON pi.prescription_id = pr.id
      LEFT JOIN packages pk ON pr.package_id = pk.package_id
      JOIN medicine_master mm ON pi.medicine_id = mm.id
      LEFT JOIN medicine_stock ms ON pi.selected_batch_id = ms.id
      WHERE pr.patient_id = $1
        AND pr.branch_id = $2
        AND (pi.dispensed = true OR pi.dispense_status IN ('dispensed', 'partially_dispensed') OR COALESCE(pi.dispensed_quantity, 0) > 0)
      ORDER BY COALESCE(pi.dispensed_at, pr.created_at) DESC, pi.id DESC
    `, [patientId, branchId]);

    const rows = result.rows.map(r => ({
      ...r,
      returnable_qty: Math.max(0, (r.taken_qty || 0) - (r.already_returned_qty || 0)),
    }));
    return res.json(formatResponse(true, rows, 'Patient dispensed medicines retrieved successfully'));
  } catch (err) {
    console.error('getPatientDispensedMedicines error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

module.exports = {
  blockClinicalModification,
  blockProhibitedAction,
  getDashboard,
  getPrescriptionQueue,
  processPrescription,
  modifyPrescriptionItemDays,
  getItemModifications,
  checkPrescriptionStock,
  getMedicineBatches,
  selectBatch,
  saveDispenseDraft,
  completeDispensing,
  updateItemDispenseStatus,
  createClarification,
  getClarifications,
  closeClarification,
  getMedicines,
  getNextMedicineSerial,
  createMedicine,
  updateMedicine,
  deleteMedicine,
  getMedicineStockDetail,
  previewMedicineImport,
  confirmMedicineImport,
  getStock,
  addStock,
  previewStockImport,
  confirmStockImport,
  getImportHistory,
  getImportBatchDetail,
  getLowStock,
  getExpiringStock,
  getExpiredStock,
  getOutOfStock,
  getStockTransactions,
  createStockAdjustment,
  getStockAdjustments,
  approveStockAdjustment,
  rejectStockAdjustment,
  createMedicineReturn,
  getMedicineReturns,
  getDispensingHistory,
  getPatientDispensedMedicines,
  searchPatients,
  getProfile,
  updateProfile,
  createPrescription,
  dispensePrescription,
  getPrescriptionDispenseSlips,
  recordDispenseSlipPrint
};
