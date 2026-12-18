const db = require('../db');
const { formatResponse } = require('../utils/helpers');

async function getTargets(req, res) {
  try {
    const { month, year } = req.query;
    const now = new Date();
    const targetMonth = month ? parseInt(month) : now.getMonth() + 1;
    const targetYear = year ? parseInt(year) : now.getFullYear();
    const branchId = req.user.branch_id || 1;

    const targetRes = await db.query(
      `SELECT * FROM targets WHERE branch_id = $1 AND month = $2 AND year = $3`,
      [branchId, targetMonth, targetYear]
    );

    const target = targetRes.rows[0] || {
      month: targetMonth,
      year: targetYear,
      overall_target: 0,
      enquiry_target: 0,
      unit_target: 0,
      allow_unallocated: false
    };

    // Calculate achieved
    const monthRevRes = await db.query(`
      SELECT COALESCE(SUM(p.amount), 0) as total
      FROM payments p
      WHERE p.branch_id = $1 AND EXTRACT(MONTH FROM p.payment_date) = $2 AND EXTRACT(YEAR FROM p.payment_date) = $3 AND p.status = 'success'
    `, [branchId, targetMonth, targetYear]);
    const overallAchieved = parseFloat(monthRevRes.rows[0].total);

    const enquiryRevRes = await db.query(`
      SELECT COALESCE(SUM(p.amount), 0) as total
      FROM payments p
      JOIN bills b ON p.bill_id = b.bill_id
      JOIN patients pt ON b.patient_id = pt.patient_id
      WHERE p.branch_id = $1 AND EXTRACT(MONTH FROM p.payment_date) = $2 AND EXTRACT(YEAR FROM p.payment_date) = $3 AND pt.patient_type = 'new' AND p.status = 'success'
    `, [branchId, targetMonth, targetYear]);
    const enquiryAchieved = parseFloat(enquiryRevRes.rows[0].total);
    const unitAchieved = Math.max(0, overallAchieved - enquiryAchieved);

    const overallTarget = parseFloat(target.overall_target);
    const enquiryTarget = parseFloat(target.enquiry_target);
    const unitTarget = parseFloat(target.unit_target);

    return res.json(formatResponse(true, {
      month: targetMonth,
      year: targetYear,
      overall: {
        target: overallTarget,
        achieved: overallAchieved,
        remaining: Math.max(0, overallTarget - overallAchieved),
        achievement_pct: overallTarget > 0 ? parseFloat(((overallAchieved / overallTarget) * 100).toFixed(2)) : 0
      },
      enquiry: {
        target: enquiryTarget,
        achieved: enquiryAchieved,
        remaining: Math.max(0, enquiryTarget - enquiryAchieved),
        achievement_pct: enquiryTarget > 0 ? parseFloat(((enquiryAchieved / enquiryTarget) * 100).toFixed(2)) : 0
      },
      unit: {
        target: unitTarget,
        achieved: unitAchieved,
        remaining: Math.max(0, unitTarget - unitAchieved),
        achievement_pct: unitTarget > 0 ? parseFloat(((unitAchieved / unitTarget) * 100).toFixed(2)) : 0
      }
    }, 'Targets retrieved successfully'));
  } catch (err) {
    console.error('getTargets error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function setTarget(req, res) {
  try {
    const { month, year, overall_target, enquiry_target, unit_target, allow_unallocated } = req.body;

    if (!month || !year || overall_target === undefined || enquiry_target === undefined || unit_target === undefined) {
      return res.status(400).json(formatResponse(false, null, 'Month, year, overall_target, enquiry_target, and unit_target are required'));
    }

    const overall = parseFloat(overall_target);
    const enquiry = parseFloat(enquiry_target);
    const unit = parseFloat(unit_target);
    const allowUnallocated = !!allow_unallocated;

    // Validation: Enquiry Target + Unit Target = Overall Target
    if (!allowUnallocated && (enquiry + unit !== overall)) {
      return res.status(400).json(formatResponse(
        false,
        null,
        `Target validation failed: Enquiry Target (${enquiry}) + Unit Target (${unit}) = ${enquiry + unit}, which does not match Overall Target (${overall}). Set allow_unallocated = true to allow mismatch.`
      ));
    }

    const branchId = req.user.branch_id || 1;

    const result = await db.query(`
      INSERT INTO targets (month, year, overall_target, enquiry_target, unit_target, allow_unallocated, branch_id, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (month, year, branch_id)
      DO UPDATE SET overall_target = $3, enquiry_target = $4, unit_target = $5, allow_unallocated = $6, updated_at = now()
      RETURNING *
    `, [month, year, overall, enquiry, unit, allowUnallocated, branchId, req.user.user_id]);

    res.locals.auditEntry = { module: 'Target Management', action: 'Set Monthly Target', recordId: result.rows[0].target_id, newValue: result.rows[0] };
    return res.status(201).json(formatResponse(true, result.rows[0], 'Monthly target set successfully'));
  } catch (err) {
    console.error('setTarget error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function setDoctorTarget(req, res) {
  try {
    const { doctor_id, month, year, enquiry_target, unit_target, referral_target, revenue_target } = req.body;
    if (!doctor_id || !month || !year) {
      return res.status(400).json(formatResponse(false, null, 'doctor_id, month, and year are required'));
    }

    const docId = parseInt(doctor_id);
    const targetMonth = parseInt(month);
    const targetYear = parseInt(year);

    if (isNaN(docId) || isNaN(targetMonth) || isNaN(targetYear)) {
      return res.status(400).json(formatResponse(false, null, 'Invalid doctor_id, month, or year'));
    }

    if (targetMonth < 1 || targetMonth > 12) {
      return res.status(400).json(formatResponse(false, null, 'Month must be between 1 and 12'));
    }

    const docCheck = await db.query(`SELECT doctor_id, user_id, status FROM doctors WHERE doctor_id = $1`, [docId]);
    if (docCheck.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Doctor not found'));
    }

    const numEnquiry = Math.max(0, parseFloat(enquiry_target || 0));
    const numUnit = Math.max(0, parseFloat(unit_target || 0));
    const numReferral = Math.max(0, parseFloat(referral_target || 0));
    const numRevenue = parseFloat(revenue_target) > 0 ? parseFloat(revenue_target) : (numEnquiry + numUnit);

    // Fetch existing target for audit diff
    const oldTargetRes = await db.query(
      `SELECT * FROM doctor_targets WHERE doctor_id = $1 AND month = $2 AND year = $3`,
      [docId, targetMonth, targetYear]
    );
    const oldTarget = oldTargetRes.rows[0] || null;

    const result = await db.query(`
      INSERT INTO doctor_targets (doctor_id, month, year, enquiry_target, unit_target, referral_target, revenue_target)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (doctor_id, month, year)
      DO UPDATE SET enquiry_target = $4, unit_target = $5, referral_target = $6, revenue_target = $7, updated_at = now()
      RETURNING *
    `, [
      docId, targetMonth, targetYear,
      numEnquiry, numUnit, numReferral, numRevenue
    ]);

    res.locals.auditEntry = {
      module: 'Target Management',
      action: oldTarget ? 'Update Doctor Target' : 'Set Doctor Target',
      recordId: result.rows[0].id,
      oldValue: oldTarget,
      newValue: result.rows[0]
    };

    return res.status(201).json(formatResponse(true, result.rows[0], 'Doctor target saved successfully'));
  } catch (err) {
    console.error('setDoctorTarget error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getDoctorPerformance(req, res) {
  try {
    const { month, year } = req.query;
    const now = new Date();
    const targetMonth = month ? parseInt(month) : now.getMonth() + 1;
    const targetYear = year ? parseInt(year) : now.getFullYear();
    const branchId = req.user.branch_id || 1;

    const query = `
      SELECT d.doctor_id, d.doctor_code, u.employee_id, u.full_name as doctor_name,
             d.qualification, d.specialization, d.status as doctor_status,
             br.branch_name, br.branch_code,
             COALESCE(dt.enquiry_target, 0) as enquiry_target,
             COALESCE(dt.unit_target, 0) as unit_target,
             COALESCE(dt.referral_target, 0) as referral_target,
             COALESCE(dt.revenue_target, 0) as revenue_target,
             COALESCE(rev.enquiry_achieved, 0) as enquiry_achieved,
             COALESCE(rev.direct_unit_achieved, 0) as direct_unit_achieved,
             COALESCE(rev.referral_achieved, 0) as referral_achieved,
             COALESCE(rev.total_achieved, 0) as achieved_revenue
      FROM doctors d
      JOIN users u ON d.user_id = u.user_id
      LEFT JOIN branches br ON d.branch_id = br.branch_id
      LEFT JOIN doctor_targets dt ON d.doctor_id = dt.doctor_id AND dt.month = $2 AND dt.year = $3
      LEFT JOIN (
        SELECT 
          b.doctor_id,
          COALESCE(SUM(CASE 
            WHEN (EXISTS (SELECT 1 FROM referrals r WHERE r.patient_id = pt.patient_id) OR COALESCE(pt.source, '') ILIKE '%referral%') 
            THEN p.amount ELSE 0 END), 0) as referral_achieved,
          COALESCE(SUM(CASE 
            WHEN NOT (EXISTS (SELECT 1 FROM referrals r WHERE r.patient_id = pt.patient_id) OR COALESCE(pt.source, '') ILIKE '%referral%') AND pt.patient_type = 'new' 
            THEN p.amount ELSE 0 END), 0) as enquiry_achieved,
          COALESCE(SUM(CASE 
            WHEN NOT (EXISTS (SELECT 1 FROM referrals r WHERE r.patient_id = pt.patient_id) OR COALESCE(pt.source, '') ILIKE '%referral%') AND pt.patient_type != 'new' 
            THEN p.amount ELSE 0 END), 0) as direct_unit_achieved,
          COALESCE(SUM(p.amount), 0) as total_achieved
        FROM payments p
        JOIN bills b ON p.bill_id = b.bill_id
        JOIN patients pt ON b.patient_id = pt.patient_id
        WHERE p.status = 'success'
          AND EXTRACT(MONTH FROM p.payment_date) = $2
          AND EXTRACT(YEAR FROM p.payment_date) = $3
        GROUP BY b.doctor_id
      ) rev ON d.doctor_id = rev.doctor_id
      WHERE d.branch_id = $1
      ORDER BY d.doctor_id ASC
    `;

    const result = await db.query(query, [branchId, targetMonth, targetYear]);
    const performanceList = result.rows.map(r => {
      const enquiryTarget = parseFloat(r.enquiry_target);
      const unitTarget = parseFloat(r.unit_target);
      const referralTarget = parseFloat(r.referral_target);
      const revenueTarget = parseFloat(r.revenue_target) || (enquiryTarget + unitTarget);

      const enquiryAchieved = parseFloat(r.enquiry_achieved);
      const directUnitAchieved = parseFloat(r.direct_unit_achieved);
      const referralAchieved = parseFloat(r.referral_achieved);

      // Business Rule: Referral revenue contributes to Unit Target Achievement
      const unitAchieved = directUnitAchieved + referralAchieved;
      // Total revenue achieved = Enquiry + Unit (referral counted once inside unit)
      const achievedRevenue = enquiryAchieved + unitAchieved;

      return {
        doctor_id: r.doctor_id,
        doctor_code: r.doctor_code || `DOC-${r.employee_id || r.doctor_id}`,
        employee_id: r.employee_id,
        doctor_name: r.doctor_name,
        qualification: r.qualification || 'Homeopathy Specialist',
        specialization: r.specialization,
        doctor_status: r.doctor_status,
        branch_name: r.branch_name || 'Karimnagar Main Branch',
        branch_code: r.branch_code || 'KRM001',
        month: targetMonth,
        year: targetYear,
        enquiry_target: enquiryTarget,
        enquiry_achieved: enquiryAchieved,
        enquiry_pct: enquiryTarget > 0 ? parseFloat(((enquiryAchieved / enquiryTarget) * 100).toFixed(2)) : 0,
        unit_target: unitTarget,
        direct_unit_achieved: directUnitAchieved,
        referral_target: referralTarget,
        referral_achieved: referralAchieved,
        referral_pct: referralTarget > 0 ? parseFloat(((referralAchieved / referralTarget) * 100).toFixed(2)) : 0,
        unit_achieved: unitAchieved,
        unit_pct: unitTarget > 0 ? parseFloat(((unitAchieved / unitTarget) * 100).toFixed(2)) : 0,
        revenue_target: revenueTarget,
        achieved_revenue: achievedRevenue,
        achievement_pct: revenueTarget > 0 ? parseFloat(((achievedRevenue / revenueTarget) * 100).toFixed(2)) : 0
      };
    });

    return res.json(formatResponse(true, performanceList, 'Doctor performance report retrieved successfully'));
  } catch (err) {
    console.error('getDoctorPerformance error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getTargetBreakdown(req, res) {
  try {
    const { month, year } = req.query;
    const now = new Date();
    const targetMonth = month ? parseInt(month, 10) : now.getMonth() + 1;
    const targetYear = year ? parseInt(year, 10) : now.getFullYear();
    const branchId = req.user.branch_id || 1;

    const [paymentsRes, duesRes] = await Promise.all([
      db.query(`
        SELECT
          p.payment_id,
          p.amount,
          p.payment_method,
          p.payment_date,
          b.bill_id,
          b.bill_number,
          b.bill_type,
          pk.package_name,
          pt.patient_id,
          pt.full_name as patient_name,
          pt.registration_id,
          COALESCE(pt.patient_type::text, 'existing') as patient_type
        FROM payments p
        LEFT JOIN bills b ON p.bill_id = b.bill_id
        LEFT JOIN packages pk ON b.package_id = pk.package_id
        LEFT JOIN patients pt ON COALESCE(b.patient_id, p.patient_id) = pt.patient_id
        WHERE p.branch_id = $1
          AND EXTRACT(MONTH FROM p.payment_date) = $2
          AND EXTRACT(YEAR FROM p.payment_date) = $3
          AND p.status = 'success'
        ORDER BY p.payment_date DESC, p.payment_id DESC
      `, [branchId, targetMonth, targetYear]),
      db.query(`
        SELECT
          d.id as due_id,
          d.due_amount,
          d.status as due_status,
          d.created_at,
          b.bill_id,
          b.bill_number,
          b.bill_type,
          b.final_amount,
          pk.package_name,
          pt.patient_id,
          pt.full_name as patient_name,
          pt.registration_id,
          COALESCE(pt.patient_type::text, 'existing') as patient_type
        FROM due_patients d
        JOIN bills b ON d.bill_id = b.bill_id
        JOIN patients pt ON d.patient_id = pt.patient_id
        LEFT JOIN packages pk ON b.package_id = pk.package_id
        WHERE b.branch_id = $1
          AND d.due_amount > 0
        ORDER BY d.id DESC
      `, [branchId])
    ]);

    return res.json(formatResponse(true, {
      month: targetMonth,
      year: targetYear,
      payments: paymentsRes.rows,
      pending_dues: duesRes.rows
    }, 'Target breakdown retrieved successfully'));
  } catch (err) {
    console.error('getTargetBreakdown error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

module.exports = {
  getTargets,
  setTarget,
  setDoctorTarget,
  getDoctorPerformance,
  getTargetBreakdown
};
