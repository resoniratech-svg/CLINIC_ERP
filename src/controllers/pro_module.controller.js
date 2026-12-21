const db = require('../db');
const { formatResponse, escapeLike } = require('../utils/helpers');
const { toPaise, fromPaise, roundMoney, safeAdd, safeSubtract, safeMultiply, formatCurrency } = require('../utils/moneyUtils');
const { sanitizeBranchContact } = require('../config/clinicInfo');

// Helper: Format Date cleanly to YYYY-MM-DD without UTC timezone shift
function formatDateString(d) {
  if (!d) return null;
  if (typeof d === 'string') return d.split('T')[0];
  const dateObj = new Date(d);
  const year = dateObj.getFullYear();
  const month = String(dateObj.getMonth() + 1).padStart(2, '0');
  const day = String(dateObj.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Helper: Resolve patient visits (appointments) and build current-visit vs previous-visits scope
async function buildPatientVisitScope(patientId, requestedAppointmentId = null) {
  const colCheck = await db.query(`
    SELECT
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'treatment_plans' AND column_name = 'billing_status')    AS has_billing_status,
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'treatment_plans' AND column_name = 'billed_in_bill_id') AS has_billed_in_bill_id,
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'bill_items'      AND column_name = 'treatment_plan_id')  AS has_treatment_plan_id,
      EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'bill_items'      AND column_name = 'rx_item_id')         AS has_rx_item_id
  `);
  const flags = colCheck.rows[0] || {};

  const allApptsRes = await db.query(`
    SELECT a.appointment_id, a.patient_id, a.doctor_id, a.appointment_date, a.appointment_time,
           a.appointment_type, a.status, a.status as appointment_status, a.created_at,
           u.full_name as doctor_name, d.specialization as doctor_specialization
    FROM appointments a
    LEFT JOIN doctors d ON a.doctor_id = d.doctor_id
    LEFT JOIN users u ON d.user_id = u.user_id
    WHERE a.patient_id = $1
    ORDER BY
      CASE
        WHEN a.status IN ('doctor_completed', 'pro_pending') THEN 1
        WHEN a.status = 'pro_completed' THEN 2
        WHEN a.status = 'completed' THEN 3
        ELSE 4
      END ASC,
      a.appointment_id DESC
  `, [patientId]);

  const allAppts = allApptsRes.rows;
  let activeAppt = allAppts[0] || null;
  if (requestedAppointmentId) {
    const matchedAppt = allAppts.find(a => Number(a.appointment_id) === Number(requestedAppointmentId));
    if (matchedAppt) activeAppt = matchedAppt;
  }
  const activeApptId = activeAppt ? activeAppt.appointment_id : null;

  const allConsultsRes = await db.query(`
    SELECT c.consultation_id, c.appointment_id, c.doctor_id, u.full_name as doctor_name,
           d.specialization as doctor_specialization,
           c.chief_complaint, c.symptoms, c.general_examination, c.physical_examination,
           c.primary_diagnosis_text, c.secondary_diagnosis_text,
           c.diagnosis_description, c.investigations, c.followup_recommended,
           c.followup_recommended_date, c.followup_instructions, c.pro_required,
           c.pro_reason, c.pro_instructions, c.doctor_notes, c.status, c.status as consultation_status, c.created_at
    FROM consultations c
    LEFT JOIN doctors d ON c.doctor_id = d.doctor_id
    LEFT JOIN users u ON d.user_id = u.user_id
    WHERE c.patient_id = $1
    ORDER BY c.consultation_id DESC
  `, [patientId]);
  const allConsults = allConsultsRes.rows;

  const activeBillsItemFilter = `AND COALESCE(b.status::text, '') NOT IN ('refunded', 'cancelled')`;
  const rxItemBillingSub = flags.has_rx_item_id
    ? `,
      COALESCE((
        SELECT bi.bill_id FROM bill_items bi
        JOIN bills b ON bi.bill_id = b.bill_id
        WHERE bi.rx_item_id = pi.id ${activeBillsItemFilter}
        ORDER BY bi.id DESC LIMIT 1
      ), NULL) as billed_in_bill_id,
      COALESCE((
        SELECT b.bill_number FROM bill_items bi
        JOIN bills b ON bi.bill_id = b.bill_id
        WHERE bi.rx_item_id = pi.id ${activeBillsItemFilter}
        ORDER BY bi.id DESC LIMIT 1
      ), NULL) as billed_in_bill_number`
    : `, NULL::int as billed_in_bill_id, NULL::text as billed_in_bill_number`;

  const allPrescRes = await db.query(`
    SELECT p.id as prescription_id, p.appointment_id, p.consultation_id, p.created_at,
           p.pharmacy_status, p.package_id, u.full_name as doctor_name,
           COALESCE(
             json_agg(
               json_build_object(
                 'id', pi.id,
                 'prescription_id', pi.prescription_id,
                 'medicine_id', pi.medicine_id,
                 'medicine_name', mm.medicine_name,
                 'generic_name', mm.generic_name,
                 'potency', mm.strength,
                 'dosage', pi.dosage,
                 'frequency', pi.frequency,
                 'route', pi.route,
                 'duration_days', pi.duration_days,
                 'quantity', pi.quantity,
                 'timing', pi.timing,
                 'food_instruction', pi.food_instruction,
                 'special_instructions', pi.special_instructions,
                 'dispensed', pi.dispensed,
                 'dispensed_at', pi.dispensed_at,
                 'dispensed_by', pi.dispensed_by,
                 'dispense_status', pi.dispense_status,
                 'dispensed_quantity', pi.dispensed_quantity,
                 'hold_reason', pi.hold_reason${flags.has_rx_item_id ? `,
                 'billed_in_bill_id', (
                   SELECT bi.bill_id FROM bill_items bi JOIN bills b ON bi.bill_id = b.bill_id
                   WHERE bi.rx_item_id = pi.id AND COALESCE(b.status::text, '') NOT IN ('refunded', 'cancelled')
                   ORDER BY bi.id DESC LIMIT 1
                 ),
                 'billed_in_bill_number', (
                   SELECT b.bill_number FROM bill_items bi JOIN bills b ON bi.bill_id = b.bill_id
                   WHERE bi.rx_item_id = pi.id AND COALESCE(b.status::text, '') NOT IN ('refunded', 'cancelled')
                   ORDER BY bi.id DESC LIMIT 1
                 )` : ''}
               ) ORDER BY pi.id ASC
             ) FILTER (WHERE pi.id IS NOT NULL), '[]'::json
           ) as items
    FROM prescriptions p
    LEFT JOIN doctors d ON p.doctor_id = d.doctor_id
    LEFT JOIN users u ON d.user_id = u.user_id
    LEFT JOIN prescription_items pi ON p.id = pi.prescription_id
    LEFT JOIN medicine_master mm ON pi.medicine_id = mm.id
    WHERE p.patient_id = $1
    GROUP BY p.id, u.full_name
    ORDER BY p.id DESC
  `, [patientId]);

  const allPrescs = allPrescRes.rows.map(pr => ({
    ...pr,
    items: (Array.isArray(pr.items) ? pr.items : []).map(it => ({
      ...it,
      is_billed: Boolean(it.billed_in_bill_id)
    }))
  }));

  const tpExtra = [
    flags.has_billing_status ? 'tp.billing_status' : `'awaiting_billing' AS billing_status`,
    flags.has_billed_in_bill_id ? 'tp.billed_in_bill_id' : `NULL::int AS billed_in_bill_id`
  ].join(', ');
  const tpRes = await db.query(`
    SELECT tp.*, ${tpExtra},
           c.appointment_id as consult_appointment_id,
           a.appointment_date as visit_date,
           u.full_name as doctor_name,
           b.bill_number as billed_in_bill_number
    FROM treatment_plans tp
    LEFT JOIN consultations c ON tp.consultation_id = c.consultation_id
    LEFT JOIN appointments a ON c.appointment_id = a.appointment_id
    LEFT JOIN doctors d ON tp.doctor_id = d.doctor_id
    LEFT JOIN users u ON d.user_id = u.user_id
    LEFT JOIN bills b ON ${flags.has_billed_in_bill_id ? 'tp.billed_in_bill_id = b.bill_id' : 'false'}
    WHERE tp.patient_id = $1
    ORDER BY tp.treatment_id DESC
  `, [patientId]);
  const allTreatmentPlans = tpRes.rows.map(tp => ({
    ...tp,
    appointment_id: tp.consult_appointment_id || null,
    is_billed: tp.billing_status === 'billed' || Boolean(tp.billed_in_bill_id)
  }));

  const billsRes = await db.query(`
    SELECT b.*,
           GREATEST(0, COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.bill_id AND status = 'success'), 0) - COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = b.bill_id), 0)) as paid_amount,
           COALESCE((SELECT due_amount FROM due_patients WHERE bill_id = b.bill_id AND COALESCE(status, '') != 'paid' ORDER BY id DESC LIMIT 1), NULL) as open_due_amount,
           CASE
             WHEN b.status = 'refunded' THEN 'refunded'
             WHEN b.status = 'cancelled' THEN 'cancelled'
             WHEN (COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.bill_id AND status = 'success'), 0) - COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = b.bill_id), 0)) >= b.final_amount THEN 'paid'
             WHEN (COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.bill_id AND status = 'success'), 0) - COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = b.bill_id), 0)) > 0 THEN 'partial'
             ELSE 'unpaid'
           END as payment_status,
           u.full_name as created_by_name,
           u.role as created_by_role,
           pk.package_name,
           COALESCE(
             (SELECT json_agg(json_build_object(
               'id', bi.id,
               'charge_type', bi.charge_type,
               'description', bi.description,
               'amount', bi.amount
               ${flags.has_treatment_plan_id ? ", 'treatment_plan_id', bi.treatment_plan_id" : ''}
               ${flags.has_rx_item_id ? ", 'rx_item_id', bi.rx_item_id" : ''}
             )) FROM bill_items bi WHERE bi.bill_id = b.bill_id),
             '[]'::json
           ) as bill_items
    FROM bills b
    LEFT JOIN users u ON b.created_by = u.user_id
    LEFT JOIN packages pk ON b.package_id = pk.package_id
    WHERE b.patient_id = $1
    ORDER BY b.bill_id DESC
  `, [patientId]);
  const allBills = billsRes.rows.map(b => {
    const finalAmt = parseFloat(b.final_amount || 0);
    const paidAmt = parseFloat(b.paid_amount || 0);
    const dueAmt = Math.max(0, roundMoney(finalAmt - paidAmt));
    return { ...b, due_amount: dueAmt };
  });

  const packagesRes = await db.query(`
    SELECT pk.*,
           (SELECT b.bill_id FROM bills b WHERE b.package_id = pk.package_id AND COALESCE(b.status::text, '') NOT IN ('cancelled', 'refunded') ORDER BY b.bill_id DESC LIMIT 1) as invoice_id,
           (SELECT b.bill_number FROM bills b WHERE b.package_id = pk.package_id AND COALESCE(b.status::text, '') NOT IN ('cancelled', 'refunded') ORDER BY b.bill_id DESC LIMIT 1) as invoice_number
    FROM packages pk
    WHERE pk.patient_id = $1
    ORDER BY pk.package_id DESC
  `, [patientId]);
  const billById = new Map(allBills.map(b => [Number(b.bill_id), b]));
  const allPackages = packagesRes.rows.map(pk => {
    const invBill = pk.invoice_id ? billById.get(Number(pk.invoice_id)) : null;
    const paidAmt = invBill ? parseFloat(invBill.paid_amount || 0) : 0;
    const finalAmt = invBill ? parseFloat(invBill.final_amount || 0) : parseFloat(pk.final_amount || pk.package_amount || 0);
    const dueAmt = invBill ? Math.max(0, roundMoney(finalAmt - paidAmt)) : finalAmt;
    const billingStatus = pk.invoice_id ? (invBill?.payment_status === 'paid' ? 'paid' : paidAmt > 0 ? 'partially_paid' : 'invoiced') : (pk.payment_status && pk.payment_status !== 'unpaid' ? pk.payment_status : 'unbilled');
    return {
      ...pk,
      billing_status: billingStatus,
      already_billed: Boolean(pk.invoice_id) || ['paid', 'partially_paid', 'invoiced'].includes(String(pk.payment_status || '').toLowerCase()),
      paid_amount: paidAmt,
      due_amount: dueAmt
    };
  });

  // Sort appointments chronologically for fallback attribution of legacy unlinked records
  const apptsChrono = [...allAppts].sort((a, b) => Number(a.appointment_id) - Number(b.appointment_id));
  const consultByApptId = new Map();
  const apptIdByConsultId = new Map();
  allConsults.forEach(c => {
    if (c.appointment_id) {
      apptIdByConsultId.set(Number(c.consultation_id), Number(c.appointment_id));
      if (!consultByApptId.has(Number(c.appointment_id))) consultByApptId.set(Number(c.appointment_id), c);
    }
  });

  const resolveRecordVisitId = (record) => {
    if (record.appointment_id) return Number(record.appointment_id);
    if (record.consultation_id && apptIdByConsultId.has(Number(record.consultation_id))) {
      return apptIdByConsultId.get(Number(record.consultation_id));
    }
    if (Array.isArray(record.bill_items)) {
      for (const bi of record.bill_items) {
        if (bi.treatment_plan_id) {
          const matchedTp = allTreatmentPlans.find(tp => Number(tp.treatment_id) === Number(bi.treatment_plan_id));
          if (matchedTp?.appointment_id) return Number(matchedTp.appointment_id);
        }
        if (bi.rx_item_id) {
          for (const pr of allPrescs) {
            if (pr.items.some(it => Number(it.id) === Number(bi.rx_item_id)) && pr.appointment_id) {
              return Number(pr.appointment_id);
            }
          }
        }
      }
    }
    if (apptsChrono.length === 1) return Number(apptsChrono[0].appointment_id);
    const recDate = formatDateString(record.created_at || record.visit_date || record.start_date);
    if (recDate) {
      const sameDateAppt = allAppts.find(a => formatDateString(a.appointment_date) === recDate);
      if (sameDateAppt) return Number(sameDateAppt.appointment_id);
    }
    return null;
  };

  const visitMap = new Map();
  allAppts.forEach(a => {
    const apptId = Number(a.appointment_id);
    const c = consultByApptId.get(apptId) || null;
    visitMap.set(apptId, {
      appointment: a,
      consultation: c,
      prescription: null,
      treatment_plans: [],
      packages: [],
      bills: []
    });
  });

  allPrescs.forEach(pr => {
    const vId = resolveRecordVisitId(pr);
    const bucket = vId ? visitMap.get(vId) : null;
    if (bucket && !bucket.prescription) {
      bucket.prescription = pr;
    }
  });

  allTreatmentPlans.forEach(tp => {
    const vId = resolveRecordVisitId(tp);
    const bucket = vId ? visitMap.get(vId) : null;
    if (bucket) bucket.treatment_plans.push(tp);
  });

  const rxToVisit = new Map();
  allPrescs.forEach(pr => {
    const vId = resolveRecordVisitId(pr);
    if (vId) rxToVisit.set(Number(pr.prescription_id), vId);
  });

  allPackages.forEach(pk => {
    let vId = pk.prescription_id ? rxToVisit.get(Number(pk.prescription_id)) : null;
    if (!vId) vId = resolveRecordVisitId(pk);
    const bucket = vId ? visitMap.get(vId) : null;
    if (bucket) bucket.packages.push(pk);
  });

  const proNonConsultBills = allBills.filter(b => b.bill_type !== 'consultation' && !['refunded', 'cancelled'].includes(String(b.status || '').toLowerCase()));
  proNonConsultBills.forEach(b => {
    const vId = resolveRecordVisitId(b);
    const bucket = vId ? visitMap.get(vId) : null;
    if (bucket) bucket.bills.push(b);
  });

  const currentBucket = activeApptId ? visitMap.get(Number(activeApptId)) : null;
  const currentHasPackageBill = Boolean(
    currentBucket &&
    currentBucket.packages.length > 0 &&
    currentBucket.bills.length > 0
  );
  if (currentHasPackageBill && currentBucket.prescription?.items) {
    currentBucket.prescription = {
      ...currentBucket.prescription,
      items: currentBucket.prescription.items.map(it => ({
        ...it,
        is_billed: true,
        covered_by_package: true
      }))
    };
  }

  const currentVisit = currentBucket
    ? {
        appointment_id: currentBucket.appointment.appointment_id,
        appointment_date: formatDateString(currentBucket.appointment.appointment_date),
        appointment_time: currentBucket.appointment.appointment_time,
        appointment_status: currentBucket.appointment.status,
        consultation_id: currentBucket.consultation?.consultation_id || null,
        doctor_id: currentBucket.consultation?.doctor_id || currentBucket.appointment.doctor_id,
        doctor_name: currentBucket.consultation?.doctor_name || currentBucket.appointment.doctor_name,
        prescription: currentBucket.prescription,
        treatment_plans: currentBucket.treatment_plans,
        packages: currentBucket.packages,
        bills: currentBucket.bills
      }
    : null;

  const previousVisits = [];
  for (const a of allAppts) {
    const apptId = Number(a.appointment_id);
    if (activeApptId && apptId === Number(activeApptId)) continue;
    const b = visitMap.get(apptId);
    if (!b) continue;
    const hasUnbilledTp = b.treatment_plans.some(tp => !tp.is_billed);
    const hasUnbilledRx = Boolean(b.prescription?.items?.some(it => !it.is_billed));
    const hasUnbilledPkg = b.packages.some(pk => !pk.already_billed);
    previousVisits.push({
      appointment_id: b.appointment.appointment_id,
      appointment_date: formatDateString(b.appointment.appointment_date),
      appointment_time: b.appointment.appointment_time,
      appointment_status: b.appointment.status,
      consultation_id: b.consultation?.consultation_id || null,
      doctor_id: b.consultation?.doctor_id || b.appointment.doctor_id,
      doctor_name: b.consultation?.doctor_name || b.appointment.doctor_name,
      diagnosis: b.consultation?.primary_diagnosis_text || b.consultation?.secondary_diagnosis_text || null,
      prescription: b.prescription,
      treatment_plans: b.treatment_plans,
      packages: b.packages,
      bills: b.bills,
      has_unbilled_items: hasUnbilledTp || hasUnbilledRx || hasUnbilledPkg
    });
  }

  return {
    allAppts,
    activeAppt,
    activeApptId,
    allConsults,
    allPrescs,
    allTreatmentPlans,
    allPackages,
    allBills,
    currentBucket,
    currentVisit,
    previousVisits
  };
}

// Helper: Enforce branch scoping for non-super_admin users
function isCrossBranchForbidden(req, resourceBranchId) {
  if (!req.user || req.user.role === 'super_admin') return false;
  const userBranchId = Number(req.user.branch_id || 1);
  const targetBranchId = Number(resourceBranchId || 1);
  return userBranchId !== targetBranchId;
}

// Helper: Resolve targetDoctorId or default
async function resolveDoctorId(userId) {
  const res = await db.query(`SELECT doctor_id FROM doctors WHERE user_id = $1`, [userId]);
  if (res.rows.length > 0) {
    return res.rows[0].doctor_id;
  }
  return null;
}

// 1. Dashboard
async function getDashboard(req, res) {
  try {
    const today = new Date().toISOString().split('T')[0];

    // PRO Pending (doctor completed)
    const pendingRes = await db.query(`SELECT COUNT(*) as cnt FROM appointments WHERE status = 'doctor_completed'`);
    // In Progress (pro pending)
    const inProgRes = await db.query(`SELECT COUNT(*) as cnt FROM appointments WHERE status = 'pro_pending'`);
    // Completed Today
    const completedRes = await db.query(`SELECT COUNT(*) as cnt FROM appointments WHERE status = 'pro_completed' AND DATE(updated_at) = $1`, [today]);

    // Pending Bills
    const billsRes = await db.query(`
      SELECT COUNT(*) as cnt FROM bills
      WHERE status != 'refunded'
        AND (final_amount > (COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = bills.bill_id), 0) - COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = bills.bill_id), 0)))
    `);
    // Today's Cash (net of cash refunds today)
    const cashRes = await db.query(`
      SELECT (
        COALESCE((SELECT SUM(amount) FROM payments WHERE payment_method = 'cash' AND DATE(payment_date) = $1), 0) -
        COALESCE((SELECT SUM(amount) FROM refunds WHERE refund_method = 'cash' AND DATE(created_at) = $1), 0)
      ) as total
    `, [today]);
    // Today's Revenue (Grand Total net collections)
    const revRes = await db.query(`
      SELECT (
        COALESCE((SELECT SUM(amount) FROM payments WHERE DATE(payment_date) = $1), 0) -
        COALESCE((SELECT SUM(amount) FROM refunds WHERE DATE(created_at) = $1), 0)
      ) as total
    `, [today]);

    // Due Amount
    const dueRes = await db.query(`SELECT COALESCE(SUM(due_amount), 0) as total FROM due_patients WHERE status IN ('due', 'pending', 'partially_paid')`);
    // Callbacks
    const callbackRes = await db.query(`SELECT COUNT(*) as cnt FROM call_records WHERE call_status = 'callback_requested' AND task_status = 'pending'`);
    // Follow-ups
    const followupRes = await db.query(`SELECT COUNT(*) as cnt FROM crm_followups WHERE status = 'pending'`);

    // Target Summary
    const targetsRes = await db.query(`
      SELECT COALESCE(SUM(revenue_target), 0) as total_rev_target,
             COALESCE(SUM(unit_target), 0) as total_unit_target
      FROM doctor_targets
      WHERE month = EXTRACT(MONTH FROM CURRENT_DATE) AND year = EXTRACT(YEAR FROM CURRENT_DATE)
    `);

    const paidRevRes = await db.query(`
      SELECT (
        COALESCE((SELECT SUM(amount) FROM payments WHERE EXTRACT(MONTH FROM payment_date) = EXTRACT(MONTH FROM CURRENT_DATE) AND EXTRACT(YEAR FROM payment_date) = EXTRACT(YEAR FROM CURRENT_DATE)), 0) -
        COALESCE((SELECT SUM(amount) FROM refunds WHERE EXTRACT(MONTH FROM created_at) = EXTRACT(MONTH FROM CURRENT_DATE) AND EXTRACT(YEAR FROM created_at) = EXTRACT(YEAR FROM CURRENT_DATE)), 0)
      ) as paid_rev
    `);

    const summary = {
      pro_pending: parseInt(pendingRes.rows[0].cnt),
      in_progress: parseInt(inProgRes.rows[0].cnt),
      completed_today: parseInt(completedRes.rows[0].cnt),
      pending_bills: parseInt(billsRes.rows[0].cnt),
      todays_cash: parseFloat(cashRes.rows[0].total),
      todays_revenue: parseFloat(revRes.rows[0].total),
      due_amount: parseFloat(dueRes.rows[0].total),
      callbacks: parseInt(callbackRes.rows[0].cnt),
      followups: parseInt(followupRes.rows[0].cnt),
      targets: {
        revenue_target: parseFloat(targetsRes.rows[0].total_rev_target),
        revenue_achieved: parseFloat(paidRevRes.rows[0].paid_rev),
        unit_target: parseFloat(targetsRes.rows[0].total_unit_target),
        unit_achieved: 0
      }
    };

    return res.json(formatResponse(true, summary, 'PRO Dashboard data retrieved successfully'));
  } catch (err) {
    console.error('getDashboard error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

/**
 * Shared predicate associating non-consultation PRO bills to a visit/appointment
 * (direct appointment_id, treatment_plan/bill_item linkage, package linkage, or unlinked patient bill fallback).
 */
function buildVisitProBillsPredicate(billAlias = 'b', apptAlias = 'a') {
  return `(
    ${billAlias}.appointment_id = ${apptAlias}.appointment_id
    OR ${billAlias}.bill_id IN (
      SELECT tp.billed_in_bill_id
      FROM treatment_plans tp
      JOIN consultations c ON tp.consultation_id = c.consultation_id
      WHERE c.appointment_id = ${apptAlias}.appointment_id
        AND tp.billed_in_bill_id IS NOT NULL
    )
    OR ${billAlias}.bill_id IN (
      SELECT bi.bill_id
      FROM bill_items bi
      JOIN treatment_plans tp ON bi.treatment_plan_id = tp.treatment_id
      JOIN consultations c ON tp.consultation_id = c.consultation_id
      WHERE c.appointment_id = ${apptAlias}.appointment_id
    )
    OR (
      ${billAlias}.package_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM packages pkg
        LEFT JOIN prescriptions rx ON (rx.package_id = pkg.package_id OR pkg.prescription_id = rx.id)
        LEFT JOIN consultations c ON rx.consultation_id = c.consultation_id
        WHERE pkg.package_id = ${billAlias}.package_id
          AND (rx.appointment_id = ${apptAlias}.appointment_id OR c.appointment_id = ${apptAlias}.appointment_id)
      )
    )
    OR (
      ${billAlias}.appointment_id IS NULL
      AND ${billAlias}.patient_id = ${apptAlias}.patient_id
      AND NOT EXISTS (
        SELECT 1
        FROM treatment_plans tp2
        JOIN consultations c2 ON tp2.consultation_id = c2.consultation_id
        WHERE tp2.billed_in_bill_id = ${billAlias}.bill_id
          AND c2.appointment_id IS NOT NULL
          AND c2.appointment_id != ${apptAlias}.appointment_id
      )
      AND ${billAlias}.created_at >= ${apptAlias}.created_at - INTERVAL '1 day'
      AND NOT EXISTS (
        SELECT 1
        FROM appointments a2
        WHERE a2.patient_id = ${apptAlias}.patient_id
          AND a2.status IN ('pro_completed', 'completed', 'pharmacy_pending', 'dispensed')
          AND a2.appointment_id > ${apptAlias}.appointment_id
          AND a2.created_at <= ${billAlias}.created_at
      )
    )
  )`;
}

// 2. Patient Queue
async function getPatientQueue(req, res) {
  try {
    const statusFilter = req.query.status;

    if (statusFilter === 'completed') {
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
      const offset = (page - 1) * limit;
      const search = (req.query.search || '').trim();

      const branchId = req.user.role === 'super_admin'
        ? (req.query.branch_id ? parseInt(req.query.branch_id, 10) : null)
        : (req.user.branch_id || 1);

      const visitBillsPredicate = buildVisitProBillsPredicate('b', 'a');
      const params = [];
      const whereClauses = [
        `a.status IN ('pro_completed', 'completed', 'pharmacy_pending', 'dispensed')`,
        `COALESCE(bill_agg.bill_count, 0) > 0`,
        `COALESCE(bill_agg.total_due, 0) <= 0.01`,
        `NOT COALESCE(bill_agg.has_open_due, false)`
      ];

      if (branchId) {
        params.push(branchId);
        whereClauses.push(`COALESCE(a.branch_id, p.branch_id, 1) = $${params.length}`);
      }

      if (search) {
        const escaped = escapeLike(search);
        params.push(`%${escaped}%`);
        const idx = params.length;
        whereClauses.push(`(
          p.full_name ILIKE $${idx}
          OR p.registration_id ILIKE $${idx}
          OR a.appointment_id::text ILIKE $${idx}
          OR COALESCE(u.full_name, '') ILIKE $${idx}
        )`);
      }

      const limitIdx = params.length + 1;
      const offsetIdx = params.length + 2;

      const completedSql = `
        SELECT a.appointment_id,
               a.appointment_id as token_number,
               a.patient_id,
               p.registration_id,
               p.full_name as patient_name,
               p.age,
               p.gender,
               p.mobile_number,
               d.doctor_id,
               u.full_name as doctor_name,
               a.appointment_type,
               a.appointment_date,
               a.status as consultation_status,
               'Completed' as pro_status,
               'paid' as payment_status,
               COALESCE(bill_agg.total_amount, 0) as total_amount,
               COALESCE(bill_agg.total_paid, 0) as total_paid,
               COALESCE(bill_agg.last_payment_date, a.updated_at, a.created_at) as completed_at,
               a.created_at as waiting_since,
               COUNT(*) OVER() as total_records
        FROM appointments a
        JOIN patients p ON a.patient_id = p.patient_id
        LEFT JOIN doctors d ON a.doctor_id = d.doctor_id
        LEFT JOIN users u ON d.user_id = u.user_id
        LEFT JOIN LATERAL (
          SELECT
            COUNT(*) as bill_count,
            COALESCE(SUM(b.final_amount), 0) as total_amount,
            COALESCE(SUM(b_pay.net_paid), 0) as total_paid,
            COALESCE(SUM(GREATEST(0, b.final_amount - b_pay.net_paid)), 0) as total_due,
            MAX(b_pay.last_payment_date) as last_payment_date,
            BOOL_OR(COALESCE(dp_check.has_open_due, false)) as has_open_due
          FROM bills b
          LEFT JOIN LATERAL (
            SELECT
              GREATEST(0,
                COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.bill_id = b.bill_id AND py.status = 'success'), 0) -
                COALESCE((SELECT SUM(rf.amount) FROM refunds rf WHERE rf.bill_id = b.bill_id), 0)
              ) as net_paid,
              (SELECT MAX(py.payment_date) FROM payments py WHERE py.bill_id = b.bill_id AND py.status = 'success') as last_payment_date
          ) b_pay ON true
          LEFT JOIN LATERAL (
            SELECT EXISTS (
              SELECT 1 FROM due_patients dp
              WHERE dp.bill_id = b.bill_id AND dp.due_amount > 0 AND COALESCE(dp.status, '') != 'paid'
            ) as has_open_due
          ) dp_check ON true
          WHERE b.patient_id = a.patient_id
            AND b.bill_type != 'consultation'
            AND b.status != 'refunded'
            AND ${visitBillsPredicate}
        ) bill_agg ON true
        WHERE ${whereClauses.join(' AND ')}
        ORDER BY COALESCE(bill_agg.last_payment_date, a.updated_at, a.created_at) DESC, a.appointment_id DESC
        LIMIT $${limitIdx} OFFSET $${offsetIdx}
      `;

      const result = await db.query(completedSql, [...params, limit, offset]);
      const total = result.rows.length > 0 ? parseInt(result.rows[0].total_records, 10) : 0;
      const rows = result.rows.map(({ total_records, ...rest }) => rest);

      return res.json({
        ...formatResponse(true, rows, 'Completed PRO records retrieved successfully'),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit))
        }
      });
    }

    let query = `
      SELECT a.appointment_id, a.appointment_id as token_number, a.patient_id, p.registration_id, p.full_name as patient_name,
             p.age, p.gender, d.doctor_id, u.full_name as doctor_name, a.appointment_type,
             a.status as consultation_status,
             CASE 
               WHEN a.status = 'doctor_completed' THEN 'PRO Pending'
               WHEN a.status = 'pro_pending' THEN 'In Progress'
               ELSE 'Completed'
             END as pro_status,
             a.created_at as waiting_since
      FROM appointments a
      JOIN patients p ON a.patient_id = p.patient_id
      LEFT JOIN doctors d ON a.doctor_id = d.doctor_id
      LEFT JOIN users u ON d.user_id = u.user_id
      WHERE a.status IN ('doctor_completed', 'pro_pending')
    `;
    const params = [];
    if (statusFilter === 'pending') {
      query += ` AND a.status = 'doctor_completed'`;
    } else if (statusFilter === 'in_progress') {
      query += ` AND a.status = 'pro_pending'`;
    }
    query += ` ORDER BY a.appointment_id DESC`;

    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'PRO patient queue retrieved successfully'));
  } catch (err) {
    console.error('getPatientQueue error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 2c. Full Read-Only Completed Visit Record (Patient + Treatment Plan + Prescriptions + Payments)
async function getCompletedVisitRecord(req, res) {
  try {
    const appointmentId = parseInt(req.params.appointmentId, 10);
    if (!appointmentId || isNaN(appointmentId)) {
      return res.status(400).json(formatResponse(false, null, 'Valid appointmentId is required'));
    }

    const apptRes = await db.query(`
      SELECT a.appointment_id,
             a.appointment_id as token_number,
             a.patient_id,
             a.doctor_id,
             a.appointment_type,
             a.appointment_date,
             a.appointment_time,
             a.status as appointment_status,
             COALESCE(a.branch_id, p.branch_id, 1) as resolved_branch_id,
             a.created_at as visit_created_at,
             a.updated_at as visit_updated_at,
             p.registration_id,
             p.full_name as patient_name,
             p.age,
             p.gender,
             p.mobile_number,
             u.full_name as doctor_name,
             d.specialization as doctor_specialization
      FROM appointments a
      JOIN patients p ON a.patient_id = p.patient_id
      LEFT JOIN doctors d ON a.doctor_id = d.doctor_id
      LEFT JOIN users u ON d.user_id = u.user_id
      WHERE a.appointment_id = $1
      LIMIT 1
    `, [appointmentId]);

    if (apptRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Visit record not found'));
    }

    const appt = apptRes.rows[0];
    if (
      req.user.role !== 'super_admin' &&
      Number(appt.resolved_branch_id) !== Number(req.user.branch_id || 1)
    ) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot access visit record from another branch'));
    }

    const visitBillsPredicate = buildVisitProBillsPredicate('b', 'a');

    // Batched parallel queries (zero N+1), never returning doctor_notes
    const [tpRes, rxRes, billsRes, paymentsRes, consultRes] = await Promise.all([
      db.query(`
        SELECT tp.treatment_id,
               tp.consultation_id,
               tp.treatment_name,
               tp.treatment_type,
               tp.duration,
               tp.duration_unit,
               tp.frequency,
               tp.instructions,
               tp.treatment_notes,
               tp.status,
               tp.billing_status,
               tp.billed_in_bill_id,
               tp.created_at,
               bi.amount as item_fee
        FROM appointments a
        LEFT JOIN consultations c ON c.appointment_id = a.appointment_id
        JOIN treatment_plans tp
          ON (tp.consultation_id = c.consultation_id)
          OR (tp.patient_id = a.patient_id AND tp.consultation_id IS NULL AND tp.created_at >= a.created_at - INTERVAL '1 day')
        LEFT JOIN bill_items bi ON bi.treatment_plan_id = tp.treatment_id
        WHERE a.appointment_id = $1
        ORDER BY tp.treatment_id ASC
      `, [appointmentId]),

      db.query(`
        SELECT rx.id as prescription_id,
               rx.appointment_id,
               rx.consultation_id,
               rx.pharmacy_status,
               rx.created_at,
               u.full_name as doctor_name,
               COALESCE(
                 json_agg(
                   json_build_object(
                     'id', pi.id,
                     'medicine_id', pi.medicine_id,
                     'medicine_name', mm.medicine_name,
                     'potency', mm.strength,
                     'dosage', pi.dosage,
                     'frequency', pi.frequency,
                     'route', pi.route,
                     'duration_days', pi.duration_days,
                     'quantity', pi.quantity,
                     'timing', pi.timing,
                     'food_instruction', pi.food_instruction,
                     'special_instructions', pi.special_instructions,
                     'dispense_status', pi.dispense_status,
                     'dispensed_quantity', pi.dispensed_quantity
                   )
                   ORDER BY pi.id ASC
                 ) FILTER (WHERE pi.id IS NOT NULL),
                 '[]'::json
               ) as items
        FROM prescriptions rx
        LEFT JOIN doctors d ON rx.doctor_id = d.doctor_id
        LEFT JOIN users u ON d.user_id = u.user_id
        LEFT JOIN prescription_items pi ON rx.id = pi.prescription_id
        LEFT JOIN medicine_master mm ON pi.medicine_id = mm.id
        WHERE rx.appointment_id = $1
           OR rx.consultation_id IN (SELECT c.consultation_id FROM consultations c WHERE c.appointment_id = $1)
        GROUP BY rx.id, u.full_name
        ORDER BY rx.id ASC
      `, [appointmentId]),

      db.query(`
        SELECT b.bill_id,
               b.bill_number,
               b.bill_type,
               b.amount,
               b.discount_amount,
               b.final_amount,
               b.status,
               b.created_at,
               COALESCE(
                 (SELECT json_agg(
                   json_build_object(
                     'id', bi.id,
                     'charge_type', bi.charge_type,
                     'description', bi.description,
                     'amount', bi.amount,
                     'treatment_plan_id', bi.treatment_plan_id
                   ) ORDER BY bi.id ASC
                 ) FROM bill_items bi WHERE bi.bill_id = b.bill_id),
                 '[]'::json
               ) as items,
               GREATEST(0,
                 COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.bill_id = b.bill_id AND py.status = 'success'), 0) -
                 COALESCE((SELECT SUM(rf.amount) FROM refunds rf WHERE rf.bill_id = b.bill_id), 0)
               ) as net_paid
        FROM bills b
        JOIN appointments a ON a.appointment_id = $1
        WHERE b.patient_id = a.patient_id
          AND b.bill_type != 'consultation'
          AND b.status != 'refunded'
          AND ${visitBillsPredicate}
        ORDER BY b.bill_id ASC
      `, [appointmentId]),

      db.query(`
        SELECT py.payment_id,
               py.bill_id,
               b.bill_number,
               py.amount,
               py.payment_method,
               py.payment_date,
               py.status,
               COALESCE(pu.full_name, pu.username, 'PRO Desk') as cashier_name
        FROM payments py
        JOIN bills b ON py.bill_id = b.bill_id
        JOIN appointments a ON a.appointment_id = $1
        LEFT JOIN users pu ON py.received_by = pu.user_id
        WHERE b.patient_id = a.patient_id
          AND b.bill_type != 'consultation'
          AND b.status != 'refunded'
          AND py.status = 'success'
          AND ${visitBillsPredicate}
        ORDER BY py.payment_date DESC, py.payment_id DESC
      `, [appointmentId]),

      db.query(`
        SELECT consultation_id, chief_complaint, primary_diagnosis_text, secondary_diagnosis_text,
               followup_recommended, followup_recommended_date, followup_instructions
        FROM consultations
        WHERE appointment_id = $1
        ORDER BY consultation_id DESC LIMIT 1
      `, [appointmentId])
    ]);

    const totalAmount = billsRes.rows.reduce((sum, b) => sum + parseFloat(b.final_amount || 0), 0);
    const totalPaid = billsRes.rows.reduce((sum, b) => sum + parseFloat(b.net_paid || 0), 0);
    const balanceDue = Math.max(0, roundMoney(totalAmount - totalPaid));

    return res.json(formatResponse(true, {
      visit: {
        appointment_id: appt.appointment_id,
        token_number: appt.token_number,
        appointment_type: appt.appointment_type,
        appointment_date: appt.appointment_date,
        appointment_time: appt.appointment_time,
        appointment_status: appt.appointment_status,
        doctor_name: appt.doctor_name,
        doctor_specialization: appt.doctor_specialization,
        completed_at: paymentsRes.rows[0]?.payment_date || appt.visit_updated_at || appt.visit_created_at,
        consultation: consultRes.rows[0] || null
      },
      patient: {
        patient_id: appt.patient_id,
        registration_id: appt.registration_id,
        full_name: appt.patient_name,
        age: appt.age,
        gender: appt.gender,
        mobile_number: appt.mobile_number
      },
      treatment_plans: tpRes.rows,
      prescriptions: rxRes.rows,
      bills: billsRes.rows,
      payments: paymentsRes.rows,
      financial_summary: {
        total_amount: roundMoney(totalAmount),
        total_paid: roundMoney(totalPaid),
        balance_due: balanceDue,
        payment_status: billsRes.rows.length > 0 && balanceDue <= 0.01 ? 'paid' : totalPaid > 0 ? 'partial' : 'unpaid'
      }
    }, 'Completed visit record retrieved successfully'));
  } catch (err) {
    console.error('getCompletedVisitRecord error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 2b. Search Patients for PRO (Branch isolated, doctor_notes masked)
async function searchPatients(req, res) {
  try {
    const { search, q, name, patient_id, mobile, limit } = req.query;
    const branchId = (req.user.role === 'super_admin' && !req.query.branch_id) ? null : (req.query.branch_id ? parseInt(req.query.branch_id) : (req.user.branch_id || 1));

    const searchTerm = (search || q || name || '').trim();
    const specificPatientId = patient_id ? parseInt(patient_id) : null;

    let query = `
      SELECT p.patient_id, p.registration_id, p.full_name as patient_name, p.full_name,
             p.mobile_number, p.age, p.gender, p.village, p.patient_type
      FROM patients p
      WHERE 1=1
    `;
    const params = [];

    if (branchId) {
      params.push(branchId);
      query += ` AND p.branch_id = $${params.length}`;
    }

    if (specificPatientId && !isNaN(specificPatientId)) {
      params.push(specificPatientId);
      query += ` AND p.patient_id = $${params.length}`;
    } else if (mobile && mobile.trim()) {
      params.push(`%${escapeLike(mobile.trim())}%`);
      query += ` AND p.mobile_number ILIKE $${params.length}`;
    } else if (searchTerm && searchTerm !== '%') {
      const escTerm = escapeLike(searchTerm);
      const cleanDigits = searchTerm.replace(/\D/g, '');
      const num = parseInt(searchTerm, 10);
      const isValidPatientId = !isNaN(num) && num > 0 && num <= 2147483647 && String(num) === searchTerm;

      const orClauses = [
        `p.full_name ILIKE $${params.length + 1}`,
        `p.mobile_number ILIKE $${params.length + 1}`,
        `p.registration_id ILIKE $${params.length + 1}`,
        `p.village ILIKE $${params.length + 1}`
      ];
      params.push(`%${escTerm}%`);

      if (isValidPatientId) {
        params.push(num);
        orClauses.push(`p.patient_id = $${params.length}`);
      }

      if (cleanDigits && cleanDigits.length <= 6) {
        const paddedReg = `REG-${cleanDigits.padStart(5, '0')}`;
        params.push(`%${paddedReg}%`);
        orClauses.push(`p.registration_id ILIKE $${params.length}`);
      }

      query += ` AND (${orClauses.join(' OR ')})`;
    }

    if (searchTerm && searchTerm !== '%') {
      const exactIdx = params.length + 1;
      params.push(searchTerm);
      const prefixIdx = params.length + 1;
      params.push(`${escapeLike(searchTerm)}%`);

      query += ` ORDER BY 
        CASE 
          WHEN LOWER(p.full_name) = LOWER($${exactIdx}) OR p.mobile_number = $${exactIdx} OR LOWER(p.registration_id) = LOWER($${exactIdx}) THEN 1
          WHEN LOWER(p.full_name) ILIKE $${prefixIdx} OR p.mobile_number ILIKE $${prefixIdx} OR LOWER(p.registration_id) ILIKE $${prefixIdx} THEN 2
          ELSE 3
        END,
        p.patient_id DESC`;
    } else {
      query += ` ORDER BY p.patient_id DESC`;
    }

    query += ` LIMIT $${params.length + 1}`;
    params.push(limit ? parseInt(limit) : 25);

    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'Patients retrieved successfully'));
  } catch (err) {
    console.error('searchPatients error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 3. Patient 360° Overview (Crucial Rule: doctor_notes MASKED from PRO)
async function getPatientOverview(req, res) {
  try {
    const patientId = parseInt(req.params.id);

    const ptRes = await db.query(`SELECT * FROM patients WHERE patient_id = $1`, [patientId]);
    if (ptRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Patient not found'));
    }
    const patient = ptRes.rows[0];
    if (isCrossBranchForbidden(req, patient.branch_id)) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot access patient from another branch'));
    }

    const requestedApptId = req.query.appointment_id ? parseInt(req.query.appointment_id, 10) : null;
    const scope = await buildPatientVisitScope(patientId, isNaN(requestedApptId) ? null : requestedApptId);

    const activeAppt = scope.activeAppt;
    const consultation = scope.currentBucket?.consultation || scope.allConsults[0] || null;
    // Current-visit prescription ONLY (never pulls an older visit's prescription for multi-visit billing prefill)
    const currentPrescription = scope.currentBucket?.prescription || (scope.allAppts.length <= 1 ? (scope.allPrescs[0] || null) : null);

    // Financials & CRM
    const billsRes = { rows: scope.allBills };
    const paymentsRes = await db.query(`
      SELECT p.*,
             COALESCE((SELECT SUM(amount) FROM refunds WHERE payment_id = p.payment_id), 0) as refunded_amount
      FROM payments p
      WHERE p.patient_id = $1
      ORDER BY p.payment_id DESC
    `, [patientId]);
    const refundsRes = await db.query(`
      SELECT r.*,
             p.payment_id as receipt_id,
             b.bill_number,
             u.full_name as refunded_by_name
      FROM refunds r
      JOIN payments p ON r.payment_id = p.payment_id
      JOIN bills b ON r.bill_id = b.bill_id
      JOIN users u ON r.refunded_by = u.user_id
      WHERE r.patient_id = $1
      ORDER BY r.refund_id DESC
    `, [patientId]);
    const duesRes = await db.query(`SELECT id as due_id, patient_id, bill_id, due_amount, status FROM due_patients WHERE patient_id = $1 ORDER BY id DESC`, [patientId]);

    // CRM
    const callsRes = await db.query(`SELECT * FROM call_records WHERE patient_id = $1 ORDER BY call_id DESC`, [patientId]);
    const followupsRes = await db.query(`SELECT * FROM crm_followups WHERE patient_id = $1 ORDER BY id DESC`, [patientId]);
    const renewalsRes = await db.query(`SELECT * FROM renewals WHERE patient_id = $1 ORDER BY id DESC`, [patientId]);
    const packagesRes = { rows: scope.allPackages };
    const tpRes = { rows: scope.allTreatmentPlans };
    const allApptsRes = { rows: scope.allAppts };
    const allConsultsRes = { rows: scope.allConsults };
    const allPrescRes = { rows: scope.allPrescs };

    const overview = {
      patient,
      appointment: activeAppt,
      consultation, // Note: doctor_notes is NOT included here!
      prescription: currentPrescription,
      treatment_plans: tpRes.rows,
      current_visit: scope.currentVisit,
      previous_visits: scope.previousVisits,
      financials: {
        bills: billsRes.rows,
        payments: paymentsRes.rows,
        refunds: refundsRes.rows,
        dues: duesRes.rows
      },
      crm: {
        calls: callsRes.rows,
        followups: followupsRes.rows,
        renewals: renewalsRes.rows,
        packages: packagesRes.rows
      },
      history: {
        appointments: allApptsRes.rows,
        consultations: allConsultsRes.rows,
        prescriptions: allPrescRes.rows,
        treatment_plans: tpRes.rows,
        packages: packagesRes.rows,
        bills: billsRes.rows,
        payments: paymentsRes.rows,
        refunds: refundsRes.rows,
        dues: duesRes.rows
      }
    };

    return res.json(formatResponse(true, overview, 'Patient 360 overview retrieved successfully'));
  } catch (err) {
    console.error('getPatientOverview error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 4. Counselling Module
async function createCounselling(req, res) {
  try {
    const { patient_id, doctor_id, counselling_type, notes, patient_understanding, patient_response, remarks } = req.body;
    if (!patient_id || !counselling_type || !notes || !patient_understanding) {
      return res.status(400).json(formatResponse(false, null, 'patient_id, counselling_type, notes, and patient_understanding are required'));
    }

    const counselledBy = req.user.user_id;
    const result = await db.query(`
      INSERT INTO counselling_records (
        patient_id, doctor_id, counselled_by, counselling_type, notes, patient_understanding, patient_response, remarks, branch_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1)
      RETURNING *
    `, [patient_id, doctor_id || null, counselledBy, counselling_type, notes, patient_understanding, patient_response || null, remarks || null]);

    res.locals.auditEntry = { module: 'PRO Counselling', action: 'Create Counselling Record', recordId: result.rows[0].counselling_id, newValue: result.rows[0] };
    return res.status(201).json(formatResponse(true, result.rows[0], 'Counselling record created successfully'));
  } catch (err) {
    console.error('createCounselling error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getCounsellingHistory(req, res) {
  try {
    const patientId = req.query.patient_id ? parseInt(req.query.patient_id) : null;
    let query = `
      SELECT c.*, p.full_name as patient_name, u.full_name as counselled_by_name
      FROM counselling_records c
      JOIN patients p ON c.patient_id = p.patient_id
      JOIN users u ON c.counselled_by = u.user_id
    `;
    const params = [];
    if (patientId) {
      query += ` WHERE c.patient_id = $1`;
      params.push(patientId);
    }
    query += ` ORDER BY c.counselling_id DESC`;

    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'Counselling records retrieved successfully'));
  } catch (err) {
    console.error('getCounsellingHistory error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 5. Packages / Plans
async function createPackage(req, res) {
  const client = await db.pool.connect();
  try {
    const {
      patient_id,
      doctor_id,
      package_name,
      package_type,
      from_date,
      to_date,
      package_amount,
      discount_amount,
      payment_status,
      remarks,
      prescription_items,
      medicines,
      generate_bill,
      collect_payment,
      amount_paid,
      payment_method
    } = req.body;

    if (!patient_id || !package_name || !package_type || !from_date || package_amount === undefined) {
      return res.status(400).json(formatResponse(false, null, 'patient_id, package_name, package_type, from_date, and package_amount are required'));
    }

    const pid = parseInt(patient_id);
    if (!pid || isNaN(pid)) {
      return res.status(400).json(formatResponse(false, null, 'Valid numeric patient_id is required'));
    }

    const pkgAmt = parseFloat(package_amount);
    if (isNaN(pkgAmt) || pkgAmt < 0) {
      return res.status(400).json(formatResponse(false, null, 'Package amount must be a non-negative number'));
    }

    const discAmt = parseFloat(discount_amount || 0);
    if (isNaN(discAmt) || discAmt < 0) {
      return res.status(400).json(formatResponse(false, null, 'Discount amount must be a non-negative number'));
    }
    if (discAmt > pkgAmt) {
      return res.status(400).json(formatResponse(false, null, 'Discount amount cannot exceed package amount'));
    }

    const finalAmt = pkgAmt - discAmt; // Server-computed!

    let computedToDate = to_date;
    let durationDays = null;
    const parts = from_date.split('-');
    const fromDt = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));

    if (package_type === 'monthly') {
      durationDays = 30;
      fromDt.setDate(fromDt.getDate() + 30);
      computedToDate = formatDateString(fromDt);
    } else if (package_type === 'quarterly') {
      durationDays = 90;
      fromDt.setDate(fromDt.getDate() + 90);
      computedToDate = formatDateString(fromDt);
    } else if (package_type === 'half_yearly') {
      durationDays = 180;
      fromDt.setDate(fromDt.getDate() + 180);
      computedToDate = formatDateString(fromDt);
    } else if (package_type === 'yearly') {
      durationDays = 365;
      fromDt.setDate(fromDt.getDate() + 365);
      computedToDate = formatDateString(fromDt);
    } else if (package_type === 'custom') {
      if (!to_date) {
        return res.status(400).json(formatResponse(false, null, 'to_date is required for custom package_type'));
      }
      computedToDate = to_date;
      const toParts = to_date.split('-');
      const toDt = new Date(parseInt(toParts[0]), parseInt(toParts[1]) - 1, parseInt(toParts[2]));
      durationDays = Math.ceil((toDt - fromDt) / (1000 * 60 * 60 * 24));
    }

    // Prescription validation if provided
    const itemsToProcess = prescription_items || medicines || [];
    if (!Array.isArray(itemsToProcess)) {
      return res.status(400).json(formatResponse(false, null, 'prescription_items must be an array'));
    }

    const validatedItems = [];
    const seenMedIds = new Set();

    for (let i = 0; i < itemsToProcess.length; i++) {
      const item = itemsToProcess[i];
      const medId = parseInt(item.medicine_id || item.id);
      if (!medId || isNaN(medId)) {
        return res.status(400).json(formatResponse(false, null, `Medicine item #${i + 1} has an invalid or missing medicine_id`));
      }

      if (seenMedIds.has(medId)) {
        return res.status(400).json(formatResponse(false, null, `Duplicate medicine (ID ${medId}) detected in prescription items`));
      }
      seenMedIds.add(medId);

      const dur = parseInt(item.duration_days || durationDays || 30);
      if (isNaN(dur) || dur <= 0) {
        return res.status(400).json(formatResponse(false, null, `Duration for medicine #${i + 1} must be a positive number of days`));
      }

      const qty = parseInt(item.quantity);
      if (isNaN(qty) || qty <= 0) {
        return res.status(400).json(formatResponse(false, null, `Quantity for medicine #${i + 1} must be a positive number`));
      }

      const dosage = String(item.dosage || '1 tab').trim();
      const frequency = String(item.frequency || '1 time/day').trim();
      const route = String(item.route || 'oral').trim();

      validatedItems.push({
        medicine_id: medId,
        dosage: dosage || '1 tab',
        frequency: frequency || '1 time/day',
        duration_days: dur,
        quantity: qty,
        route: route || 'oral'
      });
    }

    // Validate medicine existence in medicine_master
    if (validatedItems.length > 0) {
      const medIds = validatedItems.map(it => it.medicine_id);
      const existingMedsRes = await db.query(
        `SELECT id, medicine_name FROM medicine_master WHERE id = ANY($1::int[])`,
        [medIds]
      );
      if (existingMedsRes.rows.length !== medIds.length) {
        const foundIds = new Set(existingMedsRes.rows.map(m => m.id));
        const missing = medIds.filter(id => !foundIds.has(id));
        return res.status(400).json(formatResponse(false, null, `One or more medicines do not exist in catalog: [${missing.join(', ')}]`));
      }
    }

    const createdBy = req.user.user_id;
    const branchId = req.user.branch_id || 1;

    await client.query('BEGIN');

    // Resolve latest appointment & doctor for the patient (used by both billing and prescription)
    let resolvedDoctorId = doctor_id || null;
    let resolvedAppointmentId = null;

    const apptCheck = await client.query(`
      SELECT appointment_id, doctor_id FROM appointments
      WHERE patient_id = $1
      ORDER BY appointment_id DESC LIMIT 1
    `, [pid]);

    if (apptCheck.rows.length > 0) {
      resolvedAppointmentId = apptCheck.rows[0].appointment_id;
      if (!resolvedDoctorId) {
        resolvedDoctorId = apptCheck.rows[0].doctor_id;
      }
    }

    if (!resolvedDoctorId) {
      const docFall = await client.query(`SELECT doctor_id FROM doctors LIMIT 1`);
      if (docFall.rows.length > 0) {
        resolvedDoctorId = docFall.rows[0].doctor_id;
      }
    }

    // 1. Insert package
    const pkgResult = await client.query(`
      INSERT INTO packages (
        patient_id, doctor_id, package_name, package_type, from_date, to_date, duration_days,
        package_amount, discount_amount, final_amount, payment_status, status, remarks, created_by, branch_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'active', $12, $13, $14)
      RETURNING *
    `, [
      pid,
      resolvedDoctorId,
      package_name.trim(),
      package_type,
      from_date,
      computedToDate,
      durationDays,
      pkgAmt,
      discAmt,
      finalAmt,
      payment_status || 'pending',
      remarks ? remarks.trim() : null,
      createdBy,
      branchId
    ]);

    const pkg = pkgResult.rows[0];

    // 2. If prescription items were provided, create linked prescription + items
    let createdPrescription = null;
    let createdItems = [];

    if (validatedItems.length > 0) {
      const prescResult = await client.query(`
        INSERT INTO prescriptions (
          patient_id, doctor_id, appointment_id, package_id, created_by, branch_id, pharmacy_status
        ) VALUES ($1, $2, $3, $4, $5, $6, 'pending')
        RETURNING *
      `, [
        pid,
        resolvedDoctorId,
        resolvedAppointmentId,
        pkg.package_id,
        createdBy,
        branchId
      ]);

      createdPrescription = prescResult.rows[0];

      // Update package with prescription_id
      await client.query(`
        UPDATE packages SET prescription_id = $1 WHERE package_id = $2
      `, [createdPrescription.id, pkg.package_id]);
      pkg.prescription_id = createdPrescription.id;

      // Insert prescription items
      for (const item of validatedItems) {
        const itemResult = await client.query(`
          INSERT INTO prescription_items (
            prescription_id, medicine_id, dosage, quantity, frequency, route, duration_days, dispense_status
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
          RETURNING *
        `, [
          createdPrescription.id,
          item.medicine_id,
          item.dosage,
          item.quantity,
          item.frequency,
          item.route,
          item.duration_days
        ]);
        createdItems.push(itemResult.rows[0]);
      }
    }

    // 3. Inline billing & payment when requested in Enroll Patient in Package
    let createdBill = null;
    let createdPayment = null;
    const shouldGenerateBill = generate_bill === true || generate_bill === 'true' || collect_payment === true || collect_payment === 'true';

    if (shouldGenerateBill) {
      const billNo = 'BILL-PRO-' + Date.now();
      const billRes = await client.query(`
        INSERT INTO bills (
          bill_number, patient_id, doctor_id, bill_type, amount, discount_amount, final_amount,
          created_by, branch_id, package_id, status, appointment_id
        ) VALUES ($1, $2, $3, 'package', $4, $5, $6, $7, $8, $9, 'created'::bill_status, $10)
        RETURNING *
      `, [billNo, pid, resolvedDoctorId, pkgAmt, discAmt, finalAmt, createdBy, branchId, pkg.package_id, resolvedAppointmentId]);

      createdBill = billRes.rows[0];

      await client.query(
        `INSERT INTO bill_items (bill_id, charge_type, description, amount) VALUES ($1, 'package', $2, $3)`,
        [createdBill.bill_id, pkg.package_name, pkgAmt]
      );

      let paidAmt = 0;
      if (collect_payment !== false && collect_payment !== 'false') {
        const requestedPaid = amount_paid !== undefined && amount_paid !== null && amount_paid !== ''
          ? roundMoney(Math.max(0, parseFloat(amount_paid) || 0))
          : finalAmt;
        paidAmt = Math.min(finalAmt, requestedPaid);
      }

      if (paidAmt > 0) {
        const payMethod = String(payment_method || 'cash').trim().toLowerCase();
        const payRes = await client.query(`
          INSERT INTO payments (
            patient_id, bill_id, amount, payment_method, payment_date, received_by, branch_id
          ) VALUES ($1, $2, $3, $4, now(), $5, $6)
          RETURNING *
        `, [pid, createdBill.bill_id, paidAmt, payMethod, createdBy, branchId]);
        createdPayment = payRes.rows[0];

        if (payMethod === 'cash') {
          await client.query(`
            INSERT INTO cash_ledger (branch_id, ledger_date, opening_balance, cash_revenue, cash_expenditure, deposited_amount, closing_balance)
            VALUES ($1, CURRENT_DATE, 0, $2, 0, 0, $2)
            ON CONFLICT (branch_id, ledger_date)
            DO UPDATE SET
              cash_revenue = cash_ledger.cash_revenue + $2,
              closing_balance = cash_ledger.opening_balance + (cash_ledger.cash_revenue + $2) - cash_ledger.cash_expenditure - cash_ledger.deposited_amount
          `, [branchId, paidAmt]);
        }
      }

      const dueAmt = roundMoney(Math.max(0, finalAmt - paidAmt));
      if (dueAmt > 0) {
        await client.query(`
          INSERT INTO due_patients (patient_id, bill_id, due_amount, status, branch_id)
          VALUES ($1, $2, $3, $4, $5)
        `, [pid, createdBill.bill_id, dueAmt, paidAmt > 0 ? 'partially_paid' : 'due', branchId]);
      }

      const nextPkgPayStatus = paidAmt >= finalAmt && finalAmt > 0
        ? 'paid'
        : paidAmt > 0
          ? 'partial'
          : finalAmt === 0
            ? 'paid'
            : 'invoiced';

      await client.query(
        `UPDATE packages SET payment_status = $1, updated_at = now() WHERE package_id = $2`,
        [nextPkgPayStatus, pkg.package_id]
      );
      pkg.payment_status = nextPkgPayStatus;
      pkg.invoice_id = createdBill.bill_id;
      pkg.invoice_number = createdBill.bill_number;
    }

    await client.query('COMMIT');

    pkg.from_date = formatDateString(pkg.from_date);
    pkg.to_date = formatDateString(pkg.to_date);
    pkg.prescription = createdPrescription ? {
      ...createdPrescription,
      items: createdItems
    } : null;
    pkg.bill = createdBill;
    pkg.payment = createdPayment;

    res.locals.auditEntry = { module: 'PRO Packages', action: 'Create Package', recordId: pkg.package_id, newValue: pkg };
    return res.status(201).json(formatResponse(true, pkg, createdBill ? 'Package enrolled and invoice generated successfully' : 'Package created successfully'));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('createPackage error:', err);
    return res.status(500).json(formatResponse(false, null, err.message || 'Internal server error'));
  } finally {
    client.release();
  }
}

let packageCorrectionColsEnsured = false;
async function ensurePackageCorrectionColumns(client = db) {
  if (packageCorrectionColsEnsured) return;
  await client.query(`
    ALTER TABLE packages
      ADD COLUMN IF NOT EXISTS correction_note TEXT,
      ADD COLUMN IF NOT EXISTS correction_status VARCHAR(30),
      ADD COLUMN IF NOT EXISTS correction_noted_by INTEGER,
      ADD COLUMN IF NOT EXISTS correction_noted_at TIMESTAMP,
      ADD COLUMN IF NOT EXISTS correction_resolved_by INTEGER,
      ADD COLUMN IF NOT EXISTS correction_resolved_at TIMESTAMP,
      ADD COLUMN IF NOT EXISTS correction_resolution_note TEXT,
      ADD COLUMN IF NOT EXISTS doctor_rx_updated BOOLEAN DEFAULT false,
      ADD COLUMN IF NOT EXISTS doctor_rx_updated_at TIMESTAMP,
      ADD COLUMN IF NOT EXISTS pro_rx_note_pending BOOLEAN DEFAULT false
  `);
  packageCorrectionColsEnsured = true;
}

async function getPackages(req, res) {
  try {
    await ensurePackageCorrectionColumns(db);
    const patientId = req.query.patient_id ? parseInt(req.query.patient_id) : null;
    const packageId = req.query.package_id ? parseInt(req.query.package_id) : null;
    const status = req.query.status;
    const correctionStatus = req.query.correction_status;

    // Dynamic expired update check
    await db.query(`
      UPDATE packages
      SET status = 'expired'
      WHERE status = 'active' AND to_date < CURRENT_DATE
    `);

    let query = `
      SELECT p.*, pt.full_name as patient_name,
             cu.full_name as correction_noted_by_name,
             ru.full_name as correction_resolved_by_name,
             COALESCE(pr.id, p.prescription_id) as prescription_id,
             COALESCE(pr.pharmacy_status, 'pending') as pharmacy_status,
             b.bill_id as invoice_id,
             b.bill_number as invoice_number,
             b.invoice_date,
             b.bill_subtotal as invoice_subtotal,
             b.bill_discount as invoice_discount,
             b.bill_final_amount as invoice_final_amount,
             COALESCE(b.paid_amount, 0) as invoice_paid_amount,
             b.latest_payment_id,
             b.latest_payment_method,
             COALESCE(b.payments_list, '[]'::json) as payments_list,
             COALESCE(
               (SELECT COUNT(*) FROM prescription_items pi WHERE pi.prescription_id = COALESCE(pr.id, p.prescription_id)),
               0
             ) as items_count,
             COALESCE(
               (
                 SELECT json_agg(json_build_object(
                   'id', pi.id,
                   'medicine_id', pi.medicine_id,
                   'medicine_name', mm.medicine_name,
                   'generic_name', mm.generic_name,
                   'strength', mm.strength,
                   'dosage', pi.dosage,
                   'frequency', pi.frequency,
                   'duration_days', pi.duration_days,
                   'quantity', pi.quantity,
                   'route', pi.route,
                   'dispense_status', pi.dispense_status
                 ) ORDER BY pi.id ASC)
                 FROM prescription_items pi
                 JOIN medicine_master mm ON pi.medicine_id = mm.id
                 WHERE pi.prescription_id = COALESCE(pr.id, p.prescription_id)
               ),
               '[]'::json
             ) as prescription_medicines
      FROM packages p
      JOIN patients pt ON p.patient_id = pt.patient_id
      LEFT JOIN users cu ON p.correction_noted_by = cu.user_id
      LEFT JOIN users ru ON p.correction_resolved_by = ru.user_id
      LEFT JOIN prescriptions pr ON pr.package_id = p.package_id OR p.prescription_id = pr.id
      LEFT JOIN LATERAL (
        SELECT b_sub.bill_id, b_sub.bill_number, b_sub.created_at as invoice_date, b_sub.amount as bill_subtotal,
               b_sub.discount_amount as bill_discount, b_sub.final_amount as bill_final_amount, b_sub.status as bill_status,
               COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.bill_id = b_sub.bill_id AND py.status = 'success'), 0) as paid_amount,
               (SELECT py.payment_id FROM payments py WHERE py.bill_id = b_sub.bill_id AND py.status = 'success' ORDER BY py.payment_id DESC LIMIT 1) as latest_payment_id,
               (SELECT py.payment_method FROM payments py WHERE py.bill_id = b_sub.bill_id AND py.status = 'success' ORDER BY py.payment_id DESC LIMIT 1) as latest_payment_method,
               (SELECT json_agg(json_build_object('payment_id', py.payment_id, 'amount', py.amount, 'payment_method', py.payment_method, 'payment_date', py.payment_date) ORDER BY py.payment_id DESC)
                FROM payments py WHERE py.bill_id = b_sub.bill_id AND py.status = 'success') as payments_list
        FROM bills b_sub
        WHERE b_sub.package_id = p.package_id AND b_sub.status != 'cancelled'
        ORDER BY b_sub.bill_id DESC
        LIMIT 1
      ) b ON true
    `;
    const params = [];
    const conditions = [];

    if (patientId) {
      conditions.push(`p.patient_id = $${params.length + 1}`);
      params.push(patientId);
    }
    if (packageId) {
      conditions.push(`p.package_id = $${params.length + 1}`);
      params.push(packageId);
    }
    if (status) {
      conditions.push(`p.status = $${params.length + 1}`);
      params.push(status);
    }
    if (req.user && req.user.role !== 'super_admin') {
      conditions.push(`p.branch_id = $${params.length + 1}`);
      params.push(req.user.branch_id || 1);
    }
    if (correctionStatus === 'any') {
      conditions.push(`p.correction_status IS NOT NULL`);
    } else if (correctionStatus) {
      conditions.push(`p.correction_status = $${params.length + 1}`);
      params.push(correctionStatus);
    }

    if (conditions.length > 0) {
      query += ` WHERE ` + conditions.join(' AND ');
    }
    query += ` ORDER BY p.package_id DESC`;

    const result = await db.query(query, params);
    const formatted = result.rows.map(r => {
      const billId = r.invoice_id;
      const billTotal = r.invoice_final_amount !== null ? parseFloat(r.invoice_final_amount) : parseFloat(r.final_amount || 0);
      const paidAmt = parseFloat(r.invoice_paid_amount || 0);
      const balanceDue = billId ? Math.max(0, billTotal - paidAmt) : parseFloat(r.final_amount || 0);

      let billingStatus = 'unbilled';
      if (billId) {
        if (paidAmt >= billTotal && billTotal > 0) {
          billingStatus = 'paid';
        } else if (paidAmt > 0) {
          billingStatus = 'partially_paid';
        } else {
          billingStatus = 'invoiced';
        }
      }

      return {
        ...r,
        from_date: formatDateString(r.from_date),
        to_date: formatDateString(r.to_date),
        invoice_date: r.invoice_date ? formatDateString(r.invoice_date) : null,
        items_count: parseInt(r.items_count) || 0,
        package_amount: parseFloat(r.package_amount),
        discount_amount: parseFloat(r.discount_amount || 0),
        final_amount: parseFloat(r.final_amount),
        invoice_id: billId || null,
        invoice_number: r.invoice_number || null,
        invoice_subtotal: r.invoice_subtotal !== null ? parseFloat(r.invoice_subtotal) : null,
        invoice_discount: r.invoice_discount !== null ? parseFloat(r.invoice_discount) : null,
        invoice_final_amount: r.invoice_final_amount !== null ? parseFloat(r.invoice_final_amount) : null,
        paid_amount: paidAmt,
        balance_due: balanceDue,
        billing_status: billingStatus,
        payment_status: billingStatus
      };
    });

    return res.json(formatResponse(true, formatted, 'Packages retrieved successfully'));
  } catch (err) {
    console.error('getPackages error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function updatePackage(req, res) {
  const client = await db.pool.connect();
  try {
    const packageId = parseInt(req.params.id, 10);
    if (!packageId || isNaN(packageId)) {
      client.release();
      return res.status(400).json(formatResponse(false, null, 'Valid package ID is required'));
    }

    const { package_name, remarks, prescription_items, super_admin_note } = req.body;

    // Validate prescription_items if provided
    const validatedItems = [];
    if (Array.isArray(prescription_items)) {
      const seenMedIds = new Set();
      for (let i = 0; i < prescription_items.length; i++) {
        const item = prescription_items[i];
        const medId = parseInt(item.medicine_id, 10);
        if (!medId || isNaN(medId)) {
          client.release();
          return res.status(400).json(formatResponse(false, null, `Invalid medicine_id at item #${i + 1}`));
        }
        if (seenMedIds.has(medId)) {
          client.release();
          return res.status(400).json(formatResponse(false, null, `Duplicate medicine (ID ${medId}) detected in prescription items`));
        }
        seenMedIds.add(medId);

        const dur = parseInt(item.duration_days || 30, 10);
        if (isNaN(dur) || dur <= 0) {
          client.release();
          return res.status(400).json(formatResponse(false, null, `Duration for medicine #${i + 1} must be a positive number of days`));
        }

        const qty = parseInt(item.quantity, 10);
        if (isNaN(qty) || qty <= 0) {
          client.release();
          return res.status(400).json(formatResponse(false, null, `Quantity for medicine #${i + 1} must be a positive number`));
        }

        validatedItems.push({
          medicine_id: medId,
          dosage: String(item.dosage || '1 tab').trim() || '1 tab',
          frequency: String(item.frequency || '1 time/day').trim() || '1 time/day',
          duration_days: dur,
          quantity: qty,
          route: String(item.route || 'oral').trim() || 'oral'
        });
      }

      if (validatedItems.length > 0) {
        const medIds = validatedItems.map(it => it.medicine_id);
        const existingMedsRes = await db.query(
          `SELECT id FROM medicine_master WHERE id = ANY($1::int[])`,
          [medIds]
        );
        if (existingMedsRes.rows.length !== medIds.length) {
          const foundIds = new Set(existingMedsRes.rows.map(m => m.id));
          const missing = medIds.filter(id => !foundIds.has(id));
          client.release();
          return res.status(400).json(formatResponse(false, null, `One or more medicines do not exist in catalog: [${missing.join(', ')}]`));
        }
      }
    }

    await client.query('BEGIN');
    await ensurePackageCorrectionColumns(client);

    const existingRes = await client.query(`SELECT * FROM packages WHERE package_id = $1`, [packageId]);
    if (existingRes.rows.length === 0) {
      await client.query('ROLLBACK');
      client.release();
      return res.status(404).json(formatResponse(false, null, 'Package not found'));
    }
    const existingPkg = existingRes.rows[0];

    const hasName = typeof package_name === 'string' && package_name.trim().length > 0;
    const hasRemarks = remarks !== undefined;
    const trimmedSuperAdminNote = typeof super_admin_note === 'string' ? super_admin_note.trim() : '';
    const hasSuperAdminNote = trimmedSuperAdminNote.length > 0;
    const shouldPromptRxNote = !hasSuperAdminNote && (Boolean(existingPkg.doctor_rx_updated) || Array.isArray(prescription_items));

    const updatedPkgRes = await client.query(`
      UPDATE packages
      SET package_name = CASE WHEN $1::boolean THEN $2 ELSE package_name END,
          remarks = CASE WHEN $3::boolean THEN $4 ELSE remarks END,
          correction_note = CASE WHEN $5::boolean THEN $6 ELSE correction_note END,
          correction_status = CASE WHEN $5::boolean THEN 'open' ELSE correction_status END,
          correction_noted_by = CASE WHEN $5::boolean THEN $7 ELSE correction_noted_by END,
          correction_noted_at = CASE WHEN $5::boolean THEN now() ELSE correction_noted_at END,
          correction_resolved_by = CASE WHEN $5::boolean THEN NULL ELSE correction_resolved_by END,
          correction_resolved_at = CASE WHEN $5::boolean THEN NULL ELSE correction_resolved_at END,
          correction_resolution_note = CASE WHEN $5::boolean THEN NULL ELSE correction_resolution_note END,
          pro_rx_note_pending = CASE WHEN $5::boolean THEN false ELSE $8::boolean END,
          doctor_rx_updated = false,
          updated_at = now()
      WHERE package_id = $9
      RETURNING *
    `, [
      hasName,
      hasName ? package_name.trim() : null,
      hasRemarks,
      hasRemarks ? (remarks ? String(remarks).trim() : null) : null,
      hasSuperAdminNote,
      hasSuperAdminNote ? trimmedSuperAdminNote : null,
      hasSuperAdminNote ? req.user.user_id : null,
      shouldPromptRxNote,
      packageId
    ]);
    const updatedPkg = updatedPkgRes.rows[0];

    if (Array.isArray(prescription_items)) {
      let rxRes = await client.query(
        `SELECT * FROM prescriptions WHERE package_id = $1 OR id = $2 ORDER BY id ASC LIMIT 1`,
        [packageId, existingPkg.prescription_id || -1]
      );
      let prescription = rxRes.rows[0] || null;

      if (!prescription && validatedItems.length > 0) {
        const latestConsultRes = await client.query(`
          SELECT c.doctor_id, c.appointment_id
          FROM consultations c
          WHERE c.patient_id = $1
          ORDER BY c.consultation_id DESC
          LIMIT 1
        `, [existingPkg.patient_id]);
        const resolvedDoctorId = existingPkg.doctor_id || latestConsultRes.rows[0]?.doctor_id || null;
        const resolvedAppointmentId = latestConsultRes.rows[0]?.appointment_id || null;

        const createdRxRes = await client.query(`
          INSERT INTO prescriptions (
            patient_id, doctor_id, appointment_id, package_id, created_by, branch_id, pharmacy_status
          ) VALUES ($1, $2, $3, $4, $5, $6, 'pending')
          RETURNING *
        `, [
          existingPkg.patient_id,
          resolvedDoctorId,
          resolvedAppointmentId,
          packageId,
          req.user.user_id,
          req.user.branch_id || existingPkg.branch_id || 1
        ]);
        prescription = createdRxRes.rows[0];

        await client.query(`UPDATE packages SET prescription_id = $1 WHERE package_id = $2`, [prescription.id, packageId]);
        updatedPkg.prescription_id = prescription.id;
      }

      if (prescription) {
        // Preserve already-dispensed or partially-dispensed items so pharmacy dispense records remain intact
        const lockedRes = await client.query(`
          SELECT * FROM prescription_items
          WHERE prescription_id = $1
            AND (
              COALESCE(dispense_status, 'pending') IN ('dispensed', 'partially_dispensed')
              OR COALESCE(dispensed_quantity, 0) > 0
            )
        `, [prescription.id]);
        const lockedMedIds = new Set(lockedRes.rows.map(r => r.medicine_id));

        await client.query(`
          DELETE FROM prescription_items
          WHERE prescription_id = $1
            AND COALESCE(dispense_status, 'pending') NOT IN ('dispensed', 'partially_dispensed')
            AND COALESCE(dispensed_quantity, 0) = 0
        `, [prescription.id]);

        for (const item of validatedItems) {
          if (lockedMedIds.has(item.medicine_id)) continue;
          await client.query(`
            INSERT INTO prescription_items (
              prescription_id, medicine_id, dosage, quantity, frequency, route, duration_days, dispense_status
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
          `, [
            prescription.id,
            item.medicine_id,
            item.dosage,
            item.quantity,
            item.frequency,
            item.route,
            item.duration_days
          ]);
        }

        const allItemsRes = await client.query(
          `SELECT dispense_status, dispensed_quantity FROM prescription_items WHERE prescription_id = $1`,
          [prescription.id]
        );
        const allItems = allItemsRes.rows;
        if (allItems.length > 0 && prescription.pharmacy_status !== 'cancelled') {
          const fullyDispensedCount = allItems.filter(i => i.dispense_status === 'dispensed').length;
          const anyDispensed = allItems.some(
            i => ['dispensed', 'partially_dispensed'].includes(i.dispense_status) || (parseInt(i.dispensed_quantity, 10) || 0) > 0
          );
          const nextPharmacyStatus = fullyDispensedCount === allItems.length
            ? 'dispensed'
            : anyDispensed
              ? 'partially_dispensed'
              : 'pending';
          await client.query(
            `UPDATE prescriptions SET pharmacy_status = $1 WHERE id = $2`,
            [nextPharmacyStatus, prescription.id]
          );
        }
      }
    }

    await client.query('COMMIT');
    res.locals.auditEntry = {
      module: 'PRO Packages',
      action: 'Edit Package',
      recordId: packageId,
      oldValue: existingPkg,
      newValue: updatedPkg
    };
    return res.json(formatResponse(true, updatedPkg, 'Package updated successfully'));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('updatePackage error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function updatePackageStatus(req, res) {
  try {
    const packageId = parseInt(req.params.id);
    const { status } = req.body;
    if (!['pending','active','completed','expired','cancelled','on_hold'].includes(status)) {
      return res.status(400).json(formatResponse(false, null, 'Invalid package status'));
    }

    const result = await db.query(`
      UPDATE packages SET status = $1, updated_at = now() WHERE package_id = $2 RETURNING *
    `, [status, packageId]);

    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Package not found'));
    }

    res.locals.auditEntry = { module: 'PRO Packages', action: 'Update Package Status', recordId: packageId, newValue: result.rows[0] };
    return res.json(formatResponse(true, result.rows[0], 'Package status updated successfully'));
  } catch (err) {
    console.error('updatePackageStatus error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function reportPackageMistake(req, res) {
  try {
    await ensurePackageCorrectionColumns(db);
    const packageId = parseInt(req.params.id, 10);
    const { correction_note } = req.body;
    if (!packageId || !correction_note || !String(correction_note).trim()) {
      return res.status(400).json(formatResponse(false, null, 'Package ID and correction note are required'));
    }

    const result = await db.query(`
      UPDATE packages
      SET correction_note = $1,
          correction_status = 'open',
          correction_noted_by = $2,
          correction_noted_at = now(),
          correction_resolved_by = NULL,
          correction_resolved_at = NULL,
          correction_resolution_note = NULL,
          pro_rx_note_pending = false,
          updated_at = now()
      WHERE package_id = $3
      RETURNING *
    `, [String(correction_note).trim(), req.user.user_id, packageId]);

    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Package not found'));
    }

    res.locals.auditEntry = { module: 'PRO Packages', action: 'Report Package Mistake', recordId: packageId, newValue: result.rows[0] };
    return res.json(formatResponse(true, result.rows[0], 'Mistake note sent to Super Admin for correction'));
  } catch (err) {
    console.error('reportPackageMistake error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function dismissPackageRxNote(req, res) {
  try {
    await ensurePackageCorrectionColumns(db);
    const packageId = parseInt(req.params.id, 10);
    if (!packageId) {
      return res.status(400).json(formatResponse(false, null, 'Valid package ID is required'));
    }
    const result = await db.query(
      `UPDATE packages SET pro_rx_note_pending = false, updated_at = now() WHERE package_id = $1 RETURNING *`,
      [packageId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Package not found'));
    }
    return res.json(formatResponse(true, result.rows[0], 'Reminder dismissed'));
  } catch (err) {
    console.error('dismissPackageRxNote error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function superAdminFixPackage(req, res) {
  const client = await db.pool.connect();
  try {
    await ensurePackageCorrectionColumns(client);
    const packageId = parseInt(req.params.id, 10);
    if (!packageId) {
      return res.status(400).json(formatResponse(false, null, 'Valid package ID is required'));
    }

    const {
      package_name,
      package_type,
      from_date,
      duration_days,
      package_amount,
      discount_amount,
      payment_id,
      payment_method,
      paid_amount,
      resolution_note
    } = req.body;

    await client.query('BEGIN');

    const pkgRes = await client.query(`SELECT * FROM packages WHERE package_id = $1 FOR UPDATE`, [packageId]);
    if (pkgRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Package not found'));
    }
    const existingPkg = pkgRes.rows[0];

    const nextName = package_name !== undefined && String(package_name).trim() ? String(package_name).trim() : existingPkg.package_name;
    const nextType = package_type || existingPkg.package_type || 'monthly';
    const nextFromDate = from_date || formatDateString(existingPkg.from_date);

    const typeDurations = { monthly: 30, quarterly: 90, half_yearly: 180, yearly: 365 };
    const nextDuration = nextType === 'custom'
      ? (parseInt(duration_days, 10) || existingPkg.duration_days || 30)
      : (typeDurations[nextType] || parseInt(duration_days, 10) || existingPkg.duration_days || 30);

    const fromObj = new Date(nextFromDate);
    if (Number.isNaN(fromObj.getTime())) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Invalid from_date'));
    }
    const toObj = new Date(fromObj.getTime());
    toObj.setDate(toObj.getDate() + nextDuration);
    const nextToDate = toObj.toISOString().split('T')[0];

    const nextPkgAmt = package_amount !== undefined ? parseFloat(package_amount) : parseFloat(existingPkg.package_amount || 0);
    const nextDiscAmt = discount_amount !== undefined ? parseFloat(discount_amount) : parseFloat(existingPkg.discount_amount || 0);
    if (Number.isNaN(nextPkgAmt) || nextPkgAmt < 0 || Number.isNaN(nextDiscAmt) || nextDiscAmt < 0) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Package and discount amounts must be non-negative'));
    }
    const nextFinalAmt = Math.max(0, nextPkgAmt - nextDiscAmt);

    // Update linked active bill (if any)
    const billRes = await client.query(`
      SELECT * FROM bills
      WHERE package_id = $1 AND COALESCE(status::text, '') != 'cancelled'
      ORDER BY bill_id DESC LIMIT 1 FOR UPDATE
    `, [packageId]);

    let linkedBill = billRes.rows[0] || null;
    if (linkedBill) {
      await client.query(`
        UPDATE bills
        SET amount = $1, discount_amount = $2, final_amount = $3, updated_at = now()
        WHERE bill_id = $4
      `, [nextPkgAmt, nextDiscAmt, nextFinalAmt, linkedBill.bill_id]);

      // Fix payment method / paid amount if provided
      if (payment_method !== undefined || paid_amount !== undefined) {
        let targetPaymentId = payment_id ? parseInt(payment_id, 10) : null;
        if (!targetPaymentId) {
          const lastPayRes = await client.query(`
            SELECT payment_id FROM payments
            WHERE bill_id = $1 AND status = 'success'
            ORDER BY payment_id DESC LIMIT 1
          `, [linkedBill.bill_id]);
          targetPaymentId = lastPayRes.rows[0]?.payment_id || null;
        }

        if (targetPaymentId) {
          const cleanMethod = payment_method ? String(payment_method).trim().toLowerCase() : null;
          const cleanPaid = paid_amount !== undefined && paid_amount !== '' && paid_amount !== null
            ? Math.max(0, parseFloat(paid_amount))
            : null;
          await client.query(`
            UPDATE payments
            SET payment_method = COALESCE($1, payment_method),
                amount = COALESCE($2, amount)
            WHERE payment_id = $3 AND bill_id = $4
          `, [cleanMethod, cleanPaid, targetPaymentId, linkedBill.bill_id]);
        }
      }
    }

    // Recompute net paid & due balance
    let netPaid = 0;
    if (linkedBill) {
      const paidAgg = await client.query(`
        SELECT GREATEST(0,
          COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = $1 AND status = 'success'), 0) -
          COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = $1), 0)
        ) as net_paid
      `, [linkedBill.bill_id]);
      netPaid = parseFloat(paidAgg.rows[0]?.net_paid || 0);

      const newDue = Math.max(0, nextFinalAmt - netPaid);
      const dueRes = await client.query(`SELECT id FROM due_patients WHERE bill_id = $1 ORDER BY id DESC LIMIT 1`, [linkedBill.bill_id]);
      if (newDue > 0.01) {
        if (dueRes.rows.length > 0) {
          await client.query(`UPDATE due_patients SET due_amount = $1, status = 'pending' WHERE bill_id = $2`, [newDue, linkedBill.bill_id]);
        } else {
          await client.query(`
            INSERT INTO due_patients (patient_id, bill_id, due_amount, status, branch_id)
            VALUES ($1, $2, $3, 'pending', $4)
          `, [existingPkg.patient_id, linkedBill.bill_id, newDue, existingPkg.branch_id]);
        }
      } else if (dueRes.rows.length > 0) {
        await client.query(`UPDATE due_patients SET due_amount = 0, status = 'paid' WHERE bill_id = $1`, [linkedBill.bill_id]);
      }
    }

    const nextPayStatus = linkedBill
      ? (netPaid >= nextFinalAmt && nextFinalAmt >= 0 ? 'paid' : (netPaid > 0 ? 'partially_paid' : 'unpaid'))
      : existingPkg.payment_status;

    const updatedPkg = await client.query(`
      UPDATE packages
      SET package_name = $1,
          package_type = $2,
          from_date = $3,
          to_date = $4,
          duration_days = $5,
          package_amount = $6,
          discount_amount = $7,
          final_amount = $8,
          payment_status = $9,
          correction_status = CASE WHEN correction_status IS NOT NULL THEN 'resolved' ELSE correction_status END,
          correction_resolved_by = $10,
          correction_resolved_at = now(),
          correction_resolution_note = COALESCE($11, correction_resolution_note),
          pro_rx_note_pending = false,
          updated_at = now()
      WHERE package_id = $12
      RETURNING *
    `, [
      nextName, nextType, nextFromDate, nextToDate, nextDuration,
      nextPkgAmt, nextDiscAmt, nextFinalAmt, nextPayStatus,
      req.user.user_id, resolution_note ? String(resolution_note).trim() : null, packageId
    ]);

    await client.query('COMMIT');
    res.locals.auditEntry = {
      module: 'Super Admin Package Corrections',
      action: 'Fix Package Enrollment',
      recordId: packageId,
      oldValue: existingPkg,
      newValue: updatedPkg.rows[0]
    };
    return res.json(formatResponse(true, updatedPkg.rows[0], 'Package enrollment corrected successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('superAdminFixPackage error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

// 6. Prescription Review & Modification Audit Flow
async function getPrescriptionDetails(req, res) {
  try {
    const prescriptionId = parseInt(req.params.id);
    if (!prescriptionId) {
      return res.status(400).json(formatResponse(false, null, 'Valid prescription ID is required'));
    }

    const prescRes = await db.query(`
      SELECT pr.*, p.full_name as patient_name, p.mobile_number as patient_mobile,
             COALESCE(u.full_name, 'Doctor') as doctor_name, d.specialization as doctor_specialization
      FROM prescriptions pr
      LEFT JOIN patients p ON pr.patient_id = p.patient_id
      LEFT JOIN doctors d ON pr.doctor_id = d.doctor_id
      LEFT JOIN users u ON d.user_id = u.user_id
      WHERE pr.id = $1
    `, [prescriptionId]);

    if (prescRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Prescription not found'));
    }

    const itemsRes = await db.query(`
      SELECT pi.*, mm.medicine_name, mm.generic_name, mm.strength, mm.medicine_type as dosage_form, mm.medicine_type, mm.category
      FROM prescription_items pi
      LEFT JOIN medicine_master mm ON pi.medicine_id = mm.id
      WHERE pi.prescription_id = $1
      ORDER BY pi.id ASC
    `, [prescriptionId]);

    return res.json(formatResponse(true, { prescription: prescRes.rows[0], items: itemsRes.rows }, 'Prescription details retrieved successfully'));
  } catch (err) {
    console.error('getPrescriptionDetails error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function modifyPrescriptionItem(req, res) {
  const client = await db.pool.connect();
  try {
    const itemId = parseInt(req.params.item_id);
    if (!itemId) {
      return res.status(400).json(formatResponse(false, null, 'Invalid prescription item ID'));
    }

    const { field_changed, modified_value, reason } = req.body;
    if (!field_changed || modified_value === undefined || modified_value === null || !reason) {
      return res.status(400).json(formatResponse(false, null, 'field_changed, modified_value, and reason are required'));
    }

    await client.query('BEGIN');
    const itemRes = await client.query(`SELECT * FROM prescription_items WHERE id = $1`, [itemId]);
    if (itemRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Prescription item not found'));
    }

    const item = itemRes.rows[0];

    // Check parent prescription status
    const prescRes = await client.query(`SELECT * FROM prescriptions WHERE id = $1`, [item.prescription_id]);
    if (prescRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Parent prescription not found'));
    }

    const rx = prescRes.rows[0];
    const currentStatus = (rx.pharmacy_status || '').toLowerCase();
    if (['dispensed', 'completed', 'cancelled'].includes(currentStatus)) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, `Prescription is already ${currentStatus} and cannot be modified`));
    }

    const origVal = (field_changed === 'duration' || field_changed === 'duration_days')
      ? String(item.duration_days || 5)
      : (item[field_changed] !== undefined ? String(item[field_changed]) : String(item.quantity || 1));

    const userId = req.user.user_id;
    const role = req.user.role;

    const isOperational = ['duration', 'duration_days', 'quantity'].includes(field_changed);
    const modStatus = isOperational ? 'applied' : 'pending_doctor_confirmation';
    let newQty = item.quantity;
    let newDays = item.duration_days || 5;

    if (isOperational) {
      if (field_changed === 'duration' || field_changed === 'duration_days') {
        newDays = parseInt(modified_value);
        if (isNaN(newDays) || newDays <= 0 || newDays > 365) {
          await client.query('ROLLBACK');
          return res.status(400).json(formatResponse(false, null, 'Supply duration must be a valid number of days between 1 and 365'));
        }

        // Calculate daily multiplier from frequency (e.g. "1 time/day" -> 1, "2 times/day" -> 2, "1-0-1" -> 2)
        let dailyFreq = 1;
        if (item.frequency) {
          const match = item.frequency.match(/\d+/g);
          if (match) {
            dailyFreq = match.reduce((sum, n) => sum + parseInt(n), 0) || 1;
          }
        }
        newQty = dailyFreq * newDays;

        await client.query(`
          UPDATE prescription_items
          SET duration_days = $1, quantity = $2
          WHERE id = $3
        `, [newDays, newQty, itemId]);
      } else if (field_changed === 'quantity') {
        newQty = parseInt(modified_value);
        if (isNaN(newQty) || newQty <= 0 || newQty > 1000) {
          await client.query('ROLLBACK');
          return res.status(400).json(formatResponse(false, null, 'Supply quantity must be a positive number'));
        }
        await client.query(`UPDATE prescription_items SET quantity = $1 WHERE id = $2`, [newQty, itemId]);
      }
    }

    const modRes = await client.query(`
      INSERT INTO prescription_modifications (
        prescription_item_id, field_changed, original_value, modified_value,
        modified_by, modifier_role, reason, status, branch_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING *
    `, [itemId, field_changed, origVal, String(modified_value), userId, role, reason, modStatus, rx.branch_id || 1]);

    const updatedItemRes = await client.query(`
      SELECT pi.*, mm.medicine_name, mm.generic_name, mm.strength, mm.medicine_type as dosage_form, mm.medicine_type
      FROM prescription_items pi
      LEFT JOIN medicine_master mm ON pi.medicine_id = mm.id
      WHERE pi.id = $1
    `, [itemId]);

    await client.query('COMMIT');
    res.locals.auditEntry = { module: 'PRO Prescription Modification', action: 'Modify Item', recordId: modRes.rows[0].id, newValue: modRes.rows[0] };
    return res.status(201).json(formatResponse(true, {
      ...modRes.rows[0],
      modification: modRes.rows[0],
      updated_item: updatedItemRes.rows[0],
      calculated_quantity: newQty,
      duration_days: newDays
    }, isOperational ? 'Prescription item modified and operational supply updated successfully' : 'Prescription modification submitted for Doctor confirmation'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('modifyPrescriptionItem error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getPrescriptionItemModifications(req, res) {
  try {
    const itemId = parseInt(req.params.item_id);
    const result = await db.query(`
      SELECT pm.*, u.full_name as modified_by_name, doc_u.full_name as doctor_decision_by_name
      FROM prescription_modifications pm
      JOIN users u ON pm.modified_by = u.user_id
      LEFT JOIN users doc_u ON pm.doctor_decision_by = doc_u.user_id
      WHERE pm.prescription_item_id = $1
      ORDER BY pm.id DESC
    `, [itemId]);

    return res.json(formatResponse(true, result.rows, 'Prescription modifications audit trail retrieved successfully'));
  } catch (err) {
    console.error('getPrescriptionItemModifications error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 7. Billing
async function createBill(req, res) {
  const client = await db.pool.connect();
  try {
    const { patient_id, doctor_id, bill_type, items, discount_amount, package_id, coupon_code, coupon_id, treatment_plan_ids, appointment_id } = req.body;

    if (!patient_id || !bill_type) {
      return res.status(400).json(formatResponse(false, null, 'patient_id, bill_type, and items array are required'));
    }

    if (bill_type === 'consultation') {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Consultation fee billing is handled by Receptionist only'));
    }

    await client.query('BEGIN');

    const ptBranchRes = await client.query(`SELECT patient_id, branch_id FROM patients WHERE patient_id = $1`, [patient_id]);
    if (ptBranchRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Patient not found'));
    }
    if (isCrossBranchForbidden(req, ptBranchRes.rows[0].branch_id)) {
      await client.query('ROLLBACK');
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot create bill for patient from another branch'));
    }

    // ── TREATMENT PLAN CONSOLIDATION ──────────────────────────────────────
    let planRows = [];

    // Detect whether the new columns exist on this DB (production may not be migrated yet)
    const colCheck = await client.query(`
      SELECT
        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'treatment_plans' AND column_name = 'billing_status')    AS has_billing_status,
        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'treatment_plans' AND column_name = 'billed_in_bill_id') AS has_billed_in_bill_id,
        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'bill_items'      AND column_name = 'treatment_plan_id')  AS has_treatment_plan_id,
        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'bill_items'      AND column_name = 'rx_item_id')         AS has_rx_item_id
    `);
    const hasBillingStatus   = colCheck.rows[0].has_billing_status;
    const hasBilledInBillId  = colCheck.rows[0].has_billed_in_bill_id;
    const hasTreatmentPlanId = colCheck.rows[0].has_treatment_plan_id;
    const hasRxItemId        = colCheck.rows[0].has_rx_item_id;

    // Collect treatment_plan_ids passed at top level OR attached to individual items[]
    const combinedPlanIds = new Set(
      (Array.isArray(treatment_plan_ids) ? treatment_plan_ids : [])
        .map(id => parseInt(id, 10))
        .filter(id => !isNaN(id) && id > 0)
    );
    if (Array.isArray(items)) {
      items.forEach(it => {
        const tpId = parseInt(it?.treatment_plan_id, 10);
        if (!isNaN(tpId) && tpId > 0) combinedPlanIds.add(tpId);
      });
    }

    if (combinedPlanIds.size > 0) {
      const cleanIds = Array.from(combinedPlanIds);

      // Build SELECT dynamically — only request billing_status if column exists
      const selectCols = hasBillingStatus
        ? 'treatment_id, patient_id, treatment_name, treatment_type, billing_status'
        : 'treatment_id, patient_id, treatment_name, treatment_type';

      const planRes = await client.query(
        `SELECT ${selectCols} FROM treatment_plans WHERE treatment_id = ANY($1::int[]) FOR UPDATE`,
        [cleanIds]
      );

      if (planRes.rows.length !== cleanIds.length) {
        await client.query('ROLLBACK');
        return res.status(404).json(formatResponse(false, null, 'One or more treatment plan IDs not found'));
      }

      for (const plan of planRes.rows) {
        if (parseInt(plan.patient_id, 10) !== parseInt(patient_id, 10)) {
          await client.query('ROLLBACK');
          return res.status(400).json(formatResponse(false, null, `Treatment plan "${plan.treatment_name}" does not belong to patient #${patient_id}`));
        }
        // Duplicate-billing check — only possible if column exists
        if (hasBillingStatus && plan.billing_status === 'billed') {
          await client.query('ROLLBACK');
          return res.status(409).json(formatResponse(false, null, `Treatment plan "${plan.treatment_name}" has already been billed. Duplicate billing is not allowed.`));
        }
      }

      planRows = planRes.rows;
    }

    // Duplicate-billing guard for prescription items (rx_item_id)
    if (hasRxItemId && Array.isArray(items) && items.length > 0) {
      const rxItemIds = [...new Set(items.map(it => parseInt(it?.rx_item_id, 10)).filter(id => !isNaN(id) && id > 0))];
      if (rxItemIds.length > 0) {
        const dupRxRes = await client.query(
          `SELECT bi.rx_item_id, b.bill_number, mm.medicine_name
           FROM bill_items bi
           JOIN bills b ON bi.bill_id = b.bill_id
           LEFT JOIN prescription_items pi ON bi.rx_item_id = pi.id
           LEFT JOIN medicine_master mm ON pi.medicine_id = mm.id
           WHERE bi.rx_item_id = ANY($1::int[])
             AND COALESCE(b.status::text, '') NOT IN ('cancelled', 'refunded')
           LIMIT 1`,
          [rxItemIds]
        );
        if (dupRxRes.rows.length > 0) {
          const dup = dupRxRes.rows[0];
          await client.query('ROLLBACK');
          return res.status(409).json(
            formatResponse(false, null, `Prescription item "${dup.medicine_name || `#${dup.rx_item_id}`}" has already been billed in Invoice #${dup.bill_number}. Duplicate billing is not allowed.`)
          );
        }
      }
    }

    // ── PACKAGE VALIDATION & AUTHORITATIVE PRICING ────────────────────────
    let packageRow = null;
    if (package_id || bill_type === 'package') {
      const cleanPkgId = package_id ? parseInt(package_id, 10) : null;
      if (cleanPkgId) {
        if (isNaN(cleanPkgId) || cleanPkgId <= 0) {
          await client.query('ROLLBACK');
          return res.status(400).json(formatResponse(false, null, 'package_id must be a valid positive integer'));
        }

        const pkgRes = await client.query(
          `SELECT p.*, pt.full_name as patient_name FROM packages p JOIN patients pt ON p.patient_id = pt.patient_id WHERE p.package_id = $1 FOR UPDATE`,
          [cleanPkgId]
        );

        if (pkgRes.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(404).json(formatResponse(false, null, 'Package not found'));
        }

        packageRow = pkgRes.rows[0];

        if (parseInt(packageRow.patient_id, 10) !== parseInt(patient_id, 10)) {
          await client.query('ROLLBACK');
          return res.status(400).json(formatResponse(false, null, `Package "${packageRow.package_name}" belongs to Patient #${packageRow.patient_id} and cannot be billed to Patient #${patient_id}`));
        }

        const currentBranchId = req.user.branch_id || 1;
        if (req.user.role !== 'super_admin' && packageRow.branch_id !== currentBranchId) {
          await client.query('ROLLBACK');
          return res.status(403).json(formatResponse(false, null, 'Unauthorized: Package belongs to a different clinic branch'));
        }

        if (packageRow.status === 'cancelled') {
          await client.query('ROLLBACK');
          return res.status(400).json(formatResponse(false, null, 'Cannot create invoice for a cancelled package'));
        }

        // Duplicate Invoice Guard: Check if package already has an active bill
        const existingBillRes = await client.query(
          `SELECT bill_id, bill_number, final_amount, status FROM bills WHERE package_id = $1 AND status != 'cancelled' LIMIT 1`,
          [cleanPkgId]
        );

        if (existingBillRes.rows.length > 0) {
          await client.query('ROLLBACK');
          const exBill = existingBillRes.rows[0];
          return res.status(409).json(formatResponse(false, { existing_bill: exBill }, `Invoice already exists for this package (Bill #${exBill.bill_number}). Duplicate billing is not allowed.`));
        }
      }
    }

    const manualItems = Array.isArray(items) ? items : [];

    if (!packageRow && planRows.length === 0 && manualItems.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Either treatment_plan_ids, package_id, or items array are required'));
    }

    // ── BUILD ITEMS LIST & SUBTOTAL ───────────────────────────────────────
    let subtotal = 0;
    let discAmt = packageRow ? roundMoney(packageRow.discount_amount || 0) : roundMoney(discount_amount || 0);
    const allItems = [];

    if (packageRow) {
      // Authoritative pricing from packages table
      subtotal = roundMoney(packageRow.package_amount);
      discAmt = roundMoney(packageRow.discount_amount || 0);

      // Package line item only (prescriptions medicines are included in the package and NOT billed separately)
      allItems.push({
        charge_type: 'Package',
        description: packageRow.package_name,
        amount: subtotal,
        treatment_plan_id: null
      });
    } else if (planRows.length > 0 && manualItems.length > 0) {
      planRows.forEach((plan, idx) => {
        const itemForPlan = manualItems.find(it => parseInt(it.treatment_plan_id, 10) === plan.treatment_id)
          || manualItems[idx]
          || {};
        const price = roundMoney(Math.max(0, parseFloat(itemForPlan.unit_price || itemForPlan.amount || 0)));
        subtotal = safeAdd(subtotal, price);
        allItems.push({
          charge_type: plan.treatment_type || itemForPlan.charge_type || 'homeopathy',
          description: plan.treatment_name,
          amount: price,
          treatment_plan_id: hasTreatmentPlanId ? plan.treatment_id : null
        });
      });
      manualItems
        .filter(it => !it.treatment_plan_id || !planRows.find(p => p.treatment_id === parseInt(it.treatment_plan_id, 10)))
        .forEach(it => {
          const price = safeMultiply(it.unit_price || it.amount || 0, it.quantity || 1);
          subtotal = safeAdd(subtotal, price);
          allItems.push({
            charge_type: it.charge_type || 'Service',
            description: it.description || it.item_name || 'Service',
            amount: price,
            treatment_plan_id: null,
            rx_item_id: it.rx_item_id ? parseInt(it.rx_item_id, 10) : null
          });
        });
    } else if (planRows.length > 0) {
      planRows.forEach(plan => {
        allItems.push({ charge_type: plan.treatment_type || 'homeopathy', description: plan.treatment_name, amount: 0, treatment_plan_id: hasTreatmentPlanId ? plan.treatment_id : null, rx_item_id: null });
      });
    } else {
      for (const it of manualItems) {
        const price = safeMultiply(it.unit_price || it.amount || 0, it.quantity || 1);
        subtotal = safeAdd(subtotal, price);
        allItems.push({
          charge_type: it.charge_type || it.item_name || 'Service',
          description: it.description || it.item_name || 'Service Item',
          amount: price,
          treatment_plan_id: null,
          rx_item_id: it.rx_item_id ? parseInt(it.rx_item_id, 10) : null
        });
      }
    }

    subtotal = roundMoney(subtotal);

    // ── COUPON VALIDATION ─────────────────────────────────────────────────
    let resolvedCoupon = null;

    if (coupon_code || coupon_id) {
      const cRes = await client.query(
        `SELECT * FROM coupons WHERE (id = $1 OR LOWER(coupon_code) = LOWER($2)) FOR UPDATE`,
        [coupon_id ? parseInt(coupon_id, 10) : -1, coupon_code ? String(coupon_code).trim() : '']
      );

      if (cRes.rows.length === 0) { await client.query('ROLLBACK'); return res.status(404).json(formatResponse(false, null, 'Referral coupon not found')); }
      resolvedCoupon = cRes.rows[0];

      if (parseInt(resolvedCoupon.referring_patient_id, 10) !== parseInt(patient_id, 10)) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, `This referral coupon belongs to Patient #${resolvedCoupon.referring_patient_id} and cannot be used for Patient #${patient_id}`));
      }
      if (resolvedCoupon.status === 'redeemed') { await client.query('ROLLBACK'); return res.status(400).json(formatResponse(false, null, 'This referral coupon has already been redeemed')); }
      if (resolvedCoupon.status !== 'active') { await client.query('ROLLBACK'); return res.status(400).json(formatResponse(false, null, `Cannot redeem coupon with status "${resolvedCoupon.status}"`)); }

      const vFrom = resolvedCoupon.valid_from instanceof Date ? resolvedCoupon.valid_from.toISOString().split('T')[0] : String(resolvedCoupon.valid_from).split('T')[0];
      const vUntil = resolvedCoupon.valid_until instanceof Date ? resolvedCoupon.valid_until.toISOString().split('T')[0] : String(resolvedCoupon.valid_until).split('T')[0];
      const today = new Date().toISOString().split('T')[0];

      if (vFrom > today) { await client.query('ROLLBACK'); return res.status(400).json(formatResponse(false, null, `Coupon not valid until ${vFrom}`)); }
      if (vUntil < today) {
        await client.query(`UPDATE coupons SET status = 'expired' WHERE id = $1`, [resolvedCoupon.id]);
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, `Coupon expired on ${vUntil}`));
      }

      const dv = parseFloat(resolvedCoupon.discount_value);
      let calc = resolvedCoupon.discount_type === 'percentage' ? (subtotal * dv) / 100 : dv;
      if (resolvedCoupon.max_discount_limit && parseFloat(resolvedCoupon.max_discount_limit) > 0) {
        calc = Math.min(calc, parseFloat(resolvedCoupon.max_discount_limit));
      }
      discAmt = roundMoney(Math.min(calc, subtotal));
    }

    discAmt = roundMoney(Math.min(discAmt, subtotal));
    const totalAmount = Math.max(0, safeSubtract(subtotal, discAmt));
    const billNo = 'BILL-PRO-' + Date.now();
    const createdBy = req.user.user_id;
    const docIdToUse = doctor_id ? parseInt(doctor_id) : (packageRow && packageRow.doctor_id ? packageRow.doctor_id : null);
    const branchId = req.user.branch_id || (packageRow ? packageRow.branch_id : 1);
    const finalBillType = packageRow ? 'package' : bill_type;

    // Resolve visit appointment_id cleanly so new bills are explicitly scoped to their visit
    let resolvedApptId = appointment_id ? parseInt(appointment_id, 10) : null;
    if (resolvedApptId && !isNaN(resolvedApptId)) {
      const apChk = await client.query(`SELECT appointment_id FROM appointments WHERE appointment_id = $1 AND patient_id = $2`, [resolvedApptId, patient_id]);
      if (apChk.rows.length === 0) resolvedApptId = null;
    } else {
      resolvedApptId = null;
    }
    if (!resolvedApptId && planRows.length > 0) {
      const planApptRes = await client.query(
        `SELECT c.appointment_id FROM treatment_plans tp JOIN consultations c ON tp.consultation_id = c.consultation_id WHERE tp.treatment_id = $1 LIMIT 1`,
        [planRows[0].treatment_id]
      );
      if (planApptRes.rows[0]?.appointment_id) resolvedApptId = planApptRes.rows[0].appointment_id;
    }
    if (!resolvedApptId) {
      const activeApptRes = await client.query(`
        SELECT appointment_id FROM appointments
        WHERE patient_id = $1
        ORDER BY
          CASE
            WHEN status IN ('doctor_completed', 'pro_pending') THEN 1
            WHEN status = 'pro_completed' THEN 2
            WHEN status = 'completed' THEN 3
            ELSE 4
          END ASC,
          appointment_id DESC LIMIT 1
      `, [patient_id]);
      if (activeApptRes.rows[0]?.appointment_id) resolvedApptId = activeApptRes.rows[0].appointment_id;
    }

    const billRes = await client.query(`
      INSERT INTO bills (bill_number, patient_id, doctor_id, bill_type, amount, discount_amount, final_amount, created_by, branch_id, package_id, status, coupon_id, appointment_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'created'::bill_status, $11, $12)
      RETURNING *
    `, [billNo, patient_id, docIdToUse, finalBillType, subtotal, discAmt, totalAmount, createdBy, branchId, packageRow ? packageRow.package_id : (package_id || null), resolvedCoupon ? resolvedCoupon.id : null, resolvedApptId]);

    const bill = billRes.rows[0];
    bill.subtotal = subtotal;
    bill.total_amount = totalAmount;
    bill.paid_amount = 0;
    bill.balance_due = totalAmount;
    bill.payment_status = 'unpaid';
    if (resolvedCoupon) { bill.coupon_code = resolvedCoupon.coupon_code; bill.coupon_id = resolvedCoupon.id; bill.discount_amount = discAmt; }

    if (packageRow) {
      await client.query(`
        UPDATE packages 
        SET payment_status = 'invoiced', updated_at = now() 
        WHERE package_id = $1
      `, [packageRow.package_id]);
    }

    // ── INSERT BILL ITEMS ─────────────────────────────────────────────────
    for (const item of allItems) {
      if (hasTreatmentPlanId && hasRxItemId) {
        await client.query(
          `INSERT INTO bill_items (bill_id, charge_type, description, amount, treatment_plan_id, rx_item_id) VALUES ($1, $2, $3, $4, $5, $6)`,
          [bill.bill_id, item.charge_type, item.description, item.amount, item.treatment_plan_id || null, item.rx_item_id || null]
        );
      } else if (hasTreatmentPlanId) {
        await client.query(
          `INSERT INTO bill_items (bill_id, charge_type, description, amount, treatment_plan_id) VALUES ($1, $2, $3, $4, $5)`,
          [bill.bill_id, item.charge_type, item.description, item.amount, item.treatment_plan_id || null]
        );
      } else {
        // Production DB not yet migrated — insert without treatment_plan_id
        await client.query(
          `INSERT INTO bill_items (bill_id, charge_type, description, amount) VALUES ($1, $2, $3, $4)`,
          [bill.bill_id, item.charge_type, item.description, item.amount]
        );
      }
    }

    // ── MARK TREATMENT PLANS AS BILLED ───────────────────────────────────
    if (planRows.length > 0) {
      const planIds = planRows.map(p => p.treatment_id);
      if (hasBillingStatus && hasBilledInBillId) {
        await client.query(
          `UPDATE treatment_plans SET billing_status = 'billed', billed_in_bill_id = $1, updated_at = now() WHERE treatment_id = ANY($2::int[])`,
          [bill.bill_id, planIds]
        );
      }
      // If columns don't exist yet, skip silently — migration will add them later
    }

    // ── COUPON REDEMPTION ─────────────────────────────────────────────────
    if (resolvedCoupon) {
      await client.query(`UPDATE coupons SET status = 'redeemed', updated_by = $1, updated_at = now() WHERE id = $2`, [createdBy, resolvedCoupon.id]);
      await client.query(
        `INSERT INTO coupon_redemptions (coupon_id, patient_id, bill_id, bill_amount, discount_amount, final_payable, redeemed_by, remarks)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [resolvedCoupon.id, patient_id, bill.bill_id, subtotal, discAmt, totalAmount, createdBy, `Redeemed in PRO Billing (Bill: ${billNo})`]
      );
    }

    await client.query('COMMIT');
    res.locals.auditEntry = { module: 'PRO Billing', action: 'Create Bill', recordId: bill.bill_id, newValue: bill };
    const msg = resolvedCoupon
      ? `Bill created and coupon ${resolvedCoupon.coupon_code} redeemed successfully`
      : planRows.length > 1
        ? `Consolidated bill created with ${planRows.length} treatment plans`
        : 'Bill created successfully';
    return res.status(201).json(formatResponse(true, bill, msg));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('createBill error:', err.stack || err);
    if (err.code === '23505') {
      return res.status(409).json(formatResponse(false, null, 'Duplicate record: an invoice with this identifier already exists'));
    }
    if (err.code === '23503') {
      return res.status(400).json(formatResponse(false, null, `Referenced record invalid: ${err.detail || err.message}`));
    }
    if (err.code === '23502') {
      return res.status(400).json(formatResponse(false, null, `Missing required field: ${err.column || err.message}`));
    }
    return res.status(500).json(formatResponse(false, null, err.message || 'Internal server error'));
  } finally {
    client.release();
  }
}

// Get treatment plans for a patient available for billing (consolidated multi-select)
async function getTreatmentPlansForBilling(req, res) {
  try {
    const patientId = parseInt(req.params.id);
    if (!patientId || isNaN(patientId)) {
      return res.status(400).json(formatResponse(false, null, 'Valid patient ID is required'));
    }

    // Detect schema columns
    const colCheck = await db.query(`
      SELECT
        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'treatment_plans' AND column_name = 'billing_status')    AS has_billing_status,
        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'treatment_plans' AND column_name = 'billed_in_bill_id') AS has_billed_in_bill_id
    `);
    const hasBillingStatus  = colCheck.rows[0].has_billing_status;
    const hasBilledInBillId = colCheck.rows[0].has_billed_in_bill_id;

    const extraCols = [
      hasBillingStatus  ? 'tp.billing_status'    : `'awaiting_billing' AS billing_status`,
      hasBilledInBillId ? 'tp.billed_in_bill_id' : `NULL AS billed_in_bill_id`
    ].join(', ');

    const orderBy = hasBillingStatus ? 'tp.billing_status ASC, tp.treatment_id DESC' : 'tp.treatment_id DESC';
    const requestedApptId = req.query.appointment_id ? parseInt(req.query.appointment_id, 10) : null;
    const params = [patientId];
    let apptFilter = '';
    if (requestedApptId && !isNaN(requestedApptId)) {
      params.push(requestedApptId);
      apptFilter = ` AND c.appointment_id = $${params.length}`;
    }

    const result = await db.query(`
      SELECT
        tp.treatment_id, tp.treatment_name, tp.treatment_type,
        tp.duration, tp.duration_unit, tp.start_date, tp.end_date,
        tp.status, ${extraCols}, tp.doctor_id,
        tp.consultation_id, c.appointment_id, a.appointment_date,
        b.bill_number as billed_in_bill_number,
        u.full_name as doctor_name, tp.instructions, tp.created_at
      FROM treatment_plans tp
      LEFT JOIN consultations c ON tp.consultation_id = c.consultation_id
      LEFT JOIN appointments a ON c.appointment_id = a.appointment_id
      LEFT JOIN doctors d ON tp.doctor_id = d.doctor_id
      LEFT JOIN users u ON d.user_id = u.user_id
      LEFT JOIN bills b ON ${hasBilledInBillId ? 'tp.billed_in_bill_id = b.bill_id' : 'false'}
      WHERE tp.patient_id = $1${apptFilter}
      ORDER BY ${orderBy}
    `, params);

    const plans = result.rows.map(tp => ({
      ...tp,
      is_billable: tp.billing_status === 'awaiting_billing' && tp.status === 'active'
    }));

    return res.json(formatResponse(true, plans, 'Treatment plans for billing retrieved successfully'));
  } catch (err) {
    console.error('getTreatmentPlansForBilling error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getPendingBills(req, res) {
  try {
    const result = await db.query(`
      SELECT b.*, b.amount as subtotal, b.final_amount as total_amount, p.full_name as patient_name,
             pkg.package_name, pkg.package_type,
             GREATEST(0, COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.bill_id), 0) - COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = b.bill_id), 0)) as paid_amount
      FROM bills b
      JOIN patients p ON b.patient_id = p.patient_id
      LEFT JOIN packages pkg ON b.package_id = pkg.package_id
      WHERE b.status != 'refunded' AND b.bill_type != 'consultation'
        AND b.final_amount > GREATEST(0, COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.bill_id), 0) - COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = b.bill_id), 0))
      ORDER BY b.bill_id DESC
    `);
    return res.json(formatResponse(true, result.rows, 'Pending bills retrieved successfully'));
  } catch (err) {
    console.error('getPendingBills error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getPaidBills(req, res) {
  try {
    const result = await db.query(`
      SELECT b.*, b.amount as subtotal, b.final_amount as total_amount, p.full_name as patient_name,
             pkg.package_name, pkg.package_type,
             GREATEST(0, COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.bill_id), 0) - COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = b.bill_id), 0)) as paid_amount
      FROM bills b
      JOIN patients p ON b.patient_id = p.patient_id
      LEFT JOIN packages pkg ON b.package_id = pkg.package_id
      WHERE b.status != 'refunded'
        AND b.final_amount <= GREATEST(0, COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.bill_id), 0) - COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = b.bill_id), 0))
      ORDER BY b.bill_id DESC
    `);
    return res.json(formatResponse(true, result.rows, 'Paid bills retrieved successfully'));
  } catch (err) {
    console.error('getPaidBills error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getPartialDueBills(req, res) {
  try {
    const result = await db.query(`
      SELECT b.*, b.amount as subtotal, b.final_amount as total_amount, p.full_name as patient_name,
             pkg.package_name, pkg.package_type,
             GREATEST(0, COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.bill_id), 0) - COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = b.bill_id), 0)) as paid_amount
      FROM bills b
      JOIN patients p ON b.patient_id = p.patient_id
      LEFT JOIN packages pkg ON b.package_id = pkg.package_id
      WHERE b.bill_type != 'consultation'
        AND b.status != 'refunded'
        AND GREATEST(0, COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.bill_id), 0) - COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = b.bill_id), 0)) > 0
        AND b.final_amount > GREATEST(0, COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.bill_id), 0) - COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = b.bill_id), 0))
      ORDER BY b.bill_id DESC
    `);
    return res.json(formatResponse(true, result.rows, 'Partial due bills retrieved successfully'));
  } catch (err) {
    console.error('getPartialDueBills error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getBillingHistory(req, res) {
  try {
    const result = await db.query(`
      SELECT b.*, b.amount as subtotal, b.final_amount as total_amount, p.full_name as patient_name,
             pkg.package_name, pkg.package_type,
             GREATEST(0, COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.bill_id), 0) - COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = b.bill_id), 0)) as paid_amount
      FROM bills b
      JOIN patients p ON b.patient_id = p.patient_id
      LEFT JOIN packages pkg ON b.package_id = pkg.package_id
      ORDER BY b.bill_id DESC
    `);
    return res.json(formatResponse(true, result.rows, 'Billing history retrieved successfully'));
  } catch (err) {
    console.error('getBillingHistory error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 8. Payments & Realized Revenue Doctor Target Attribution
async function recordPayment(req, res) {
  const client = await db.pool.connect();
  try {
    const { bill_id, payments, amount, payment_method, remarks } = req.body;
    if (!bill_id) {
      return res.status(400).json(formatResponse(false, null, 'bill_id is required'));
    }

    let payList = [];
    if (payments && Array.isArray(payments) && payments.length > 0) {
      payList = payments;
    } else if (amount && payment_method) {
      payList = [{ amount, payment_method, remarks }];
    } else {
      return res.status(400).json(formatResponse(false, null, 'Either payments array or amount and payment_method are required'));
    }

    await client.query('BEGIN');

    const billRes = await client.query(`
      SELECT b.*, p.branch_id as patient_branch_id
      FROM bills b
      LEFT JOIN patients p ON b.patient_id = p.patient_id
      WHERE b.bill_id = $1
    `, [bill_id]);
    if (billRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Bill not found'));
    }
    const bill = billRes.rows[0];
    if (isCrossBranchForbidden(req, bill.branch_id || bill.patient_branch_id)) {
      await client.query('ROLLBACK');
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot record payment for another branch'));
    }

    // ── PAYMENT METHOD VALIDATION ────────────────────────────────────────
    const VALID_METHODS = ['cash', 'card', 'upi', 'razorpay', 'bajaj_pay'];
    for (const p of payList) {
      const m = p.payment_method || p.payment_mode || '';
      if (!m || !VALID_METHODS.includes(m)) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, `Invalid payment method "${m}". Allowed: ${VALID_METHODS.join(', ')}`));
      }
      if (!p.amount || parseFloat(p.amount) <= 0) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, 'Payment amount must be a positive number'));
      }
    }

    // ── OVERPAYMENT PROTECTION (NET OF REFUNDS) ────────────────────────────
    const prevPayCheck = await client.query(`
      SELECT
        COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = $1), 0) -
        COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = $1), 0) as net_paid
    `, [bill_id]);
    const prevPaidPaise = toPaise(Math.max(0, parseFloat(prevPayCheck.rows[0].net_paid)));
    const newPaymentPaise = payList.reduce((s, p) => s + toPaise(p.amount || 0), 0);
    const billFinalPaise = toPaise(bill.final_amount);
    if (prevPaidPaise + newPaymentPaise > billFinalPaise) {
      await client.query('ROLLBACK');
      const remDue = fromPaise(Math.max(0, billFinalPaise - prevPaidPaise));
      return res.status(400).json(formatResponse(false, null, `Payment of ₹${fromPaise(newPaymentPaise).toFixed(2)} would exceed the remaining due of ₹${remDue.toFixed(2)}`));
    }

    // Business Rule: PRO must never collect or record consultation payments (Receptionist responsibility)
    if (bill.bill_type === 'consultation') {
      await client.query('ROLLBACK');
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Consultation fee payment is handled by Receptionist only'));
    }

    const recordedPayments = [];
    const receivedBy = req.user.user_id;
    const branchId = req.user.branch_id || bill.branch_id || 1;
    let totalCashPaymentPaise = 0;

    for (const p of payList) {
      const pAmt = roundMoney(p.amount);
      const pMethod = p.payment_method || p.payment_mode || 'cash';
      if (pMethod === 'cash') totalCashPaymentPaise += toPaise(pAmt);

      const pRes = await client.query(`
        INSERT INTO payments (
          patient_id, bill_id, amount, payment_method, payment_date,
          received_by, branch_id
        ) VALUES ($1, $2, $3, $4, now(), $5, $6)
        RETURNING *
      `, [bill.patient_id, bill_id, pAmt, pMethod, receivedBy, branchId]);
      recordedPayments.push(pRes.rows[0]);
    }

    if (totalCashPaymentPaise > 0) {
      const totalCashPayment = fromPaise(totalCashPaymentPaise);
      await client.query(`
        INSERT INTO cash_ledger (branch_id, ledger_date, opening_balance, cash_revenue, cash_expenditure, deposited_amount, closing_balance)
        VALUES ($1, CURRENT_DATE, 0, $2, 0, 0, $2)
        ON CONFLICT (branch_id, ledger_date)
        DO UPDATE SET
          cash_revenue = cash_ledger.cash_revenue + $2,
          closing_balance = cash_ledger.opening_balance + (cash_ledger.cash_revenue + $2) - cash_ledger.cash_expenditure - cash_ledger.deposited_amount
      `, [branchId, totalCashPayment]);
    }

    const newPaidPaise = prevPaidPaise + newPaymentPaise;
    const newPaidTotal = fromPaise(newPaidPaise);
    const billTotal = fromPaise(billFinalPaise);
    let newStatus = 'pending';
    if (newPaidPaise >= billFinalPaise) {
      newStatus = 'paid';
    } else if (newPaidPaise > 0) {
      newStatus = 'partial';
    }

    // Manage Due Patients row
    const shortfallPaise = Math.max(0, billFinalPaise - newPaidPaise);
    const shortfall = fromPaise(shortfallPaise);
    if (shortfallPaise > 0) {
      const dueCheck = await client.query(`SELECT * FROM due_patients WHERE bill_id = $1`, [bill_id]);
      if (dueCheck.rows.length > 0) {
        await client.query(`
          UPDATE due_patients SET due_amount = $1, status = $2 WHERE bill_id = $3
        `, [shortfall, newStatus === 'partial' ? 'partially_paid' : 'due', bill_id]);
      } else {
        await client.query(`
          INSERT INTO due_patients (
            patient_id, bill_id, due_amount, status, branch_id
          ) VALUES ($1, $2, $3, $4, $5)
        `, [bill.patient_id, bill_id, shortfall, newStatus === 'partial' ? 'partially_paid' : 'due', branchId]);
      }
    } else {
      await client.query(`
        UPDATE due_patients SET due_amount = 0, status = 'paid' WHERE bill_id = $1
      `, [bill_id]);
    }

    // If bill is linked to a package, update package payment_status
    if (bill.package_id) {
      const pkgPaymentStatus = newPaidPaise >= billFinalPaise ? 'paid' : (newPaidPaise > 0 ? 'partially_paid' : 'invoiced');
      await client.query(`
        UPDATE packages 
        SET payment_status = $1, updated_at = now() 
        WHERE package_id = $2
      `, [pkgPaymentStatus, bill.package_id]);
    }

    await client.query('COMMIT');
    res.locals.auditEntry = { module: 'PRO Payment', action: 'Record Payment', recordId: recordedPayments[0].payment_id, newValue: recordedPayments };
    const firstPayment = recordedPayments[0] || {};
    return res.status(201).json(formatResponse(true, {
      ...firstPayment,
      payments: recordedPayments,
      updated_bill_status: newStatus,
      paid_total: newPaidTotal,
      remaining_due: shortfall,
      bill: {
        bill_id: bill.bill_id,
        bill_number: bill.bill_number,
        final_amount: billTotal,
        paid_amount: newPaidTotal,
        balance_due: shortfall,
        due_amount: shortfall,
        payment_status: newStatus,
        status: newStatus
      }
    }, 'Payment recorded successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('recordPayment error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getRefundSlipData(refundId) {
  const query = `
    SELECT
      r.*,
      p.amount as original_payment_amount,
      p.payment_method as original_payment_method,
      p.payment_date as original_payment_date,
      pt.full_name as patient_name,
      pt.registration_id,
      pt.mobile_number,
      pt.age,
      pt.gender,
      COALESCE(NULLIF(CONCAT_WS(', ', pt.village, pt.mandal), ''), pt.address, '') as patient_location,
      b.bill_number,
      b.final_amount as bill_final_amount,
      b.bill_type,
      d.doctor_id,
      doc_u.full_name as doctor_name,
      u.full_name as refunded_by_name,
      u.username as refunded_by_username,
      br.branch_name,
      br.branch_code,
      br.address as branch_address,
      br.phone_number as branch_phone,
      br.email as branch_email,
      GREATEST(0, (
        (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE bill_id = r.bill_id) -
        (SELECT COALESCE(SUM(amount), 0) FROM refunds WHERE bill_id = r.bill_id)
      )) as net_bill_paid,
      GREATEST(0, b.final_amount - (
        (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE bill_id = r.bill_id) -
        (SELECT COALESCE(SUM(amount), 0) FROM refunds WHERE bill_id = r.bill_id)
      )) as remaining_due
    FROM refunds r
    JOIN payments p ON r.payment_id = p.payment_id
    JOIN bills b ON r.bill_id = b.bill_id
    JOIN patients pt ON r.patient_id = pt.patient_id
    LEFT JOIN doctors d ON b.doctor_id = d.doctor_id
    LEFT JOIN users doc_u ON d.user_id = doc_u.user_id
    JOIN users u ON r.refunded_by = u.user_id
    LEFT JOIN branches br ON r.branch_id = br.branch_id
    WHERE r.refund_id = $1
  `;
  const res = await db.query(query, [refundId]);
  if (!res.rows[0]) return null;
  const hsRes = await db.query(
    `SELECT setting_key, setting_value FROM hospital_settings WHERE setting_key IN ('hospital_address', 'hospital_phone', 'hospital_email')`
  );
  const settingsOverride = {};
  hsRes.rows.forEach((r) => { settingsOverride[r.setting_key] = r.setting_value; });
  return { ...res.rows[0], ...sanitizeBranchContact(res.rows[0], settingsOverride) };
}

async function refundPayment(req, res) {
  const client = await db.pool.connect();
  try {
    const paymentId = parseInt(req.params.id, 10);
    if (!paymentId || isNaN(paymentId)) {
      return res.status(400).json(formatResponse(false, null, 'Valid payment ID is required'));
    }

    const { amount, refund_amount, refund_method, reason } = req.body || {};
    if (!reason || typeof reason !== 'string' || !reason.trim()) {
      return res.status(400).json(formatResponse(false, null, 'Refund reason is required'));
    }

    // Role check: Super Admin, PRO / Manager
    const ALLOWED_REFUND_ROLES = ['super_admin', 'pro_manager', 'manager'];
    if (!ALLOWED_REFUND_ROLES.includes(req.user.role)) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Your role is not authorized to process refunds'));
    }

    await client.query('BEGIN');

    // 1. Lock payment row
    const payRes = await client.query(`SELECT * FROM payments WHERE payment_id = $1 FOR UPDATE`, [paymentId]);
    if (payRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Payment record not found'));
    }
    const payment = payRes.rows[0];

    // Branch authorization check
    if (req.user.role !== 'super_admin' && payment.branch_id && req.user.branch_id && payment.branch_id !== req.user.branch_id) {
      await client.query('ROLLBACK');
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot refund payments from another branch'));
    }

    // 2. Calculate already refunded for this payment
    const refundedRes = await client.query(`SELECT COALESCE(SUM(amount), 0) as already_refunded FROM refunds WHERE payment_id = $1`, [paymentId]);
    const alreadyRefunded = parseFloat(refundedRes.rows[0].already_refunded);
    const originalPaymentAmount = parseFloat(payment.amount);
    const maxRefundable = Math.max(0, Math.round((originalPaymentAmount - alreadyRefunded) * 100) / 100);

    if (maxRefundable <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'This payment has already been fully refunded'));
    }

    // Validate refund amount (if omitted, default to maxRefundable)
    const rawAmt = amount !== undefined && amount !== null && amount !== '' ? amount : refund_amount;
    const refundAmt = rawAmt !== undefined && rawAmt !== null && rawAmt !== '' ? parseFloat(rawAmt) : maxRefundable;
    if (isNaN(refundAmt) || refundAmt <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Refund amount must be a positive number greater than 0'));
    }

    if (Math.round(refundAmt * 100) > Math.round(maxRefundable * 100)) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, `Refund amount ₹${refundAmt.toFixed(2)} exceeds maximum refundable amount of ₹${maxRefundable.toFixed(2)}`));
    }

    // Validate refund method
    const validMethods = ['cash', 'card', 'upi', 'razorpay', 'bajaj_pay'];
    const selectedMethod = refund_method || payment.payment_method || 'cash';
    if (!validMethods.includes(selectedMethod)) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, `Invalid refund method. Allowed: ${validMethods.join(', ')}`));
    }

    // 3. Generate sequential refund number RFD-XXXX
    const seqRes = await client.query(`SELECT COALESCE(MAX(refund_id), 0) + 1 as next_id FROM refunds`);
    const nextId = seqRes.rows[0].next_id;
    const refundNumber = `RFD-${String(nextId).padStart(4, '0')}`;

    const refundedBy = req.user.user_id;
    const branchId = payment.branch_id || req.user.branch_id || 1;

    // 4. Insert refund record
    const insRes = await client.query(`
      INSERT INTO refunds (
        refund_number, payment_id, bill_id, patient_id, amount,
        refund_method, reason, refunded_by, branch_id, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
      RETURNING *
    `, [refundNumber, paymentId, payment.bill_id, payment.patient_id, refundAmt, selectedMethod, reason.trim(), refundedBy, branchId]);
    const refundRecord = insRes.rows[0];

    // 5. Update payment status
    const newTotalRefunded = alreadyRefunded + refundAmt;
    const newPaymentStatus = newTotalRefunded >= originalPaymentAmount ? 'refunded' : 'partially_refunded';
    await client.query(`UPDATE payments SET status = $1 WHERE payment_id = $2`, [newPaymentStatus, paymentId]);

    // 6. Lock and update bill & dues
    const billRes = await client.query(`SELECT * FROM bills WHERE bill_id = $1 FOR UPDATE`, [payment.bill_id]);
    let updatedBill = null;
    let newDue = 0;
    if (billRes.rows.length > 0) {
      const bill = billRes.rows[0];
      const billFinalAmount = parseFloat(bill.final_amount);

      const netPaidRes = await client.query(`
        SELECT
          COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = $1), 0) as total_paid,
          COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = $1), 0) as total_refunded
      `, [payment.bill_id]);
      const totalPaid = parseFloat(netPaidRes.rows[0].total_paid);
      const totalRefunded = parseFloat(netPaidRes.rows[0].total_refunded);
      const netPaid = Math.max(0, totalPaid - totalRefunded);
      newDue = Math.max(0, Math.round((billFinalAmount - netPaid) * 100) / 100);

      const billStatus = netPaid <= 0 ? 'refunded' : 'created';
      await client.query(`
        UPDATE bills
        SET status = $1::bill_status, updated_at = now()
        WHERE bill_id = $2
      `, [billStatus, payment.bill_id]);

      // Update due_patients
      if (newDue > 0) {
        const dueCheck = await client.query(`SELECT * FROM due_patients WHERE bill_id = $1`, [payment.bill_id]);
        if (dueCheck.rows.length > 0) {
          await client.query(`UPDATE due_patients SET due_amount = $1, status = 'pending' WHERE bill_id = $2`, [newDue, payment.bill_id]);
        } else {
          await client.query(`
            INSERT INTO due_patients (patient_id, bill_id, due_amount, status, branch_id)
            VALUES ($1, $2, $3, 'pending', $4)
          `, [payment.patient_id, payment.bill_id, newDue, branchId]);
        }
      } else {
        await client.query(`UPDATE due_patients SET due_amount = 0, status = 'paid' WHERE bill_id = $1`, [payment.bill_id]);
      }

      updatedBill = {
        bill_id: bill.bill_id,
        bill_number: bill.bill_number,
        final_amount: billFinalAmount,
        net_paid: netPaid,
        remaining_due: newDue,
        status: billStatus
      };
    }

    // 7. Audit log
    res.locals.auditEntry = {
      module: 'PRO Payment',
      action: 'Refund Payment',
      recordId: refundRecord.refund_id,
      newValue: {
        refund_number: refundNumber,
        payment_id: paymentId,
        bill_id: payment.bill_id,
        refunded_amount: refundAmt,
        refund_method: selectedMethod,
        reason: reason.trim()
      }
    };

    await client.query('COMMIT');

    const slipDetails = await getRefundSlipData(refundRecord.refund_id);

    return res.status(201).json(formatResponse(true, {
      refund: refundRecord,
      slip: slipDetails,
      payment_id: paymentId,
      refunded_amount: refundAmt,
      remaining_refundable: Math.max(0, maxRefundable - refundAmt),
      bill: updatedBill
    }, `Refund ${refundNumber} of ₹${refundAmt.toFixed(2)} processed successfully`));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('refundPayment error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error processing refund'));
  } finally {
    client.release();
  }
}

async function getRefunds(req, res) {
  try {
    const branchId = (req.user.role === 'super_admin' && req.query.branch_id)
      ? parseInt(req.query.branch_id, 10)
      : (req.user.branch_id || 1);

    const query = `
      SELECT
        r.*,
        p.amount as original_payment_amount,
        p.payment_method as original_payment_method,
        pt.full_name as patient_name,
        pt.registration_id,
        pt.mobile_number,
        b.bill_number,
        b.final_amount as bill_final_amount,
        u.full_name as refunded_by_name,
        br.branch_name
      FROM refunds r
      JOIN payments p ON r.payment_id = p.payment_id
      JOIN bills b ON r.bill_id = b.bill_id
      JOIN patients pt ON r.patient_id = pt.patient_id
      JOIN users u ON r.refunded_by = u.user_id
      LEFT JOIN branches br ON r.branch_id = br.branch_id
      WHERE ($1::integer IS NULL OR r.branch_id = $1)
      ORDER BY r.refund_id DESC
    `;
    const result = await db.query(query, [req.user.role === 'super_admin' && !req.query.branch_id ? null : branchId]);
    return res.json(formatResponse(true, result.rows, 'Refund history retrieved successfully'));
  } catch (err) {
    console.error('getRefunds error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getRefundById(req, res) {
  try {
    const refundId = parseInt(req.params.id, 10);
    const slip = await getRefundSlipData(refundId);
    if (!slip) {
      return res.status(404).json(formatResponse(false, null, 'Refund record not found'));
    }
    return res.json(formatResponse(true, slip, 'Refund slip retrieved successfully'));
  } catch (err) {
    console.error('getRefundById error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

let paymentCorrectionColsEnsured = false;
async function ensurePaymentCorrectionColumns(client = db) {
  if (paymentCorrectionColsEnsured) return;
  await client.query(`
    ALTER TABLE payments
      ADD COLUMN IF NOT EXISTS correction_note TEXT,
      ADD COLUMN IF NOT EXISTS correction_status VARCHAR(30),
      ADD COLUMN IF NOT EXISTS correction_noted_by INTEGER,
      ADD COLUMN IF NOT EXISTS correction_noted_at TIMESTAMP,
      ADD COLUMN IF NOT EXISTS correction_resolved_by INTEGER,
      ADD COLUMN IF NOT EXISTS correction_resolved_at TIMESTAMP,
      ADD COLUMN IF NOT EXISTS correction_resolution_note TEXT,
      ADD COLUMN IF NOT EXISTS doctor_rx_updated BOOLEAN DEFAULT false,
      ADD COLUMN IF NOT EXISTS doctor_rx_updated_at TIMESTAMP,
      ADD COLUMN IF NOT EXISTS pro_rx_note_pending BOOLEAN DEFAULT false
  `);
  paymentCorrectionColsEnsured = true;
}

async function getTodayPayments(req, res) {
  try {
    await ensurePaymentCorrectionColumns(db);
    const rawDate = req.query.date ? String(req.query.date).trim() : '';
    const filterDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;

    const result = await db.query(`
      SELECT
        p.*,
        pt.full_name as patient_name,
        pt.registration_id,
        b.bill_number,
        b.bill_type,
        pk.package_name,
        b.final_amount as bill_final_amount,
        b.status as bill_status,
        cu.full_name as correction_noted_by_name,
        ru.full_name as correction_resolved_by_name,
        COALESCE((SELECT SUM(amount) FROM refunds WHERE payment_id = p.payment_id), 0) as refunded_amount
      FROM payments p
      JOIN patients pt ON p.patient_id = pt.patient_id
      LEFT JOIN bills b ON p.bill_id = b.bill_id
      LEFT JOIN packages pk ON b.package_id = pk.package_id
      LEFT JOIN users cu ON p.correction_noted_by = cu.user_id
      LEFT JOIN users ru ON p.correction_resolved_by = ru.user_id
      WHERE DATE(p.payment_date AT TIME ZONE 'Asia/Kolkata') = COALESCE($1::date, (now() AT TIME ZONE 'Asia/Kolkata')::date)
      ORDER BY p.payment_id DESC
    `, [filterDate]);
    return res.json(formatResponse(true, result.rows, "Payments retrieved successfully"));
  } catch (err) {
    console.error('getTodayPayments error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getDueCollections(req, res) {
  try {
    const result = await db.query(`
      SELECT d.*, p.full_name as patient_name, b.bill_number, b.bill_type, pk.package_name
      FROM due_patients d
      JOIN patients p ON d.patient_id = p.patient_id
      JOIN bills b ON d.bill_id = b.bill_id
      LEFT JOIN packages pk ON b.package_id = pk.package_id
      WHERE d.due_amount > 0
      ORDER BY d.id DESC
    `);
    return res.json(formatResponse(true, result.rows, 'Due collections list retrieved successfully'));
  } catch (err) {
    console.error('getDueCollections error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getPaymentHistory(req, res) {
  try {
    await ensurePaymentCorrectionColumns(db);
    const correctionStatus = req.query.correction_status;
    let query = `
      SELECT
        p.*,
        pt.full_name as patient_name,
        pt.registration_id,
        b.bill_number,
        b.bill_type,
        pk.package_name,
        b.final_amount as bill_final_amount,
        b.status as bill_status,
        cu.full_name as correction_noted_by_name,
        ru.full_name as correction_resolved_by_name,
        COALESCE((SELECT SUM(amount) FROM refunds WHERE payment_id = p.payment_id), 0) as refunded_amount
      FROM payments p
      JOIN patients pt ON p.patient_id = pt.patient_id
      LEFT JOIN bills b ON p.bill_id = b.bill_id
      LEFT JOIN packages pk ON b.package_id = pk.package_id
      LEFT JOIN users cu ON p.correction_noted_by = cu.user_id
      LEFT JOIN users ru ON p.correction_resolved_by = ru.user_id
    `;
    const params = [];
    if (correctionStatus === 'any') {
      query += ` WHERE p.correction_status IS NOT NULL`;
    } else if (correctionStatus) {
      params.push(correctionStatus);
      query += ` WHERE p.correction_status = $1`;
    }
    query += ` ORDER BY p.payment_id DESC`;

    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'Payment history retrieved successfully'));
  } catch (err) {
    console.error('getPaymentHistory error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function reportPaymentMistake(req, res) {
  try {
    await ensurePaymentCorrectionColumns(db);
    const paymentId = parseInt(req.params.id, 10);
    const { correction_note } = req.body;
    if (!paymentId || !correction_note || !String(correction_note).trim()) {
      return res.status(400).json(formatResponse(false, null, 'Payment ID and correction note are required'));
    }

    const result = await db.query(`
      UPDATE payments
      SET correction_note = $1,
          correction_status = 'open',
          correction_noted_by = $2,
          correction_noted_at = now(),
          correction_resolved_by = NULL,
          correction_resolved_at = NULL,
          correction_resolution_note = NULL,
          doctor_rx_updated = false
      WHERE payment_id = $3
      RETURNING *
    `, [String(correction_note).trim(), req.user.user_id, paymentId]);

    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Payment record not found'));
    }

    res.locals.auditEntry = { module: 'PRO Payments', action: 'Report Payment Mistake', recordId: paymentId, newValue: result.rows[0] };
    return res.json(formatResponse(true, result.rows[0], 'Payment mistake note sent to Super Admin'));
  } catch (err) {
    console.error('reportPaymentMistake error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function superAdminFixPayment(req, res) {
  const client = await db.pool.connect();
  try {
    await ensurePaymentCorrectionColumns(client);
    const paymentId = parseInt(req.params.id, 10);
    if (!paymentId) {
      return res.status(400).json(formatResponse(false, null, 'Valid payment ID is required'));
    }

    const { payment_method, amount, resolution_note } = req.body;

    await client.query('BEGIN');

    const payRes = await client.query(`SELECT * FROM payments WHERE payment_id = $1 FOR UPDATE`, [paymentId]);
    if (payRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Payment record not found'));
    }
    const existingPay = payRes.rows[0];

    const nextMethod = payment_method ? String(payment_method).trim().toLowerCase() : existingPay.payment_method;
    const nextAmt = amount !== undefined && amount !== '' && amount !== null
      ? parseFloat(amount)
      : parseFloat(existingPay.amount || 0);
    if (Number.isNaN(nextAmt) || nextAmt < 0) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Amount must be a valid non-negative number'));
    }

    const updatedPayRes = await client.query(`
      UPDATE payments
      SET payment_method = $1,
          amount = $2,
          correction_status = CASE WHEN correction_status IS NOT NULL THEN 'resolved' ELSE correction_status END,
          correction_resolved_by = $3,
          correction_resolved_at = now(),
          correction_resolution_note = COALESCE($4, correction_resolution_note),
          doctor_rx_updated = false
      WHERE payment_id = $5
      RETURNING *
    `, [nextMethod, nextAmt, req.user.user_id, resolution_note ? String(resolution_note).trim() : null, paymentId]);

    if (existingPay.bill_id) {
      const billRes = await client.query(`SELECT * FROM bills WHERE bill_id = $1 FOR UPDATE`, [existingPay.bill_id]);
      const bill = billRes.rows[0];
      if (bill) {
        const paidAgg = await client.query(`
          SELECT GREATEST(0,
            COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = $1 AND status = 'success'), 0) -
            COALESCE((SELECT SUM(amount) FROM refunds WHERE bill_id = $1), 0)
          ) as net_paid
        `, [bill.bill_id]);
        const netPaid = parseFloat(paidAgg.rows[0]?.net_paid || 0);
        const billFinal = parseFloat(bill.final_amount || 0);
        const newDue = Math.max(0, billFinal - netPaid);

        const dueRes = await client.query(`SELECT id FROM due_patients WHERE bill_id = $1 ORDER BY id DESC LIMIT 1`, [bill.bill_id]);
        if (newDue > 0.01) {
          if (dueRes.rows.length > 0) {
            await client.query(`UPDATE due_patients SET due_amount = $1, status = 'pending' WHERE bill_id = $2`, [newDue, bill.bill_id]);
          } else {
            await client.query(`
              INSERT INTO due_patients (patient_id, bill_id, due_amount, status, branch_id)
              VALUES ($1, $2, $3, 'pending', $4)
            `, [bill.patient_id, bill.bill_id, newDue, bill.branch_id]);
          }
        } else if (dueRes.rows.length > 0) {
          await client.query(`UPDATE due_patients SET due_amount = 0, status = 'paid' WHERE bill_id = $1`, [bill.bill_id]);
        }

        if (bill.package_id) {
          const nextPkgPayStatus = netPaid >= billFinal ? 'paid' : (netPaid > 0 ? 'partially_paid' : 'unpaid');
          await client.query(`UPDATE packages SET payment_status = $1, updated_at = now() WHERE package_id = $2`, [nextPkgPayStatus, bill.package_id]);
        }
      }
    }

    await client.query('COMMIT');
    res.locals.auditEntry = {
      module: 'Super Admin Payment Corrections',
      action: 'Fix Payment Record',
      recordId: paymentId,
      oldValue: existingPay,
      newValue: updatedPayRes.rows[0]
    };
    return res.json(formatResponse(true, updatedPayRes.rows[0], 'Payment record corrected successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('superAdminFixPayment error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

// 9. CRM / Calling & Renewals & Dues & ACQ & OC/NR
async function createCall(req, res) {
  try {
    const { patient_id, interaction_type, call_purpose, call_status, callback_date, callback_time, remarks } = req.body;
    if (!patient_id || !interaction_type || !call_purpose || !call_status) {
      return res.status(400).json(formatResponse(false, null, 'patient_id, interaction_type, call_purpose, and call_status are required'));
    }

    const pId = parseInt(patient_id);
    if (isNaN(pId) || pId <= 0) {
      return res.status(400).json(formatResponse(false, null, 'Valid numeric patient_id is required'));
    }

    // Verify patient exists
    const ptCheck = await db.query(`SELECT patient_id, branch_id FROM patients WHERE patient_id = $1`, [pId]);
    if (ptCheck.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, `Patient ID ${pId} not found`));
    }

    const handledBy = req.user.user_id;
    const branchId = req.user.branch_id || ptCheck.rows[0].branch_id || 1;

    const validInteractions = ['inbound', 'outbound'];
    if (!validInteractions.includes(interaction_type)) {
      return res.status(400).json(formatResponse(false, null, "interaction_type must be either 'inbound' or 'outbound'"));
    }

    const validStatuses = ['connected', 'not_connected', 'busy', 'switched_off', 'interested', 'not_interested', 'callback_requested', 'appointment_booked', 'followup_required', 'completed', 'closed'];
    if (!validStatuses.includes(call_status)) {
      return res.status(400).json(formatResponse(false, null, `Invalid call_status: ${call_status}`));
    }

    const isCallback = call_status === 'callback_requested';
    if (isCallback && !callback_date) {
      return res.status(400).json(formatResponse(false, null, 'callback_date is required when call status is callback_requested'));
    }

    const taskStatus = isCallback ? 'pending' : 'completed';

    let mappedPurpose = String(call_purpose).toLowerCase().replace(/\s+/g, '_');
    if (mappedPurpose === 'package_renewal' || (mappedPurpose.includes('package') && mappedPurpose.includes('renew'))) mappedPurpose = 'package_renewal';
    else if (mappedPurpose.includes('due') || mappedPurpose.includes('payment')) mappedPurpose = 'due_payment';
    else if (mappedPurpose.includes('follow')) mappedPurpose = 'followup';
    else if (mappedPurpose.includes('renew')) mappedPurpose = 'renewal';

    const validPurposes = ['followup','renewal','package_renewal','due_payment','acq','ocnr','appointment','general_enquiry','callback','patient_feedback','other'];
    if (!validPurposes.includes(mappedPurpose)) {
      return res.status(400).json(formatResponse(false, null, `Invalid call_purpose: ${call_purpose}`));
    }

    // Idempotency check: duplicate call submission within 5 seconds
    const dupCheck = await db.query(`
      SELECT call_id FROM call_records
      WHERE patient_id = $1 AND handled_by = $2 AND interaction_type = $3 AND call_status = $4
        AND created_at >= NOW() - INTERVAL '5 seconds'
      LIMIT 1
    `, [pId, handledBy, interaction_type, call_status]);

    if (dupCheck.rows.length > 0) {
      return res.status(409).json(formatResponse(false, null, 'Duplicate call record submission detected. Please wait a moment.'));
    }

    const result = await db.query(`
      INSERT INTO call_records (
        patient_id, interaction_type, call_purpose, call_status,
        callback_date, callback_time, task_status, handled_by, branch_id, remarks
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING *, to_char(callback_date, 'YYYY-MM-DD') as callback_date
    `, [pId, interaction_type, mappedPurpose, call_status, callback_date || null, callback_time || null, taskStatus, handledBy, branchId, remarks || null]);

    res.locals.auditEntry = { module: 'PRO Calling', action: 'Record Call', recordId: result.rows[0].call_id, newValue: result.rows[0] };
    return res.status(201).json(formatResponse(true, result.rows[0], 'Call record created successfully'));
  } catch (err) {
    console.error('createCall error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getTodayCalls(req, res) {
  try {
    const dateParam = req.query.date || new Date().toISOString().split('T')[0];
    const branchId = (req.user.role === 'super_admin' && req.query.branch_id) ? parseInt(req.query.branch_id) : (req.user.branch_id || 1);

    const result = await db.query(`
      SELECT c.call_id, c.patient_id, c.lead_id, c.interaction_type, c.call_purpose, c.call_status,
             to_char(c.callback_date, 'YYYY-MM-DD') as callback_date,
             c.callback_time, c.task_status, c.handled_by, c.branch_id, c.remarks,
             c.created_at, c.updated_at,
             COALESCE(p.full_name, 'Patient #' || c.patient_id) as patient_name
      FROM call_records c
      LEFT JOIN patients p ON c.patient_id = p.patient_id
      WHERE c.branch_id = $1 AND DATE(c.created_at) = $2
      ORDER BY c.call_id DESC
    `, [branchId, dateParam]);

    return res.json(formatResponse(true, result.rows, "Today's calls retrieved successfully"));
  } catch (err) {
    console.error('getTodayCalls error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function createFollowup(req, res) {
  try {
    const { patient_id, followup_type, followup_date, followup_time, purpose, assigned_to, remarks } = req.body;
    if (!patient_id || !followup_type || !followup_date || !purpose) {
      return res.status(400).json(formatResponse(false, null, 'patient_id, followup_type, followup_date, and purpose are required'));
    }

    const pId = parseInt(patient_id);
    if (isNaN(pId) || pId <= 0) {
      return res.status(400).json(formatResponse(false, null, 'Valid numeric patient_id is required'));
    }

    const ptCheck = await db.query(`SELECT patient_id, branch_id FROM patients WHERE patient_id = $1`, [pId]);
    if (ptCheck.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, `Patient ID ${pId} not found`));
    }

    const branchId = req.user.branch_id || ptCheck.rows[0].branch_id || 1;
    const assignedUserId = assigned_to ? parseInt(assigned_to) : req.user.user_id;

    // RULE 16: Block assignment to executive role
    const userCheck = await db.query(`SELECT role FROM users WHERE user_id = $1`, [assignedUserId]);
    if (userCheck.rows.length > 0 && userCheck.rows[0].role === 'executive') {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: CRM follow-up tasks cannot be assigned to Executive role'));
    }

    const validCategories = ['treatment', 'appointment', 'renewal', 'due', 'acq', 'ocnr', 'general'];
    if (!validCategories.includes(followup_type)) {
      return res.status(400).json(formatResponse(false, null, `Invalid followup_type: ${followup_type}. Must be one of: ${validCategories.join(', ')}`));
    }
    const cat = followup_type;

    // Idempotency check: duplicate followup within 5 seconds
    const dupCheck = await db.query(`
      SELECT id FROM crm_followups
      WHERE patient_id = $1 AND category = $2 AND due_date = $3 AND assigned_to = $4
        AND created_at >= NOW() - INTERVAL '5 seconds'
      LIMIT 1
    `, [pId, cat, followup_date, assignedUserId]);

    if (dupCheck.rows.length > 0) {
      return res.status(409).json(formatResponse(false, null, 'Duplicate follow-up task creation detected. Please wait a moment.'));
    }

    const result = await db.query(`
      INSERT INTO crm_followups (
        patient_id, category, due_date, assigned_to, status, remarks, branch_id
      ) VALUES ($1, $2, $3, $4, 'pending', $5, $6)
      RETURNING *, id as followup_id, to_char(due_date, 'YYYY-MM-DD') as due_date
    `, [pId, cat, followup_date, assignedUserId, remarks || purpose, branchId]);

    res.locals.auditEntry = { module: 'PRO CRM', action: 'Create Follow-up', recordId: result.rows[0].id, newValue: result.rows[0] };
    return res.status(201).json(formatResponse(true, result.rows[0], 'Follow-up created successfully'));
  } catch (err) {
    console.error('createFollowup error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getFollowups(req, res) {
  try {
    const branchId = (req.user.role === 'super_admin' && req.query.branch_id) ? parseInt(req.query.branch_id) : (req.user.branch_id || 1);
    const statusFilter = req.query.status;

    let query = `
      SELECT f.id, f.id as followup_id, f.patient_id, f.category, f.assigned_to, f.status,
             to_char(f.due_date, 'YYYY-MM-DD') as due_date,
             f.remarks, f.branch_id, f.created_at, f.updated_at,
             p.full_name as patient_name, u.full_name as assigned_to_name
      FROM crm_followups f
      JOIN patients p ON f.patient_id = p.patient_id
      LEFT JOIN users u ON f.assigned_to = u.user_id
      WHERE f.branch_id = $1
    `;
    const params = [branchId];

    if (statusFilter && statusFilter !== 'all') {
      params.push(statusFilter);
      query += ` AND f.status = $${params.length}`;
    }

    query += ` ORDER BY f.id DESC`;

    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'Follow-up tasks retrieved successfully'));
  } catch (err) {
    console.error('getFollowups error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function updateFollowupStatus(req, res) {
  try {
    const followupId = parseInt(req.params.id);
    const { status, remarks } = req.body;
    const branchId = (req.user.role === 'super_admin' && req.query.branch_id) ? parseInt(req.query.branch_id) : (req.user.branch_id || 1);

    const validStatuses = ['pending', 'completed', 'cancelled'];
    const newStatus = status && validStatuses.includes(status) ? status : 'completed';

    const result = await db.query(`
      UPDATE crm_followups
      SET status = $1, remarks = COALESCE($2, remarks), updated_at = now()
      WHERE id = $3 AND branch_id = $4
      RETURNING *, id as followup_id, to_char(due_date, 'YYYY-MM-DD') as due_date
    `, [newStatus, remarks || null, followupId, branchId]);

    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Follow-up task not found'));
    }

    res.locals.auditEntry = { module: 'PRO CRM', action: 'Update Follow-up Status', recordId: followupId, newValue: result.rows[0] };
    return res.json(formatResponse(true, result.rows[0], 'Follow-up status updated successfully'));
  } catch (err) {
    console.error('updateFollowupStatus error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getRenewalsQueue(req, res) {
  try {
    const branchId = (req.user.role === 'super_admin' && req.query.branch_id) ? parseInt(req.query.branch_id) : (req.user.branch_id || 1);

    // Dynamic scan of expiring packages AND packages within 5 days of least medicine duration renewal date
    const expPkgs = await db.query(`
      WITH pkg_med_min AS (
        SELECT pr.package_id,
               MIN(pi.duration_days) AS min_med_duration_days
        FROM prescriptions pr
        JOIN prescription_items pi ON pr.id = pi.prescription_id
        WHERE pr.package_id IS NOT NULL
          AND pi.duration_days IS NOT NULL
          AND pi.duration_days > 0
        GROUP BY pr.package_id
      )
      SELECT pkg.package_id, pkg.patient_id, pkg.package_name, pkg.package_type,
             to_char(pkg.from_date, 'YYYY-MM-DD') as from_date,
             to_char(pkg.to_date, 'YYYY-MM-DD') as to_date,
             pkg.duration_days, pkg.package_amount, pkg.discount_amount, pkg.final_amount,
             pkg.payment_status, pkg.status, pt.full_name as patient_name,
             pmm.min_med_duration_days,
             CASE
               WHEN pmm.min_med_duration_days IS NOT NULL
               THEN to_char((pkg.from_date + (pmm.min_med_duration_days || ' days')::interval)::date, 'YYYY-MM-DD')
               ELSE NULL
             END AS med_renewal_date,
             (pkg.to_date <= CURRENT_DATE + INTERVAL '7 days') AS is_pkg_expiring,
             (
               pmm.min_med_duration_days IS NOT NULL
               AND (pkg.from_date + (pmm.min_med_duration_days || ' days')::interval)::date <= CURRENT_DATE + INTERVAL '5 days'
             ) AS is_med_renewal_due
      FROM packages pkg
      JOIN patients pt ON pkg.patient_id = pt.patient_id
      LEFT JOIN pkg_med_min pmm ON pmm.package_id = pkg.package_id
      WHERE pkg.branch_id = $1
        AND (
          pkg.to_date <= CURRENT_DATE + INTERVAL '7 days'
          OR (
            pmm.min_med_duration_days IS NOT NULL
            AND (pkg.from_date + (pmm.min_med_duration_days || ' days')::interval)::date <= CURRENT_DATE + INTERVAL '5 days'
          )
        )
      ORDER BY pkg.package_id DESC
    `, [branchId]);

    const renewalsRes = await db.query(`
      SELECT r.id, r.id as renewal_id, r.patient_id, r.doctor_id,
             to_char(r.renewal_date, 'YYYY-MM-DD') as renewal_date,
             r.amount, r.status, r.package_id, r.created_at,
             pt.full_name as patient_name,
             u.full_name as doctor_name
      FROM renewals r
      JOIN patients pt ON r.patient_id = pt.patient_id
      LEFT JOIN users u ON r.doctor_id = u.user_id
      WHERE pt.branch_id = $1
      ORDER BY r.id DESC
    `, [branchId]);

    return res.json(formatResponse(true, { expired_packages: expPkgs.rows, renewals: renewalsRes.rows }, 'Renewal queue retrieved successfully'));
  } catch (err) {
    console.error('getRenewalsQueue error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function createRenewal(req, res) {
  try {
    const { patient_id, package_id, doctor_id, renewal_type, renewal_amount, call_status, remarks } = req.body;
    if (!patient_id || renewal_amount === undefined || renewal_amount === null) {
      return res.status(400).json(formatResponse(false, null, 'patient_id and renewal_amount are required'));
    }

    const pId = parseInt(patient_id);
    if (isNaN(pId) || pId <= 0) {
      return res.status(400).json(formatResponse(false, null, 'Valid numeric patient_id is required'));
    }

    const ptCheck = await db.query(`SELECT patient_id, branch_id FROM patients WHERE patient_id = $1`, [pId]);
    if (ptCheck.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, `Patient ID ${pId} not found`));
    }

    const renAmt = parseFloat(renewal_amount);
    if (isNaN(renAmt) || renAmt <= 0) {
      return res.status(400).json(formatResponse(false, null, 'renewal_amount must be a positive number greater than 0'));
    }

    const today = new Date().toISOString().split('T')[0];
    const docIdToUse = doctor_id ? parseInt(doctor_id) : 1;

    let validPkgId = null;
    if (package_id) {
      const pkgCheck = await db.query(`SELECT package_id FROM packages WHERE package_id = $1`, [package_id]);
      if (pkgCheck.rows.length === 0) {
        return res.status(404).json(formatResponse(false, null, `Package ID ${package_id} not found`));
      }
      validPkgId = parseInt(package_id);
    }

    // Idempotency check: duplicate renewal within 5 seconds
    const dupCheck = await db.query(`
      SELECT id FROM renewals
      WHERE patient_id = $1 AND amount = $2 AND renewal_date = $3
        AND created_at >= NOW() - INTERVAL '5 seconds'
      LIMIT 1
    `, [pId, renAmt, today]);

    if (dupCheck.rows.length > 0) {
      return res.status(409).json(formatResponse(false, null, 'Duplicate renewal recording detected. Please wait a moment.'));
    }

    const result = await db.query(`
      INSERT INTO renewals (
        patient_id, doctor_id, renewal_date, amount, status, package_id
      ) VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *, to_char(renewal_date, 'YYYY-MM-DD') as renewal_date
    `, [pId, docIdToUse, today, renAmt, call_status || 'renewed', validPkgId]);

    res.locals.auditEntry = { module: 'PRO Renewals', action: 'Create Renewal', recordId: result.rows[0].id, newValue: result.rows[0] };
    return res.status(201).json(formatResponse(true, result.rows[0], 'Renewal recorded successfully'));
  } catch (err) {
    console.error('createRenewal error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getDuePatients(req, res) {
  try {
    const branchId = (req.user.role === 'super_admin' && req.query.branch_id) ? parseInt(req.query.branch_id) : (req.user.branch_id || 1);

    const result = await db.query(`
      SELECT d.id, d.patient_id, d.bill_id, d.due_amount,
             to_char(d.due_date, 'YYYY-MM-DD') as due_date,
             d.status, d.branch_id, d.created_at,
             p.full_name as patient_name, b.bill_number
      FROM due_patients d
      JOIN patients p ON d.patient_id = p.patient_id
      JOIN bills b ON d.bill_id = b.bill_id
      WHERE d.branch_id = $1
        AND d.due_amount > 0
        AND COALESCE(d.status, '') != 'paid'
      ORDER BY d.id DESC
    `, [branchId]);

    return res.json(formatResponse(true, result.rows, 'Due patients list retrieved successfully'));
  } catch (err) {
    console.error('getDuePatients error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getACQPatients(req, res) {
  try {
    const branchId = (req.user.role === 'super_admin' && req.query.branch_id) ? parseInt(req.query.branch_id) : (req.user.branch_id || 1);

    const [acqRes, pkgDueRes] = await Promise.all([
      db.query(`
        SELECT a.id, a.id as acq_id, a.patient_id, a.monthly_plan_amount,
               to_char(a.start_date, 'YYYY-MM-DD') as start_date,
               to_char(a.end_date, 'YYYY-MM-DD') as end_date,
               a.frequency, a.status,
               to_char(a.renewal_date, 'YYYY-MM-DD') as renewal_date,
               a.created_at, a.package_id,
               p.full_name as patient_name,
               'acq' as source_type
        FROM acq_patients a
        JOIN patients p ON a.patient_id = p.patient_id
        WHERE p.branch_id = $1
        ORDER BY a.id DESC
      `, [branchId]),
      db.query(`
        WITH pkg_bills AS (
          SELECT DISTINCT ON (b.package_id)
                 b.package_id,
                 b.bill_id,
                 b.bill_number,
                 b.final_amount as bill_final_amount,
                 b.status as bill_status,
                 GREATEST(0,
                   COALESCE((SELECT SUM(pay.amount) FROM payments pay WHERE pay.bill_id = b.bill_id AND pay.status = 'success'), 0)
                   - COALESCE((SELECT SUM(ref.amount) FROM refunds ref WHERE ref.bill_id = b.bill_id), 0)
                 ) as paid_amount
          FROM bills b
          WHERE b.package_id IS NOT NULL
            AND COALESCE(b.status::text, '') NOT IN ('cancelled', 'refunded')
          ORDER BY b.package_id, b.bill_id DESC
        )
        SELECT pkg.package_id,
               pkg.patient_id,
               pkg.package_name,
               pkg.package_type,
               pkg.duration_days,
               to_char(pkg.from_date, 'YYYY-MM-DD') as start_date,
               to_char(pkg.to_date, 'YYYY-MM-DD') as renewal_date,
               to_char(pkg.to_date, 'YYYY-MM-DD') as end_date,
               pkg.final_amount as monthly_plan_amount,
               COALESCE(pb.paid_amount, 0) as paid_amount,
               CASE
                 WHEN pb.bill_id IS NOT NULL THEN GREATEST(0, COALESCE(pb.bill_final_amount, pkg.final_amount, 0) - COALESCE(pb.paid_amount, 0))
                 WHEN COALESCE(pkg.payment_status, 'unpaid') = 'paid' THEN 0
                 ELSE COALESCE(pkg.final_amount, 0)
               END as due_amount,
               pb.bill_id,
               pb.bill_number,
               'Package Completed • Due Pending' as status,
               p.full_name as patient_name,
               'package_due' as source_type
        FROM packages pkg
        JOIN patients p ON pkg.patient_id = p.patient_id
        LEFT JOIN pkg_bills pb ON pb.package_id = pkg.package_id
        WHERE pkg.branch_id = $1
          AND pkg.to_date <= CURRENT_DATE
          AND COALESCE(pkg.status, 'active') != 'cancelled'
          AND (
            CASE
              WHEN pb.bill_id IS NOT NULL THEN GREATEST(0, COALESCE(pb.bill_final_amount, pkg.final_amount, 0) - COALESCE(pb.paid_amount, 0))
              WHEN COALESCE(pkg.payment_status, 'unpaid') = 'paid' THEN 0
              ELSE COALESCE(pkg.final_amount, 0)
            END
          ) > 0
        ORDER BY pkg.to_date ASC, pkg.package_id DESC
      `, [branchId])
    ]);

    const combined = [...pkgDueRes.rows, ...acqRes.rows];
    return res.json(formatResponse(true, combined, 'ACQ patients retrieved successfully'));
  } catch (err) {
    console.error('getACQPatients error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function updateACQPatient(req, res) {
  try {
    const acqId = parseInt(req.params.id);
    const { status, renewal_date } = req.body;
    const branchId = (req.user.role === 'super_admin' && req.query.branch_id) ? parseInt(req.query.branch_id) : (req.user.branch_id || 1);

    const result = await db.query(`
      UPDATE acq_patients
      SET status = COALESCE($1, status),
          renewal_date = COALESCE($2, renewal_date)
      WHERE id = $3 AND patient_id IN (SELECT patient_id FROM patients WHERE branch_id = $4)
      RETURNING *, id as acq_id, to_char(renewal_date, 'YYYY-MM-DD') as renewal_date
    `, [status, renewal_date, acqId, branchId]);

    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'ACQ patient record not found'));
    }

    res.locals.auditEntry = { module: 'PRO ACQ', action: 'Update ACQ Record', recordId: acqId, newValue: result.rows[0] };
    return res.json(formatResponse(true, result.rows[0], 'ACQ patient record updated successfully'));
  } catch (err) {
    console.error('updateACQPatient error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getOCNRPatients(req, res) {
  try {
    const branchId = (req.user.role === 'super_admin' && req.query.branch_id) ? parseInt(req.query.branch_id) : (req.user.branch_id || 1);

    const result = await db.query(`
      WITH manual_ocnr AS (
        SELECT DISTINCT ON (o.patient_id)
          o.id AS oc_nr_id,
          o.id,
          o.patient_id,
          o.classification::text AS classification,
          COALESCE(o.reason, 'Recorded OC / NR') AS reason,
          o.marked_at AS sort_ts,
          to_char(o.marked_at, 'YYYY-MM-DD HH24:MI:SS') AS marked_at,
          p.full_name AS patient_name,
          p.registration_id,
          p.mobile_number,
          NULL::text AS doctor_name
        FROM oc_nr_patients o
        JOIN patients p ON o.patient_id = p.patient_id
        WHERE p.branch_id = $1
          AND NOT EXISTS (
            SELECT 1 FROM packages pk
            WHERE pk.patient_id = o.patient_id AND COALESCE(pk.status, 'active') != 'cancelled'
          )
        ORDER BY o.patient_id, o.id DESC
      ),
      consult_ocnr AS (
        SELECT DISTINCT ON (c.patient_id)
          NULL::integer AS oc_nr_id,
          c.consultation_id AS id,
          c.patient_id,
          'oc'::text AS classification,
          COALESCE(
            NULLIF(TRIM(c.primary_diagnosis_text), ''),
            md.name,
            'Consultation completed — No package'
          ) AS reason,
          COALESCE(c.end_time, c.updated_at, c.created_at) AS sort_ts,
          to_char(COALESCE(c.end_time, c.updated_at, c.created_at), 'YYYY-MM-DD HH24:MI:SS') AS marked_at,
          p.full_name AS patient_name,
          p.registration_id,
          p.mobile_number,
          doc_u.full_name AS doctor_name
        FROM consultations c
        JOIN patients p ON c.patient_id = p.patient_id
        LEFT JOIN master_diagnoses md ON c.primary_diagnosis_id = md.id
        LEFT JOIN doctors d ON c.doctor_id = d.doctor_id
        LEFT JOIN users doc_u ON d.user_id = doc_u.user_id
        WHERE p.branch_id = $1
          AND c.status = 'completed'
          AND NOT EXISTS (
            SELECT 1 FROM packages pk
            WHERE pk.patient_id = c.patient_id AND COALESCE(pk.status, 'active') != 'cancelled'
          )
          AND NOT EXISTS (
            SELECT 1 FROM oc_nr_patients o2 WHERE o2.patient_id = c.patient_id
          )
        ORDER BY c.patient_id, c.consultation_id DESC
      )
      SELECT oc_nr_id, id, patient_id, classification, reason, marked_at, patient_name, registration_id, mobile_number, doctor_name
      FROM (
        SELECT * FROM manual_ocnr
        UNION ALL
        SELECT * FROM consult_ocnr
      ) combined
      ORDER BY sort_ts DESC
    `, [branchId]);

    return res.json(formatResponse(true, result.rows, 'OC/NR patients list retrieved successfully'));
  } catch (err) {
    console.error('getOCNRPatients error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function createOCNRPatient(req, res) {
  try {
    const { patient_id, classification, reason_not_continuing, reason, remarks } = req.body;
    if (!patient_id) {
      return res.status(400).json(formatResponse(false, null, 'patient_id is required'));
    }

    const pId = parseInt(patient_id);
    if (isNaN(pId) || pId <= 0) {
      return res.status(400).json(formatResponse(false, null, 'Valid numeric patient_id is required'));
    }

    const ptCheck = await db.query(`SELECT patient_id, branch_id FROM patients WHERE patient_id = $1`, [pId]);
    if (ptCheck.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, `Patient ID ${pId} not found`));
    }

    const reasonText = reason || reason_not_continuing || remarks || null;
    let cls = String(classification || 'oc').toLowerCase();
    if (cls !== 'oc' && cls !== 'nr') {
      return res.status(400).json(formatResponse(false, null, "classification must be either 'oc' or 'nr'"));
    }

    // Idempotency check: duplicate OC/NR within 5 seconds
    const dupCheck = await db.query(`
      SELECT id FROM oc_nr_patients
      WHERE patient_id = $1 AND classification = $2
        AND marked_at >= NOW() - INTERVAL '5 seconds'
      LIMIT 1
    `, [pId, cls]);

    if (dupCheck.rows.length > 0) {
      return res.status(409).json(formatResponse(false, null, 'Duplicate OC/NR recording detected. Please wait a moment.'));
    }

    const result = await db.query(`
      INSERT INTO oc_nr_patients (
        patient_id, classification, reason, marked_at
      ) VALUES ($1, $2, $3, now())
      RETURNING *, id as oc_nr_id, to_char(marked_at, 'YYYY-MM-DD HH24:MI:SS') as marked_at
    `, [pId, cls, reasonText]);

    const ocnrRow = result.rows[0];

    // Determine assigned staff user for the 14-day reactivation task (Rule 16: receptionist or pro_manager)
    const branchId = req.user.branch_id || ptCheck.rows[0].branch_id || 1;
    let assignedUserId = req.user.user_id;
    if (req.user.role === 'executive') {
      const staffRes = await db.query(
        `SELECT user_id FROM users WHERE branch_id = $1 AND role IN ('receptionist', 'pro_manager') AND is_active = true LIMIT 1`,
        [branchId]
      );
      if (staffRes.rows.length > 0) {
        assignedUserId = staffRes.rows[0].user_id;
      }
    }

    // Automatically trigger 14-day reactivation CRM task
    const reactivationDueDate = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const reactivationRemarks = `Automated 14-day reactivation task for ${cls.toUpperCase()} dropout (${reasonText || 'No reason provided'})`;

    await db.query(`
      INSERT INTO crm_followups (
        patient_id, category, due_date, assigned_to, status, remarks, branch_id
      ) VALUES ($1, 'ocnr', $2, $3, 'pending', $4, $5)
    `, [pId, reactivationDueDate, assignedUserId, reactivationRemarks, branchId]);

    res.locals.auditEntry = { module: 'PRO OC/NR', action: 'Record OC/NR Patient', recordId: ocnrRow.id, newValue: ocnrRow };
    return res.status(201).json(formatResponse(true, ocnrRow, 'OC/NR patient recorded successfully and 14-day reactivation task scheduled'));
  } catch (err) {
    console.error('createOCNRPatient error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 10. My Tasks
async function getMyTasks(req, res) {
  try {
    const userId = req.user.user_id;
    const result = await db.query(`
      SELECT c.*, p.full_name as patient_name, p.mobile_number
      FROM call_records c
      JOIN patients p ON c.patient_id = p.patient_id
      WHERE c.handled_by = $1 AND c.task_status = 'pending'
      ORDER BY c.callback_date ASC, c.callback_time ASC
    `, [userId]);

    return res.json(formatResponse(true, result.rows, 'My tasks retrieved successfully'));
  } catch (err) {
    console.error('getMyTasks error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function completeTask(req, res) {
  try {
    const callId = parseInt(req.params.call_id);
    const { remarks } = req.body;
    const result = await db.query(`
      UPDATE call_records
      SET task_status = 'completed', remarks = COALESCE($1, remarks), updated_at = now()
      WHERE call_id = $2 RETURNING *
    `, [remarks, callId]);

    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Task call record not found'));
    }

    res.locals.auditEntry = { module: 'PRO Tasks', action: 'Complete Task', recordId: callId, newValue: result.rows[0] };
    return res.json(formatResponse(true, result.rows[0], 'Task marked as completed successfully'));
  } catch (err) {
    console.error('completeTask error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function rescheduleTask(req, res) {
  try {
    const callId = parseInt(req.params.call_id);
    const { callback_date, callback_time, remarks } = req.body;
    if (!callback_date) {
      return res.status(400).json(formatResponse(false, null, 'callback_date is required'));
    }

    const result = await db.query(`
      UPDATE call_records
      SET callback_date = $1, callback_time = $2, remarks = COALESCE($3, remarks), updated_at = now()
      WHERE call_id = $4 RETURNING *
    `, [callback_date, callback_time || '10:00:00', remarks, callId]);

    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Task call record not found'));
    }

    res.locals.auditEntry = { module: 'PRO Tasks', action: 'Reschedule Task', recordId: callId, newValue: result.rows[0] };
    return res.json(formatResponse(true, result.rows[0], 'Task rescheduled successfully'));
  } catch (err) {
    console.error('rescheduleTask error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 11. Accountant / Cash Management
async function getOpeningBalance(req, res) {
  try {
    const dateParam = req.query.date || new Date().toISOString().split('T')[0];
    const branchId = (req.user.role === 'super_admin' && req.query.branch_id) ? parseInt(req.query.branch_id) : (req.user.branch_id || 1);

    // Compute opening balance from previous day's closing balance for this branch
    const prevRes = await db.query(`
      SELECT closing_balance FROM cash_ledger WHERE branch_id = $1 AND ledger_date < $2 ORDER BY ledger_date DESC LIMIT 1
    `, [branchId, dateParam]);

    const openingCash = prevRes.rows.length > 0 ? parseFloat(prevRes.rows[0].closing_balance) : 0.00;

    return res.json(formatResponse(true, { date: dateParam, opening_cash: openingCash, branch_id: branchId }, 'Opening cash balance retrieved successfully'));
  } catch (err) {
    console.error('getOpeningBalance error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getCashRevenue(req, res) {
  try {
    const dateParam = req.query.date || new Date().toISOString().split('T')[0];
    const branchId = (req.user.role === 'super_admin' && req.query.branch_id) ? parseInt(req.query.branch_id) : (req.user.branch_id || 1);

    const result = await db.query(`
      SELECT (
        COALESCE((SELECT SUM(amount) FROM payments WHERE payment_method = 'cash' AND DATE(payment_date) = $1 AND branch_id = $2), 0) -
        COALESCE((SELECT SUM(amount) FROM refunds WHERE refund_method = 'cash' AND DATE(created_at) = $1 AND branch_id = $2), 0)
      ) as cash_revenue
    `, [dateParam, branchId]);

    return res.json(formatResponse(true, { date: dateParam, cash_revenue: parseFloat(result.rows[0].cash_revenue), branch_id: branchId }, 'Cash revenue retrieved successfully'));
  } catch (err) {
    console.error('getCashRevenue error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function createExpenditure(req, res) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const { category, description, amount, remarks } = req.body;
    if (!category || !category.trim()) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Expense category is required'));
    }
    if (!description || !description.trim()) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Expense description is required'));
    }
    if (amount === undefined || amount === null || isNaN(parseFloat(amount)) || parseFloat(amount) <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Expense amount must be a positive number greater than 0'));
    }

    const expAmt = parseFloat(amount);
    const enteredBy = req.user.user_id;
    const branchId = req.user.branch_id || 1;
    const today = new Date().toISOString().split('T')[0];

    // Idempotency check: duplicate submission within 5 seconds
    const dupCheck = await client.query(`
      SELECT id FROM expenditures
      WHERE branch_id = $1 AND entered_by = $2 AND expense_category = $3 AND amount = $4
        AND created_at >= NOW() - INTERVAL '5 seconds'
      LIMIT 1
    `, [branchId, enteredBy, category.trim(), expAmt]);

    if (dupCheck.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json(formatResponse(false, null, 'Duplicate expenditure submission detected. Please wait a moment.'));
    }

    const result = await client.query(`
      INSERT INTO expenditures (
        expense_date, expense_category, description, amount, payment_mode, entered_by, branch_id, remarks
      ) VALUES ($1, $2, $3, $4, 'cash', $5, $6, $7)
      RETURNING *
    `, [today, category.trim(), description.trim(), expAmt, enteredBy, branchId, remarks || null]);

    // Update cash ledger
    await client.query(`
      INSERT INTO cash_ledger (branch_id, ledger_date, opening_balance, cash_revenue, cash_expenditure, deposited_amount, closing_balance)
      VALUES ($1, $2, 0, 0, $3, 0, 0 - $3::numeric)
      ON CONFLICT (branch_id, ledger_date)
      DO UPDATE SET
        cash_expenditure = cash_ledger.cash_expenditure + $3,
        closing_balance = cash_ledger.opening_balance + cash_ledger.cash_revenue - (cash_ledger.cash_expenditure + $3) - cash_ledger.deposited_amount
    `, [branchId, today, expAmt]);

    await client.query('COMMIT');
    res.locals.auditEntry = { module: 'PRO Accountant', action: 'Create Cash Expenditure', recordId: result.rows[0].id, newValue: result.rows[0] };
    return res.status(201).json(formatResponse(true, result.rows[0], 'Cash expenditure recorded successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('createExpenditure error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getClosingBalance(req, res) {
  try {
    const dateParam = req.query.date || new Date().toISOString().split('T')[0];
    const branchId = (req.user.role === 'super_admin' && req.query.branch_id) ? parseInt(req.query.branch_id) : (req.user.branch_id || 1);

    // Opening
    const prevRes = await db.query(`SELECT closing_balance FROM cash_ledger WHERE branch_id = $1 AND ledger_date < $2 ORDER BY ledger_date DESC LIMIT 1`, [branchId, dateParam]);
    const openingCash = prevRes.rows.length > 0 ? parseFloat(prevRes.rows[0].closing_balance) : 0.00;

    // Cash Revenue (net of cash refunds)
    const revRes = await db.query(`
      SELECT (
        COALESCE((SELECT SUM(amount) FROM payments WHERE payment_method = 'cash' AND DATE(payment_date) = $1 AND branch_id = $2), 0) -
        COALESCE((SELECT SUM(amount) FROM refunds WHERE refund_method = 'cash' AND DATE(created_at) = $1 AND branch_id = $2), 0)
      ) as cash_rev
    `, [dateParam, branchId]);
    const cashRev = parseFloat(revRes.rows[0].cash_rev);

    // Cash Expenditure
    const expRes = await db.query(`SELECT COALESCE(SUM(amount), 0) as cash_exp FROM expenditures WHERE payment_mode = 'cash' AND expense_date = $1 AND branch_id = $2`, [dateParam, branchId]);
    const cashExp = parseFloat(expRes.rows[0].cash_exp);

    const closingCash = openingCash + cashRev - cashExp;

    return res.json(formatResponse(true, {
      date: dateParam,
      branch_id: branchId,
      opening_cash: openingCash,
      cash_revenue: cashRev,
      cash_expenditure: cashExp,
      closing_cash: closingCash
    }, 'Closing cash balance computed successfully'));
  } catch (err) {
    console.error('getClosingBalance error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function depositCash(req, res) {
  // PRO cannot perform direct bank deposit without Super Admin approval
  if (req.user.role === 'pro_manager') {
    return res.status(403).json(formatResponse(
      false,
      null,
      'PRO users cannot perform direct bank deposits. Please submit a deposit request for Super Admin approval.'
    ));
  }

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const { deposit_amount, deposit_reference, remarks } = req.body;
    if (deposit_amount === undefined || deposit_amount === null || isNaN(parseFloat(deposit_amount)) || parseFloat(deposit_amount) <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Deposit amount must be a positive number greater than 0'));
    }

    const depAmt = parseFloat(deposit_amount);
    const depositedBy = req.user.user_id;
    const branchId = req.user.branch_id || 1;
    const today = new Date().toISOString().split('T')[0];

    // Compute Opening Cash
    const prevRes = await client.query(`SELECT closing_balance FROM cash_ledger WHERE branch_id = $1 AND ledger_date < $2 ORDER BY ledger_date DESC LIMIT 1`, [branchId, today]);
    const openingCash = prevRes.rows.length > 0 ? parseFloat(prevRes.rows[0].closing_balance) : 0.00;

    // Compute Cash Revenue (net of cash refunds)
    const revRes = await client.query(`
      SELECT (
        COALESCE((SELECT SUM(amount) FROM payments WHERE payment_method = 'cash' AND DATE(payment_date) = $1 AND branch_id = $2), 0) -
        COALESCE((SELECT SUM(amount) FROM refunds WHERE refund_method = 'cash' AND DATE(created_at) = $1 AND branch_id = $2), 0)
      ) as cash_rev
    `, [today, branchId]);
    const cashRev = parseFloat(revRes.rows[0].cash_rev);

    // Compute Cash Expenditure
    const expRes = await client.query(`SELECT COALESCE(SUM(amount), 0) as cash_exp FROM expenditures WHERE payment_mode = 'cash' AND expense_date = $1 AND branch_id = $2`, [today, branchId]);
    const cashExp = parseFloat(expRes.rows[0].cash_exp);

    // Previous deposits today
    const depRes = await client.query(`SELECT COALESCE(SUM(deposited_amount), 0) as total_dep FROM cash_deposits WHERE DATE(deposit_date) = $1 AND branch_id = $2`, [today, branchId]);
    const prevDeposited = parseFloat(depRes.rows[0].total_dep);

    const availableCash = openingCash + cashRev - cashExp - prevDeposited;

    if (depAmt > availableCash) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, `Deposit amount (${depAmt}) cannot exceed available cash in drawer (${availableCash})`));
    }

    // Idempotency check: duplicate submission within 5 seconds
    const dupCheck = await client.query(`
      SELECT id FROM cash_deposits
      WHERE branch_id = $1 AND deposited_by = $2 AND deposited_amount = $3
        AND created_at >= NOW() - INTERVAL '5 seconds'
      LIMIT 1
    `, [branchId, depositedBy, depAmt]);

    if (dupCheck.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json(formatResponse(false, null, 'Duplicate cash deposit submission detected. Please wait a moment.'));
    }

    const totalDeposited = prevDeposited + depAmt;
    const closingCash = openingCash + cashRev - cashExp - totalDeposited;

    const result = await client.query(`
      INSERT INTO cash_deposits (
        deposit_date, opening_balance, cash_revenue, cash_expenditure, available_cash,
        deposited_amount, deposit_reference, deposited_by, closing_balance, branch_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING *, id as deposit_id
    `, [today, openingCash, cashRev, cashExp, availableCash, depAmt, deposit_reference || null, depositedBy, closingCash, branchId]);

    // Update cash ledger
    await client.query(`
      INSERT INTO cash_ledger (branch_id, ledger_date, opening_balance, cash_revenue, cash_expenditure, deposited_amount, closing_balance)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (branch_id, ledger_date)
      DO UPDATE SET
        deposited_amount = $6,
        closing_balance = $7
    `, [branchId, today, openingCash, cashRev, cashExp, totalDeposited, closingCash]);

    await client.query('COMMIT');
    res.locals.auditEntry = { module: 'PRO Accountant', action: 'Deposit Cash', recordId: result.rows[0].id, newValue: result.rows[0] };
    return res.status(201).json(formatResponse(true, result.rows[0], 'Cash deposit recorded successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('depositCash error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getDailyCashSummary(req, res) {
  try {
    const dateParam = req.query.date || new Date().toISOString().split('T')[0];
    const branchId = (req.user.role === 'super_admin' && req.query.branch_id) ? parseInt(req.query.branch_id) : (req.user.branch_id || 1);

    // Opening
    const prevRes = await db.query(`SELECT closing_balance FROM cash_ledger WHERE branch_id = $1 AND ledger_date < $2 ORDER BY ledger_date DESC LIMIT 1`, [branchId, dateParam]);
    const openingCash = prevRes.rows.length > 0 ? parseFloat(prevRes.rows[0].closing_balance) : 0.00;

    // Cash Revenue (net of cash refunds)
    const revRes = await db.query(`
      SELECT (
        COALESCE((SELECT SUM(amount) FROM payments WHERE payment_method = 'cash' AND DATE(payment_date) = $1 AND branch_id = $2), 0) -
        COALESCE((SELECT SUM(amount) FROM refunds WHERE refund_method = 'cash' AND DATE(created_at) = $1 AND branch_id = $2), 0)
      ) as cash_rev
    `, [dateParam, branchId]);
    const cashRev = parseFloat(revRes.rows[0].cash_rev);

    // Cash Expenditure
    const expRes = await db.query(`SELECT COALESCE(SUM(amount), 0) as cash_exp FROM expenditures WHERE payment_mode = 'cash' AND expense_date = $1 AND branch_id = $2`, [dateParam, branchId]);
    const cashExp = parseFloat(expRes.rows[0].cash_exp);

    const expectedCash = openingCash + cashRev - cashExp;

    // Cash Deposited
    const depRes = await db.query(`SELECT COALESCE(SUM(deposited_amount), 0) as total_dep FROM cash_deposits WHERE DATE(deposit_date) = $1 AND branch_id = $2`, [dateParam, branchId]);
    const cashDeposited = parseFloat(depRes.rows[0].total_dep);
    const closingCash = expectedCash - cashDeposited;

    // Method Breakdown (net of refunds)
    const methodRes = await db.query(`
      SELECT
        p.payment_method,
        (
          COALESCE(SUM(p.amount), 0) -
          COALESCE((SELECT SUM(r.amount) FROM refunds r WHERE r.refund_method = p.payment_method AND DATE(r.created_at) = $1 AND r.branch_id = $2), 0)
        ) as total
      FROM payments p
      WHERE DATE(p.payment_date) = $1 AND p.branch_id = $2
      GROUP BY p.payment_method
    `, [dateParam, branchId]);

    const breakdown = { cash: 0, card: 0, upi: 0, razorpay: 0, bajaj_pay: 0 };
    let grandTotal = 0;

    for (const r of methodRes.rows) {
      const val = Math.max(0, parseFloat(r.total));
      grandTotal += val;
      if (breakdown[r.payment_method] !== undefined) {
        breakdown[r.payment_method] = val;
      }
    }

    const summary = {
      date: dateParam,
      branch_id: branchId,
      opening_cash: openingCash,
      cash_revenue: cashRev,
      cash_expenditure: cashExp,
      expected_cash: expectedCash,
      cash_deposited: cashDeposited,
      closing_cash: closingCash,
      payment_method_breakdown: breakdown,
      grand_total: grandTotal
    };

    return res.json(formatResponse(true, summary, 'Daily cash summary retrieved successfully'));
  } catch (err) {
    console.error('getDailyCashSummary error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getGrandTotal(req, res) {
  try {
    const dateParam = req.query.date || new Date().toISOString().split('T')[0];
    const branchId = (req.user.role === 'super_admin' && req.query.branch_id) ? parseInt(req.query.branch_id) : (req.user.branch_id || 1);

    const result = await db.query(`
      SELECT (
        COALESCE((SELECT SUM(amount) FROM payments WHERE DATE(payment_date) = $1 AND branch_id = $2), 0) -
        COALESCE((SELECT SUM(amount) FROM refunds WHERE DATE(created_at) = $1 AND branch_id = $2), 0)
      ) as grand_total
    `, [dateParam, branchId]);

    return res.json(formatResponse(true, { date: dateParam, grand_total: Math.max(0, parseFloat(result.rows[0].grand_total)), branch_id: branchId }, 'Grand total retrieved successfully'));
  } catch (err) {
    console.error('getGrandTotal error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 12. Feedback & Complaints
async function createFeedback(req, res) {
  try {
    const { patient_id, category_type, description, rating, remarks } = req.body;
    if (!patient_id || !category_type || !description) {
      return res.status(400).json(formatResponse(false, null, 'patient_id, category_type, and description are required'));
    }

    const loggedBy = req.user.user_id;
    const result = await db.query(`
      INSERT INTO feedback_complaints (
        patient_id, kind, category_type, description, rating, remarks, logged_by, branch_id
      ) VALUES ($1, 'feedback', $2, $3, $4, $5, $6, 1)
      RETURNING *
    `, [patient_id, category_type, description, rating || null, remarks || null, loggedBy]);

    res.locals.auditEntry = { module: 'PRO Feedback', action: 'Record Feedback', recordId: result.rows[0].id, newValue: result.rows[0] };
    return res.status(201).json(formatResponse(true, result.rows[0], 'Patient feedback recorded successfully'));
  } catch (err) {
    console.error('createFeedback error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getFeedback(req, res) {
  try {
    const result = await db.query(`
      SELECT fc.*, p.full_name as patient_name
      FROM feedback_complaints fc
      JOIN patients p ON fc.patient_id = p.patient_id
      WHERE fc.kind = 'feedback'
      ORDER BY fc.id DESC
    `);
    return res.json(formatResponse(true, result.rows, 'Feedback list retrieved successfully'));
  } catch (err) {
    console.error('getFeedback error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function createComplaint(req, res) {
  try {
    const { patient_id, category_type, description, priority, assigned_to, remarks } = req.body;
    if (!patient_id || !category_type || !description) {
      return res.status(400).json(formatResponse(false, null, 'patient_id, category_type, and description are required'));
    }

    const loggedBy = req.user.user_id;
    const result = await db.query(`
      INSERT INTO feedback_complaints (
        patient_id, kind, category_type, description, priority, assigned_to, status, remarks, logged_by, branch_id
      ) VALUES ($1, 'complaint', $2, $3, $4, $5, 'open', $6, $7, 1)
      RETURNING *
    `, [patient_id, category_type, description, priority || 'normal', assigned_to || null, remarks || null, loggedBy]);

    res.locals.auditEntry = { module: 'PRO Complaints', action: 'Record Complaint', recordId: result.rows[0].id, newValue: result.rows[0] };
    return res.status(201).json(formatResponse(true, result.rows[0], 'Complaint recorded successfully'));
  } catch (err) {
    console.error('createComplaint error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function updateComplaint(req, res) {
  try {
    const id = parseInt(req.params.id);
    const { status, action_taken, resolution, remarks } = req.body;

    const result = await db.query(`
      UPDATE feedback_complaints
      SET status = COALESCE($1, status),
          action_taken = COALESCE($2, action_taken),
          resolution = COALESCE($3, resolution),
          remarks = COALESCE($4, remarks),
          updated_at = now()
      WHERE id = $5 AND kind = 'complaint'
      RETURNING *
    `, [status, action_taken, resolution, remarks, id]);

    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Complaint record not found'));
    }

    res.locals.auditEntry = { module: 'PRO Complaints', action: 'Update Complaint', recordId: id, newValue: result.rows[0] };
    return res.json(formatResponse(true, result.rows[0], 'Complaint updated successfully'));
  } catch (err) {
    console.error('updateComplaint error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getComplaints(req, res) {
  try {
    const result = await db.query(`
      SELECT fc.*, p.full_name as patient_name, u.full_name as assigned_to_name
      FROM feedback_complaints fc
      JOIN patients p ON fc.patient_id = p.patient_id
      LEFT JOIN users u ON fc.assigned_to = u.user_id
      WHERE fc.kind = 'complaint'
      ORDER BY fc.id DESC
    `);
    return res.json(formatResponse(true, result.rows, 'Complaints list retrieved successfully'));
  } catch (err) {
    console.error('getComplaints error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 13. PRO Completion & Pharmacy Handoff Checklist
async function evaluatePROChecklist(patientId) {
  const ptRes = await db.query(`SELECT patient_id, branch_id FROM patients WHERE patient_id = $1`, [patientId]);
  if (ptRes.rows.length === 0) {
    return null;
  }
  const patient = ptRes.rows[0];
  const scope = await buildPatientVisitScope(patientId);
  const activeVisit = scope.currentVisit;
  const activeAppt = scope.activeAppt;

  // 1. Doctor consultation completed check
  const consultRes = await db.query(`
    SELECT c.consultation_id, c.appointment_id, c.status, c.primary_diagnosis_text,
           c.chief_complaint, u.full_name as doctor_name
    FROM consultations c
    LEFT JOIN doctors d ON c.doctor_id = d.doctor_id
    LEFT JOIN users u ON d.user_id = u.user_id
    WHERE c.patient_id = $1 AND c.status = 'completed'
    ORDER BY
      CASE WHEN $2::int IS NOT NULL AND c.appointment_id = $2::int THEN 0 ELSE 1 END ASC,
      c.consultation_id DESC LIMIT 1
  `, [patientId, activeAppt?.appointment_id || null]);

  const apptCheckRes = await db.query(`
    SELECT a.appointment_id, a.status, u.full_name as doctor_name
    FROM appointments a
    LEFT JOIN doctors d ON a.doctor_id = d.doctor_id
    LEFT JOIN users u ON d.user_id = u.user_id
    WHERE a.patient_id = $1 AND a.status IN ('doctor_completed', 'pro_pending', 'pro_completed', 'completed')
    ORDER BY
      CASE WHEN $2::int IS NOT NULL AND a.appointment_id = $2::int THEN 0 ELSE 1 END ASC,
      a.appointment_id DESC LIMIT 1
  `, [patientId, activeAppt?.appointment_id || null]);

  const completedConsult = consultRes.rows[0] || null;
  const completedAppt = apptCheckRes.rows[0] || null;
  const doctorConsultationCompleted = !!(completedConsult || completedAppt);

  // 2. Clinical Diagnosis Reviewed check
  const diagRes = await db.query(`
    SELECT c.primary_diagnosis_text, c.secondary_diagnosis_text, c.primary_diagnosis_id
    FROM consultations c
    WHERE c.patient_id = $1 AND (c.primary_diagnosis_text IS NOT NULL OR c.primary_diagnosis_id IS NOT NULL OR c.secondary_diagnosis_text IS NOT NULL)
    ORDER BY
      CASE WHEN $2::int IS NOT NULL AND c.appointment_id = $2::int THEN 0 ELSE 1 END ASC,
      c.consultation_id DESC LIMIT 1
  `, [patientId, activeAppt?.appointment_id || null]);
  const diagnosisReviewed = diagRes.rows.length > 0;
  const diagnosisText = diagRes.rows[0]?.primary_diagnosis_text || diagRes.rows[0]?.secondary_diagnosis_text || null;

  // 3. Prescription Item Details Reviewed check (current visit when multi-visit; fallback only for single/legacy visit)
  const visitRx = activeVisit?.prescription || (scope.allAppts.length === 0 ? scope.allPrescs[0] : null);
  const prescriptionReviewed = Boolean(visitRx && Array.isArray(visitRx.items) && visitRx.items.length > 0);
  const prescriptionItemCount = prescriptionReviewed ? visitRx.items.length : 0;

  // 4. Treatment / Package Details Confirmed check (scoped to current visit)
  const visitTps = activeVisit ? activeVisit.treatment_plans : scope.allTreatmentPlans;
  const visitPkgs = activeVisit ? activeVisit.packages : scope.allPackages;
  const visitBillsAll = activeVisit
    ? activeVisit.bills
    : scope.allBills.filter(b => b.bill_type !== 'consultation' && !['refunded', 'cancelled'].includes(String(b.status || '').toLowerCase()));

  const treatmentPackageConfirmed = visitTps.length > 0 || visitPkgs.length > 0 || visitBillsAll.length > 0;

  // 5. Treatment / Package Invoice Generated check (strictly current visit non-consultation bill)
  const bills = visitBillsAll;
  const billingCompleted = bills.length > 0;
  const latestBill = bills[0] || null;
  const billIds = bills.map(b => b.bill_id);

  // 6. Payment or Outstanding Due Recorded check (strictly scoped to current visit's non-consultation bills)
  let netPaid = 0;
  let totalBilled = 0;
  let balanceDue = 0;
  let hasFormalDueRow = false;
  let latestBillPaid = 0;
  let latestBillDue = 0;

  if (billingCompleted) {
    totalBilled = roundMoney(bills.reduce((sum, b) => sum + parseFloat(b.final_amount || 0), 0));

    const payAggRes = await db.query(`
      SELECT
        COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.bill_id = ANY($1::int[]) AND py.status = 'success'), 0) -
        COALESCE((SELECT SUM(rf.amount) FROM refunds rf WHERE rf.bill_id = ANY($1::int[])), 0) AS net_paid,
        COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.bill_id = $2 AND py.status = 'success'), 0) -
        COALESCE((SELECT SUM(rf.amount) FROM refunds rf WHERE rf.bill_id = $2), 0) AS latest_net_paid
    `, [billIds, latestBill.bill_id]);

    netPaid = roundMoney(Math.max(0, parseFloat(payAggRes.rows[0]?.net_paid || 0)));
    latestBillPaid = roundMoney(Math.max(0, parseFloat(payAggRes.rows[0]?.latest_net_paid || 0)));

    const dueRes = await db.query(`
      SELECT id, bill_id, due_amount, status
      FROM due_patients
      WHERE patient_id = $1 AND bill_id = ANY($2::int[])
      ORDER BY id DESC
    `, [patientId, billIds]);

    const openDues = dueRes.rows.filter(d => String(d.status || '').toLowerCase() !== 'paid' && parseFloat(d.due_amount || 0) > 0);
    hasFormalDueRow = openDues.length > 0;
    balanceDue = Math.max(0, roundMoney(totalBilled - netPaid));
    latestBillDue = Math.max(0, roundMoney(parseFloat(latestBill.final_amount || 0) - latestBillPaid));
  }

  const paymentOrDueRecorded = Boolean(billingCompleted && (netPaid > 0 || hasFormalDueRow || totalBilled === 0));

  let paymentStatus = 'unbilled';
  if (billingCompleted) {
    if (balanceDue <= 0.01 && (netPaid > 0 || totalBilled === 0)) {
      paymentStatus = 'paid';
    } else if (netPaid > 0) {
      paymentStatus = 'partial';
    } else if (hasFormalDueRow) {
      paymentStatus = 'due_recorded';
    } else {
      paymentStatus = 'unpaid';
    }
  }

  const checklist = {
    doctor_consultation_completed: doctorConsultationCompleted,
    diagnosis_reviewed: diagnosisReviewed,
    prescription_reviewed: prescriptionReviewed,
    treatment_package_confirmed: treatmentPackageConfirmed,
    billing_completed: billingCompleted,
    payment_or_due_recorded: paymentOrDueRecorded
  };

  const metadata = {
    appointment_id: activeVisit?.appointment_id || null,
    doctor_name: completedConsult?.doctor_name || completedAppt?.doctor_name || null,
    diagnosis: diagnosisText,
    primary_diagnosis: diagnosisText,
    prescription_id: visitRx?.prescription_id || null,
    prescription_items_count: prescriptionItemCount,
    treatment_name: visitTps[0]?.treatment_name || visitPkgs[0]?.package_name || null,
    treatment_plans_count: visitTps.length,
    bill_id: latestBill?.bill_id || null,
    bill_number: latestBill?.bill_number || null,
    bill_final_amount: latestBill ? roundMoney(latestBill.final_amount) : 0,
    total_billed: totalBilled,
    payment_amount: latestBillPaid,
    due_amount: latestBillDue,
    total_paid: netPaid,
    balance_due: balanceDue,
    payment_status: paymentStatus
  };

  const allSatisfied = Object.values(checklist).every(val => val === true);

  return {
    patient,
    checklist,
    metadata,
    allSatisfied
  };
}

async function getPROChecklist(req, res) {
  try {
    const patientId = parseInt(req.params.id, 10);
    if (!patientId || isNaN(patientId)) {
      return res.status(400).json(formatResponse(false, null, 'Valid patient ID is required'));
    }

    const evaluated = await evaluatePROChecklist(patientId);
    if (!evaluated) {
      return res.status(404).json(formatResponse(false, null, 'Patient not found'));
    }
    if (isCrossBranchForbidden(req, evaluated.patient.branch_id)) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot access patient checklist from another branch'));
    }

    return res.json(formatResponse(true, {
      patient_id: patientId,
      checklist: evaluated.checklist,
      metadata: evaluated.metadata,
      ready_for_pro_completion: evaluated.allSatisfied
    }, 'PRO completion checklist retrieved successfully'));
  } catch (err) {
    console.error('getPROChecklist error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function completePRO(req, res) {
  try {
    const patientId = parseInt(req.params.id, 10);
    if (!patientId || isNaN(patientId)) {
      return res.status(400).json(formatResponse(false, null, 'Valid patient ID is required'));
    }

    const evaluated = await evaluatePROChecklist(patientId);
    if (!evaluated) {
      return res.status(404).json(formatResponse(false, null, 'Patient not found'));
    }
    if (isCrossBranchForbidden(req, evaluated.patient.branch_id)) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot complete PRO handoff for patient from another branch'));
    }

    const { checklist } = evaluated;
    const missingItems = [];
    if (!checklist.doctor_consultation_completed) missingItems.push('Doctor Consultation Completed');
    if (!checklist.billing_completed) missingItems.push('Treatment/Package billing invoice');
    if (!checklist.payment_or_due_recorded) missingItems.push('Payment collection or recorded outstanding due balance');

    if (missingItems.length > 0) {
      return res.status(422).json(formatResponse(false, {
        missing_items: missingItems,
        checklist
      }, `PRO completion checklist incomplete (${missingItems.join(', ')}). Please complete missing items before handoff to Pharmacy.`));
    }

    // Idempotent check: if already completed and no pending appointment remains, return existing without duplicate mutations
    const existingProCompleted = await db.query(`
      SELECT * FROM appointments
      WHERE patient_id = $1 AND status = 'pro_completed'
      ORDER BY appointment_id DESC LIMIT 1
    `, [patientId]);

    // Transition pending appointment status to pro_completed (preserving all due_patients records untouched)
    const apptRes = await db.query(`
      UPDATE appointments
      SET status = 'pro_completed', updated_at = now()
      WHERE patient_id = $1 AND status IN ('doctor_completed', 'pro_pending')
      RETURNING *
    `, [patientId]);

    const updatedAppt = apptRes.rows[0] || existingProCompleted.rows[0] || null;
    const alreadyCompleted = apptRes.rows.length === 0 && !!existingProCompleted.rows[0];

    if (!alreadyCompleted) {
      res.locals.auditEntry = { module: 'PRO Completion', action: 'Complete PRO Handoff', recordId: patientId, newValue: updatedAppt };
    }

    return res.json(formatResponse(true, {
      patient_id: patientId,
      appointment: updatedAppt,
      pharmacy_queue_status: 'unlocked',
      already_completed: alreadyCompleted,
      balance_due: evaluated.metadata.balance_due
    }, alreadyCompleted
      ? 'PRO handoff already completed for this patient. Prescription is in Pharmacy queue.'
      : 'PRO completion verified successfully. Prescription released to Pharmacy queue.'));
  } catch (err) {
    console.error('completePRO error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 13b. Dedicated Patient Operational History
async function getPatientHistory(req, res) {
  try {
    const patientId = parseInt(req.params.id);
    if (!patientId || isNaN(patientId)) {
      return res.status(400).json(formatResponse(false, null, 'Valid patient ID is required'));
    }

    const ptRes = await db.query(`SELECT * FROM patients WHERE patient_id = $1`, [patientId]);
    if (ptRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Patient not found'));
    }
    const patient = ptRes.rows[0];
    if (isCrossBranchForbidden(req, patient.branch_id)) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot access patient from another branch'));
    }

    // All Appointments
    const apptsRes = await db.query(`
      SELECT a.appointment_id, a.patient_id, a.doctor_id, a.appointment_date, a.appointment_time,
             a.appointment_type, a.status, a.created_at,
             u.full_name as doctor_name, d.specialization as doctor_specialization
      FROM appointments a
      LEFT JOIN doctors d ON a.doctor_id = d.doctor_id
      LEFT JOIN users u ON d.user_id = u.user_id
      WHERE a.patient_id = $1
      ORDER BY a.appointment_id DESC
    `, [patientId]);

    // All Consultations (confidentiality protected: doctor_notes stripped)
    const consultsRes = await db.query(`
      SELECT c.consultation_id, c.appointment_id, c.doctor_id, u.full_name as doctor_name,
             d.specialization as doctor_specialization,
             c.chief_complaint, c.symptoms, c.primary_diagnosis_text, c.secondary_diagnosis_text,
             c.diagnosis_description, c.investigations, c.followup_recommended,
             c.followup_recommended_date, c.followup_instructions, c.pro_required,
             c.pro_reason, c.status, c.created_at
      FROM consultations c
      LEFT JOIN doctors d ON c.doctor_id = d.doctor_id
      LEFT JOIN users u ON d.user_id = u.user_id
      WHERE c.patient_id = $1
      ORDER BY c.consultation_id DESC
    `, [patientId]);

    // All Prescriptions with Items & Dispensing Status
    const prescRes = await db.query(`
      SELECT p.id as prescription_id, p.appointment_id, p.consultation_id, p.created_at,
             p.pharmacy_status, u.full_name as doctor_name,
             COALESCE(
               json_agg(
                 json_build_object(
                   'id', pi.id,
                   'medicine_id', pi.medicine_id,
                   'medicine_name', mm.medicine_name,
                   'dosage', pi.dosage,
                   'frequency', pi.frequency,
                   'duration_days', pi.duration_days,
                   'quantity', pi.quantity,
                   'dispense_status', pi.dispense_status,
                   'dispensed_quantity', pi.dispensed_quantity
                 )
               ) FILTER (WHERE pi.id IS NOT NULL), '[]'::json
             ) as items
      FROM prescriptions p
      LEFT JOIN doctors d ON p.doctor_id = d.doctor_id
      LEFT JOIN users u ON d.user_id = u.user_id
      LEFT JOIN prescription_items pi ON p.id = pi.prescription_id
      LEFT JOIN medicine_master mm ON pi.medicine_id = mm.id
      WHERE p.patient_id = $1
      GROUP BY p.id, u.full_name
      ORDER BY p.id DESC
    `, [patientId]);

    // Treatment Plans
    const tpRes = await db.query(`
      SELECT tp.*, u.full_name as doctor_name
      FROM treatment_plans tp
      LEFT JOIN doctors d ON tp.doctor_id = d.doctor_id
      LEFT JOIN users u ON d.user_id = u.user_id
      WHERE tp.patient_id = $1
      ORDER BY tp.treatment_id DESC
    `, [patientId]);

    // Packages
    const pkgRes = await db.query(`SELECT * FROM packages WHERE patient_id = $1 ORDER BY package_id DESC`, [patientId]);

    // Bills with payments & dues
    const billsRes = await db.query(`
      SELECT b.*,
             COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.bill_id AND status = 'success'), 0) as paid_amount,
             COALESCE((SELECT due_amount FROM due_patients WHERE bill_id = b.bill_id AND status = 'pending' LIMIT 1), 0) as due_amount,
             u.full_name as created_by_name
      FROM bills b
      LEFT JOIN users u ON b.created_by = u.user_id
      WHERE b.patient_id = $1
      ORDER BY b.bill_id DESC
    `, [patientId]);

    // Payments
    const payRes = await db.query(`
      SELECT p.*, u.full_name as received_by_name
      FROM payments p
      LEFT JOIN users u ON p.received_by = u.user_id
      WHERE p.patient_id = $1
      ORDER BY p.payment_id DESC
    `, [patientId]);

    // Dues
    const duesRes = await db.query(`SELECT * FROM due_patients WHERE patient_id = $1 ORDER BY id DESC`, [patientId]);

    return res.json(formatResponse(true, {
      patient,
      appointments: apptsRes.rows,
      consultations: consultsRes.rows,
      prescriptions: prescRes.rows,
      treatment_plans: tpRes.rows,
      packages: pkgRes.rows,
      bills: billsRes.rows,
      payments: payRes.rows,
      dues: duesRes.rows
    }, 'Patient operational history retrieved successfully'));
  } catch (err) {
    console.error('getPatientHistory error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 13c. Authoritative Bill / Invoice Details
async function getBillDetails(req, res) {
  try {
    const billId = parseInt(req.params.id);
    if (!billId || isNaN(billId)) {
      return res.status(400).json(formatResponse(false, null, 'Valid bill ID is required'));
    }

    const billRes = await db.query(`
      SELECT b.*,
             p.full_name as patient_name, p.registration_id, p.mobile_number, p.alternate_mobile, p.age, p.gender,
             p.branch_id as patient_branch_id,
             COALESCE(p.village, p.mandal, 'Karimnagar') as patient_location,
             COALESCE(br.branch_name, 'Karimnagar Main Branch') as branch_name,
             COALESCE(br.branch_code, 'KRM001') as branch_code,
             br.address as branch_address,
             br.phone_number as branch_phone,
             br.email as branch_email,
             cp.coupon_code,
             COALESCE(doc_u.full_name, 'Doctor') as doctor_name,
             d.specialization as doctor_specialization,
             COALESCE(rec_u.full_name, rec_u.username, 'PRO Desk') as created_by_name,
             rec_u.employee_id as created_by_employee_id,
             pkg.from_date as package_from_date,
             pkg.to_date as package_to_date,
             pkg.duration_days as package_duration_days,
             pkg.to_date as renewal_date
      FROM bills b
      JOIN patients p ON b.patient_id = p.patient_id
      LEFT JOIN branches br ON COALESCE(b.branch_id, p.branch_id, 1) = br.branch_id
      LEFT JOIN coupons cp ON b.coupon_id = cp.id
      LEFT JOIN doctors d ON b.doctor_id = d.doctor_id
      LEFT JOIN users doc_u ON d.user_id = doc_u.user_id
      LEFT JOIN users rec_u ON b.created_by = rec_u.user_id
      LEFT JOIN packages pkg ON b.package_id = pkg.package_id
      WHERE b.bill_id = $1
    `, [billId]);

    if (billRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Bill not found'));
    }

    const bill = billRes.rows[0];
    if (isCrossBranchForbidden(req, bill.branch_id || bill.patient_branch_id)) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot access invoice from another branch'));
    }

    // Fetch line items from bill_items
    const itemsRes = await db.query(`
      SELECT id, charge_type, description, amount
      FROM bill_items
      WHERE bill_id = $1
      ORDER BY id ASC
    `, [billId]);

    // Fetch payments with cashier name
    const paymentsRes = await db.query(`
      SELECT py.payment_id, py.payment_method, py.amount, py.payment_date, py.status, py.received_by,
             COALESCE(pu.full_name, pu.username) as received_by_name,
             pu.employee_id as received_by_employee_id
      FROM payments py
      LEFT JOIN users pu ON py.received_by = pu.user_id
      WHERE py.bill_id = $1 AND py.status = 'success'
      ORDER BY py.payment_id ASC
    `, [billId]);

    // Fetch dues
    const dueRes = await db.query(`
      SELECT id as due_id, due_amount, due_date, status
      FROM due_patients
      WHERE bill_id = $1
      ORDER BY id DESC LIMIT 1
    `, [billId]);

    const totalPaid = paymentsRes.rows.reduce((sum, p) => sum + parseFloat(p.amount || 0), 0);
    const finalAmount = parseFloat(bill.final_amount || 0);
    const remainingDue = dueRes.rows.length > 0 ? parseFloat(dueRes.rows[0].due_amount) : Math.max(0, finalAmount - totalPaid);
    const latestPayment = paymentsRes.rows[paymentsRes.rows.length - 1] || null;
    const cashierName = latestPayment?.received_by_name || bill.created_by_name || 'PRO Desk';

    const hsRes = await db.query(
      `SELECT setting_key, setting_value FROM hospital_settings WHERE setting_key IN ('hospital_address', 'hospital_phone', 'hospital_email')`
    );
    const settingsOverride = {};
    hsRes.rows.forEach((r) => { settingsOverride[r.setting_key] = r.setting_value; });

    const invoiceData = {
      ...bill,
      ...sanitizeBranchContact(bill, settingsOverride),
      items: itemsRes.rows.length > 0 ? itemsRes.rows : [
        { id: 1, charge_type: bill.bill_type === 'treatment' ? 'Treatment' : 'Package', description: `${bill.bill_type.toUpperCase()} Charges`, amount: bill.amount }
      ],
      payments: paymentsRes.rows,
      cashier_name: cashierName,
      paid_amount: totalPaid,
      due_amount: remainingDue,
      payment_status: remainingDue <= 0 ? 'paid' : totalPaid > 0 ? 'partial' : 'unpaid'
    };

    return res.json(formatResponse(true, invoiceData, 'Bill details retrieved successfully'));
  } catch (err) {
    console.error('getBillDetails error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 13d. PRO Operational Reports
async function getOperationalReports(req, res) {
  try {
    const branchId = req.user.branch_id || 1;
    const { from_date, to_date, bill_type, payment_method } = req.query;

    let billDateCond = '';
    const billParams = [branchId];
    if (from_date) {
      billParams.push(from_date);
      billDateCond += ` AND DATE(b.created_at) >= $${billParams.length}`;
    }
    if (to_date) {
      billParams.push(to_date);
      billDateCond += ` AND DATE(b.created_at) <= $${billParams.length}`;
    }
    if (bill_type && bill_type !== 'all') {
      billParams.push(bill_type);
      billDateCond += ` AND b.bill_type = $${billParams.length}`;
    }

    // Bills Summary
    const billsRes = await db.query(`
      SELECT b.bill_id, b.bill_number, b.patient_id, b.bill_type, b.final_amount, b.created_at,
             p.full_name as patient_name, p.registration_id,
             COALESCE(doc_u.full_name, 'Doctor') as doctor_name,
             COALESCE((SELECT SUM(amount) FROM payments WHERE bill_id = b.bill_id AND status = 'success'), 0) as paid_amount
      FROM bills b
      JOIN patients p ON b.patient_id = p.patient_id
      LEFT JOIN doctors d ON b.doctor_id = d.doctor_id
      LEFT JOIN users doc_u ON d.user_id = doc_u.user_id
      WHERE b.branch_id = $1 ${billDateCond}
      ORDER BY b.bill_id DESC
      LIMIT 100
    `, billParams);

    // Authoritative totals from Postgres
    const totalBilledRes = await db.query(`
      SELECT COALESCE(SUM(b.final_amount), 0) as total_billed, COUNT(*) as bills_count
      FROM bills b
      WHERE b.branch_id = $1 ${billDateCond}
    `, billParams);

    // Payments Summary
    let payDateCond = '';
    const payParams = [branchId];
    if (from_date) {
      payParams.push(from_date);
      payDateCond += ` AND DATE(py.payment_date) >= $${payParams.length}`;
    }
    if (to_date) {
      payParams.push(to_date);
      payDateCond += ` AND DATE(py.payment_date) <= $${payParams.length}`;
    }
    if (payment_method && payment_method !== 'all') {
      payParams.push(payment_method);
      payDateCond += ` AND py.payment_method = $${payParams.length}`;
    }

    const totalCollectedRes = await db.query(`
      SELECT COALESCE(SUM(py.amount), 0) as total_collected, COUNT(*) as payments_count
      FROM payments py
      WHERE py.branch_id = $1 AND py.status = 'success' ${payDateCond}
    `, payParams);

    // Method breakdown
    const methodBreakdownRes = await db.query(`
      SELECT py.payment_method, COALESCE(SUM(py.amount), 0) as amount, COUNT(*) as count
      FROM payments py
      WHERE py.branch_id = $1 AND py.status = 'success' ${payDateCond}
      GROUP BY py.payment_method
    `, payParams);

    // Category breakdown
    const categoryBreakdownRes = await db.query(`
      SELECT b.bill_type, COALESCE(SUM(b.final_amount), 0) as amount, COUNT(*) as count
      FROM bills b
      WHERE b.branch_id = $1 ${billDateCond}
      GROUP BY b.bill_type
    `, billParams);

    // Total Due
    const totalDueRes = await db.query(`
      SELECT COALESCE(SUM(due_amount), 0) as total_due, COUNT(*) as due_count
      FROM due_patients
      WHERE branch_id = $1 AND status = 'pending'
    `, [branchId]);

    // Volume stats
    const proCompletedRes = await db.query(`
      SELECT COUNT(*) as count FROM appointments WHERE branch_id = $1 AND status = 'pro_completed'
    `, [branchId]);

    const report = {
      summary: {
        total_billed: parseFloat(totalBilledRes.rows[0].total_billed),
        bills_count: parseInt(totalBilledRes.rows[0].bills_count),
        total_collected: parseFloat(totalCollectedRes.rows[0].total_collected),
        payments_count: parseInt(totalCollectedRes.rows[0].payments_count),
        total_due: parseFloat(totalDueRes.rows[0].total_due),
        due_count: parseInt(totalDueRes.rows[0].due_count),
        pro_completed_count: parseInt(proCompletedRes.rows[0].count)
      },
      category_breakdown: categoryBreakdownRes.rows.map(r => ({
        category: r.bill_type,
        amount: parseFloat(r.amount),
        count: parseInt(r.count)
      })),
      payment_methods: methodBreakdownRes.rows.map(r => ({
        method: r.payment_method,
        amount: parseFloat(r.amount),
        count: parseInt(r.count)
      })),
      bills: billsRes.rows
    };

    return res.json(formatResponse(true, report, 'PRO operational report retrieved successfully'));
  } catch (err) {
    console.error('getOperationalReports error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 14. PRO Profile
async function getProfile(req, res) {
  try {
    const userId = req.user.user_id;
    const result = await db.query(`
      SELECT u.user_id, u.employee_id, u.full_name, u.username, u.mobile_number, u.email,
             u.gender, to_char(u.date_of_joining, 'YYYY-MM-DD') as date_of_joining,
             u.department, u.designation, u.profile_photo as photo_url, u.profile_photo, u.role, u.status, u.branch_id,
             b.branch_name, b.branch_code
      FROM users u
      LEFT JOIN branches b ON u.branch_id = b.branch_id
      WHERE u.user_id = $1
    `, [userId]);

    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'PRO user profile not found'));
    }

    const profileData = result.rows[0];

    // Fetch dynamic permissions from pro_manager_permissions table
    const permRes = await db.query(`
      SELECT * FROM pro_manager_permissions WHERE user_id = $1
    `, [userId]);

    let permissions = [];
    if (permRes.rows.length > 0) {
      const p = permRes.rows[0];
      if (p.counselling) permissions.push('Prescription & Treatment Review');
      if (p.renewals) permissions.push('Treatment Package Enrollments');
      if (p.billing) permissions.push('Patient Billing & Invoicing (Non-consultation)');
      if (p.payment) permissions.push('Payment Collection & Attribution');
      if (p.accountant) permissions.push('Cash Drawer Reconciliation & Bank Deposits');
      if (p.crm || p.followup) permissions.push('CRM Patient Calling & Follow-up Scheduling');
      if (p.billing) permissions.push('Prescription Modifications (Days / Quantity)');
      if (p.billing && p.payment) permissions.push('PRO Completion & Pharmacy Queue Release');
      profileData.module_permissions = p;
    } else {
      // Role default permissions if no individual override exists
      permissions = [
        'Prescription & Treatment Review',
        'Treatment Package Enrollments',
        'Patient Billing & Invoicing (Non-consultation)',
        'Payment Collection & Attribution',
        'Cash Drawer Reconciliation & Bank Deposits',
        'CRM Patient Calling & Follow-up Scheduling',
        'Prescription Modifications (Days / Quantity)',
        'PRO Completion & Pharmacy Queue Release'
      ];
      profileData.module_permissions = null;
    }

    profileData.permissions = permissions;

    return res.json(formatResponse(true, profileData, 'PRO profile retrieved successfully'));
  } catch (err) {
    console.error('getProfile error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function updateProfile(req, res) {
  try {
    const userId = req.user.user_id;
    const { mobile_number, email } = req.body;

    const hasMobile = mobile_number !== undefined && mobile_number !== null && String(mobile_number).trim() !== '';
    const hasEmail = email !== undefined && email !== null && String(email).trim() !== '';

    if (!hasMobile && !hasEmail) {
      return res.status(400).json(formatResponse(false, null, 'At least one contact field (mobile number or email) must be provided'));
    }

    let cleanMobile = null;
    if (hasMobile) {
      cleanMobile = String(mobile_number).trim().replace(/\D/g, '');
      if (cleanMobile.length === 12 && cleanMobile.startsWith('91')) cleanMobile = cleanMobile.slice(2);
      if (!/^[0-9]{10}$/.test(cleanMobile)) {
        return res.status(400).json(formatResponse(false, null, 'Mobile number must be exactly 10 digits'));
      }
      const dupMobile = await db.query('SELECT user_id FROM users WHERE mobile_number = $1 AND user_id != $2', [cleanMobile, userId]);
      if (dupMobile.rows.length > 0) {
        return res.status(400).json(formatResponse(false, null, 'Mobile number already exists'));
      }
    }

    let cleanEmail = null;
    if (hasEmail) {
      cleanEmail = String(email).trim().toLowerCase();
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(cleanEmail)) {
        return res.status(400).json(formatResponse(false, null, 'Invalid email format'));
      }
      const dupEmail = await db.query('SELECT user_id FROM users WHERE LOWER(email) = $1 AND user_id != $2', [cleanEmail, userId]);
      if (dupEmail.rows.length > 0) {
        return res.status(409).json(formatResponse(false, null, 'Email address is already registered to another account'));
      }
    }

    // PRO can update personal contact details (mobile_number, email). Professional fields are admin-managed.
    const result = await db.query(`
      UPDATE users
      SET mobile_number = COALESCE($1, mobile_number),
          email = COALESCE($2, email),
          updated_at = now()
      WHERE user_id = $3
      RETURNING user_id, employee_id, full_name, username, mobile_number, email, role, status
    `, [cleanMobile, cleanEmail, userId]);

    res.locals.auditEntry = { module: 'PRO Profile', action: 'Update Contact Details', recordId: userId, newValue: result.rows[0] };
    return res.json(formatResponse(true, result.rows[0], 'PRO contact details updated successfully'));
  } catch (err) {
    console.error('updateProfile error:', err);
    if (err.code === '23505') {
      return res.status(400).json(formatResponse(false, null, 'Mobile number already exists'));
    }
    if (err.code === '22001') {
      return res.status(400).json(formatResponse(false, null, 'Input value exceeds maximum allowed character length'));
    }
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

module.exports = {
  getDashboard,
  getPatientQueue,
  getCompletedVisitRecord,
  searchPatients,
  getPatientOverview,
  createCounselling,
  getCounsellingHistory,
  createPackage,
  getPackages,
  updatePackage,
  updatePackageStatus,
  reportPackageMistake,
  dismissPackageRxNote,
  superAdminFixPackage,
  getPrescriptionDetails,
  modifyPrescriptionItem,
  getPrescriptionItemModifications,
  createBill,
  getPendingBills,
  getPaidBills,
  getPartialDueBills,
  getBillingHistory,
  recordPayment,
  refundPayment,
  getRefunds,
  getRefundById,
  getTodayPayments,
  getDueCollections,
  getPaymentHistory,
  reportPaymentMistake,
  superAdminFixPayment,
  createCall,
  getTodayCalls,
  createFollowup,
  getFollowups,
  updateFollowupStatus,
  getRenewalsQueue,
  createRenewal,
  getDuePatients,
  getACQPatients,
  updateACQPatient,
  getOCNRPatients,
  createOCNRPatient,
  getMyTasks,
  completeTask,
  rescheduleTask,
  getOpeningBalance,
  getCashRevenue,
  createExpenditure,
  getClosingBalance,
  depositCash,
  getDailyCashSummary,
  getGrandTotal,
  createFeedback,
  getFeedback,
  createComplaint,
  updateComplaint,
  getComplaints,
  getPROChecklist,
  completePRO,
  getPatientHistory,
  getTreatmentPlansForBilling,
  getBillDetails,
  getOperationalReports,
  getProfile,
  updateProfile
};
