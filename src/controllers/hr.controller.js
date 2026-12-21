const db = require('../db');
const { formatResponse } = require('../utils/helpers');

const VALID_ATTENDANCE_STATUSES = ['present', 'half_day', 'casual_leave', 'absent', 'holiday'];

let tablesEnsured = false;
async function ensureHrTables() {
  if (tablesEnsured) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS staff_attendance (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      branch_id INTEGER NOT NULL DEFAULT 1,
      attendance_date DATE NOT NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'present',
      remarks TEXT,
      marked_by INTEGER REFERENCES users(user_id),
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE (user_id, attendance_date)
    );

    CREATE TABLE IF NOT EXISTS staff_salary_configs (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(user_id) ON DELETE CASCADE,
      branch_id INTEGER NOT NULL DEFAULT 1,
      monthly_salary NUMERIC(12,2) NOT NULL DEFAULT 0,
      casual_leaves_per_month INTEGER NOT NULL DEFAULT 1,
      bank_account TEXT,
      updated_by INTEGER REFERENCES users(user_id),
      updated_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS staff_payrolls (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      branch_id INTEGER NOT NULL DEFAULT 1,
      month INTEGER NOT NULL,
      year INTEGER NOT NULL,
      days_in_month INTEGER NOT NULL,
      present_days INTEGER NOT NULL DEFAULT 0,
      half_days INTEGER NOT NULL DEFAULT 0,
      holiday_days INTEGER NOT NULL DEFAULT 0,
      casual_leave_days INTEGER NOT NULL DEFAULT 0,
      approved_leave_days INTEGER NOT NULL DEFAULT 0,
      absent_days INTEGER NOT NULL DEFAULT 0,
      allowed_casual_leaves INTEGER NOT NULL DEFAULT 1,
      excess_leave_days INTEGER NOT NULL DEFAULT 0,
      lop_days NUMERIC(6,1) NOT NULL DEFAULT 0,
      base_salary NUMERIC(12,2) NOT NULL DEFAULT 0,
      lop_deduction NUMERIC(12,2) NOT NULL DEFAULT 0,
      bonus_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
      other_deduction NUMERIC(12,2) NOT NULL DEFAULT 0,
      net_salary NUMERIC(12,2) NOT NULL DEFAULT 0,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      payment_method VARCHAR(30),
      payment_reference VARCHAR(120),
      payment_date DATE,
      remarks TEXT,
      paid_by INTEGER REFERENCES users(user_id),
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE (user_id, month, year)
    );

    ALTER TABLE staff_payrolls ADD COLUMN IF NOT EXISTS half_days INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE staff_payrolls ALTER COLUMN lop_days TYPE NUMERIC(6,1);
  `);
  tablesEnsured = true;
}

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

function getDaysInMonth(month, year) {
  return new Date(year, month, 0).getDate();
}

function enumerateMonthApprovedLeaveDates(leaveRows, month, year) {
  const daysCount = getDaysInMonth(month, year);
  const monthStart = new Date(Date.UTC(year, month - 1, 1));
  const monthEnd = new Date(Date.UTC(year, month - 1, daysCount));
  const byUser = new Map();

  for (const lv of leaveRows) {
    const f = new Date(`${String(lv.from_date).slice(0, 10)}T00:00:00Z`);
    const t = new Date(`${String(lv.to_date).slice(0, 10)}T00:00:00Z`);
    const start = f > monthStart ? f : monthStart;
    const end = t < monthEnd ? t : monthEnd;
    if (start > end) continue;

    if (!byUser.has(lv.user_id)) byUser.set(lv.user_id, new Map());
    const userMap = byUser.get(lv.user_id);
    for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      const iso = d.toISOString().slice(0, 10);
      userMap.set(iso, lv.leave_type || 'Leave');
    }
  }
  return byUser;
}

async function computeMonthlyPayrollRows(branchId, month, year, specificUserId = null) {
  await ensureHrTables();
  const daysInMonth = getDaysInMonth(month, year);
  const monthStartStr = `${year}-${String(month).padStart(2, '0')}-01`;
  const monthEndStr = `${year}-${String(month).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;

  const userParams = [];
  const userFilters = [`u.role != 'super_admin'`, `COALESCE(u.status::text, 'active') = 'active'`];
  if (branchId) {
    userParams.push(branchId);
    userFilters.push(`u.branch_id = $${userParams.length}`);
  }
  if (specificUserId) {
    userParams.push(specificUserId);
    userFilters.push(`u.user_id = $${userParams.length}`);
  }

  const usersRes = await db.query(`
    SELECT u.user_id, u.employee_id, u.full_name, u.role, u.department, u.designation, u.branch_id,
           COALESCE(sc.monthly_salary, 0) as monthly_salary,
           COALESCE(sc.casual_leaves_per_month, 1) as casual_leaves_per_month,
           sc.bank_account
    FROM users u
    LEFT JOIN staff_salary_configs sc ON u.user_id = sc.user_id
    WHERE ${userFilters.join(' AND ')}
    ORDER BY u.full_name ASC
  `, userParams);

  const userIds = usersRes.rows.map((u) => u.user_id);
  if (userIds.length === 0) return [];

  const [attRes, leavesRes, payrollsRes] = await Promise.all([
    db.query(`
      SELECT user_id, to_char(attendance_date, 'YYYY-MM-DD') as attendance_date, status
      FROM staff_attendance
      WHERE user_id = ANY($1::int[])
        AND attendance_date >= $2::date
        AND attendance_date <= $3::date
    `, [userIds, monthStartStr, monthEndStr]),
    db.query(`
      SELECT user_id, leave_type, to_char(from_date, 'YYYY-MM-DD') as from_date, to_char(to_date, 'YYYY-MM-DD') as to_date
      FROM staff_leaves
      WHERE user_id = ANY($1::int[])
        AND status = 'approved'
        AND NOT (to_date < $2::date OR from_date > $3::date)
    `, [userIds, monthStartStr, monthEndStr]).catch(() => ({ rows: [] })),
    db.query(`
      SELECT * FROM staff_payrolls
      WHERE user_id = ANY($1::int[]) AND month = $2 AND year = $3
    `, [userIds, month, year]),
  ]);

  const attByUser = new Map();
  for (const row of attRes.rows) {
    if (!attByUser.has(row.user_id)) attByUser.set(row.user_id, new Map());
    attByUser.get(row.user_id).set(row.attendance_date, row.status);
  }

  const approvedLeavesByUser = enumerateMonthApprovedLeaveDates(leavesRes.rows, month, year);
  const savedPayrollByUser = new Map();
  for (const p of payrollsRes.rows) {
    savedPayrollByUser.set(p.user_id, p);
  }

  return usersRes.rows.map((u) => {
    const saved = savedPayrollByUser.get(u.user_id);
    if (saved && saved.status === 'paid') {
      return {
        ...u,
        payroll_id: saved.id,
        month,
        year,
        days_in_month: saved.days_in_month,
        present_days: saved.present_days,
        half_days: saved.half_days || 0,
        holiday_days: saved.holiday_days,
        casual_leave_days: saved.casual_leave_days,
        approved_leave_days: saved.approved_leave_days,
        absent_days: saved.absent_days,
        allowed_casual_leaves: saved.allowed_casual_leaves,
        excess_leave_days: saved.excess_leave_days,
        lop_days: parseFloat(saved.lop_days || 0),
        base_salary: parseFloat(saved.base_salary),
        lop_deduction: parseFloat(saved.lop_deduction),
        bonus_amount: parseFloat(saved.bonus_amount),
        other_deduction: parseFloat(saved.other_deduction),
        net_salary: parseFloat(saved.net_salary),
        status: 'paid',
        payment_method: saved.payment_method,
        payment_reference: saved.payment_reference,
        payment_date: saved.payment_date ? String(saved.payment_date).slice(0, 10) : null,
        remarks: saved.remarks,
      };
    }

    const userAtt = attByUser.get(u.user_id) || new Map();
    const userApproved = approvedLeavesByUser.get(u.user_id) || new Map();

    let presentDays = 0;
    let halfDays = 0;
    let holidayDays = 0;
    let casualLeaveDays = 0;
    let absentDays = 0;
    let approvedLeaveUnmarkedDays = 0;

    for (const [, st] of userAtt.entries()) {
      if (st === 'present') presentDays++;
      else if (st === 'half_day') halfDays++;
      else if (st === 'holiday') holidayDays++;
      else if (st === 'casual_leave') casualLeaveDays++;
      else if (st === 'absent') absentDays++;
    }

    for (const [dt] of userApproved.entries()) {
      if (!userAtt.has(dt)) {
        approvedLeaveUnmarkedDays++;
      }
    }

    const totalLeavesTaken = casualLeaveDays + approvedLeaveUnmarkedDays;
    const allowedCL = parseInt(u.casual_leaves_per_month ?? 1, 10);
    const excessLeaveDays = Math.max(0, totalLeavesTaken - allowedCL);
    const lopDays = round2(absentDays + halfDays * 0.5 + excessLeaveDays);

    const baseSalary = parseFloat(u.monthly_salary || 0);
    const perDay = daysInMonth > 0 ? baseSalary / daysInMonth : 0;
    const lopDeduction = round2(perDay * lopDays);
    const bonusAmt = saved ? parseFloat(saved.bonus_amount || 0) : 0;
    const otherDedAmt = saved ? parseFloat(saved.other_deduction || 0) : 0;
    const netSalary = Math.max(0, round2(baseSalary - lopDeduction + bonusAmt - otherDedAmt));

    return {
      ...u,
      payroll_id: saved?.id || null,
      month,
      year,
      days_in_month: daysInMonth,
      present_days: presentDays,
      half_days: halfDays,
      holiday_days: holidayDays,
      casual_leave_days: totalLeavesTaken,
      approved_leave_days: userApproved.size,
      absent_days: absentDays,
      allowed_casual_leaves: allowedCL,
      excess_leave_days: excessLeaveDays,
      lop_days: lopDays,
      base_salary: baseSalary,
      lop_deduction: lopDeduction,
      bonus_amount: bonusAmt,
      other_deduction: otherDedAmt,
      net_salary: netSalary,
      status: 'pending',
      payment_method: null,
      payment_reference: null,
      payment_date: null,
      remarks: saved?.remarks || null,
    };
  });
}

async function getDailyAttendance(req, res) {
  try {
    await ensureHrTables();
    const dateStr = req.query.date ? String(req.query.date).slice(0, 10) : new Date().toISOString().slice(0, 10);
    const branchId = req.query.branch_id ? parseInt(req.query.branch_id, 10) : (req.user.branch_id || 1);

    const usersRes = await db.query(`
      SELECT u.user_id, u.employee_id, u.full_name, u.role, u.department, u.designation,
             sa.status as marked_status, sa.remarks as attendance_remarks,
             sl.leave_type as approved_leave_type
      FROM users u
      LEFT JOIN staff_attendance sa ON sa.user_id = u.user_id AND sa.attendance_date = $1::date
      LEFT JOIN LATERAL (
        SELECT leave_type FROM staff_leaves
        WHERE user_id = u.user_id
          AND status = 'approved'
          AND from_date <= $1::date
          AND to_date >= $1::date
        LIMIT 1
      ) sl ON true
      WHERE u.role != 'super_admin'
        AND COALESCE(u.status::text, 'active') = 'active'
        AND u.branch_id = $2
      ORDER BY u.full_name ASC
    `, [dateStr, branchId]);

    const rows = usersRes.rows.map((r) => ({
      ...r,
      attendance_date: dateStr,
      effective_status: r.marked_status || (r.approved_leave_type ? 'casual_leave' : null),
    }));

    return res.json(formatResponse(true, rows, 'Daily attendance retrieved successfully'));
  } catch (err) {
    console.error('getDailyAttendance error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function saveDailyAttendance(req, res) {
  const client = await db.pool.connect();
  try {
    await ensureHrTables();
    const { date, records } = req.body;
    if (!date || !Array.isArray(records) || records.length === 0) {
      return res.status(400).json(formatResponse(false, null, 'date and records array are required'));
    }
    const dateStr = String(date).slice(0, 10);
    const branchId = req.body.branch_id ? parseInt(req.body.branch_id, 10) : (req.user.branch_id || 1);

    await client.query('BEGIN');
    for (const rec of records) {
      if (!rec.user_id || !VALID_ATTENDANCE_STATUSES.includes(rec.status)) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, `Invalid attendance status. Allowed: ${VALID_ATTENDANCE_STATUSES.join(', ')}`));
      }
      await client.query(`
        INSERT INTO staff_attendance (user_id, branch_id, attendance_date, status, remarks, marked_by)
        VALUES ($1, $2, $3::date, $4, $5, $6)
        ON CONFLICT (user_id, attendance_date)
        DO UPDATE SET status = EXCLUDED.status, remarks = EXCLUDED.remarks, marked_by = EXCLUDED.marked_by, updated_at = NOW()
      `, [parseInt(rec.user_id, 10), branchId, dateStr, rec.status, rec.remarks || null, req.user.user_id]);
    }
    await client.query('COMMIT');

    return res.json(formatResponse(true, { date: dateStr, count: records.length }, 'Attendance saved successfully'));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('saveDailyAttendance error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getSalaryConfigs(req, res) {
  try {
    await ensureHrTables();
    const branchId = req.query.branch_id ? parseInt(req.query.branch_id, 10) : (req.user.branch_id || 1);
    const result = await db.query(`
      SELECT u.user_id, u.employee_id, u.full_name, u.role, u.department, u.designation,
             COALESCE(sc.monthly_salary, 0) as monthly_salary,
             COALESCE(sc.casual_leaves_per_month, 1) as casual_leaves_per_month,
             sc.bank_account
      FROM users u
      LEFT JOIN staff_salary_configs sc ON u.user_id = sc.user_id
      WHERE u.role != 'super_admin'
        AND COALESCE(u.status::text, 'active') = 'active'
        AND u.branch_id = $1
      ORDER BY u.full_name ASC
    `, [branchId]);
    return res.json(formatResponse(true, result.rows, 'Salary configurations retrieved successfully'));
  } catch (err) {
    console.error('getSalaryConfigs error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function updateSalaryConfig(req, res) {
  try {
    await ensureHrTables();
    const targetUserId = parseInt(req.params.userId, 10);
    const { monthly_salary, casual_leaves_per_month, bank_account } = req.body;
    const salary = parseFloat(monthly_salary);
    const cl = parseInt(casual_leaves_per_month, 10);

    if (isNaN(salary) || salary < 0) {
      return res.status(400).json(formatResponse(false, null, 'Monthly salary must be 0 or greater'));
    }
    if (isNaN(cl) || cl < 0) {
      return res.status(400).json(formatResponse(false, null, 'Casual leaves per month must be 0 or greater'));
    }

    const userRes = await db.query(`SELECT branch_id FROM users WHERE user_id = $1`, [targetUserId]);
    if (userRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'User not found'));
    }

    const result = await db.query(`
      INSERT INTO staff_salary_configs (user_id, branch_id, monthly_salary, casual_leaves_per_month, bank_account, updated_by)
      VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (user_id)
      DO UPDATE SET
        monthly_salary = EXCLUDED.monthly_salary,
        casual_leaves_per_month = EXCLUDED.casual_leaves_per_month,
        bank_account = EXCLUDED.bank_account,
        updated_by = EXCLUDED.updated_by,
        updated_at = NOW()
      RETURNING *
    `, [targetUserId, userRes.rows[0].branch_id || 1, salary, cl, bank_account || null, req.user.user_id]);

    return res.json(formatResponse(true, result.rows[0], 'Salary & casual leave setup saved'));
  } catch (err) {
    console.error('updateSalaryConfig error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getMonthlyPayroll(req, res) {
  try {
    const now = new Date();
    const month = req.query.month ? parseInt(req.query.month, 10) : now.getMonth() + 1;
    const year = req.query.year ? parseInt(req.query.year, 10) : now.getFullYear();
    const branchId = req.query.branch_id ? parseInt(req.query.branch_id, 10) : (req.user.branch_id || 1);

    const rows = await computeMonthlyPayrollRows(branchId, month, year);
    return res.json(formatResponse(true, rows, 'Monthly payroll calculated successfully'));
  } catch (err) {
    console.error('getMonthlyPayroll error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function payStaffSalary(req, res) {
  try {
    await ensureHrTables();
    const {
      user_id,
      month,
      year,
      bonus_amount = 0,
      other_deduction = 0,
      payment_method = 'bank_transfer',
      payment_reference = '',
      payment_date,
      remarks = '',
    } = req.body;

    const targetUserId = parseInt(user_id, 10);
    const m = parseInt(month, 10);
    const y = parseInt(year, 10);
    if (!targetUserId || !m || !y) {
      return res.status(400).json(formatResponse(false, null, 'user_id, month, and year are required'));
    }

    const calculatedRows = await computeMonthlyPayrollRows(null, m, y, targetUserId);
    if (calculatedRows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Staff member not found'));
    }
    const row = calculatedRows[0];
    if (row.status === 'paid') {
      return res.status(409).json(formatResponse(false, null, 'Salary for this month is already marked as paid'));
    }

    const bonus = Math.max(0, round2(parseFloat(bonus_amount || 0) || 0));
    const otherDed = Math.max(0, round2(parseFloat(other_deduction || 0) || 0));
    const netSalary = Math.max(0, round2(row.base_salary - row.lop_deduction + bonus - otherDed));
    const payDate = payment_date ? String(payment_date).slice(0, 10) : new Date().toISOString().slice(0, 10);

    const savedRes = await db.query(`
      INSERT INTO staff_payrolls (
        user_id, branch_id, month, year, days_in_month,
        present_days, half_days, holiday_days, casual_leave_days, approved_leave_days, absent_days,
        allowed_casual_leaves, excess_leave_days, lop_days,
        base_salary, lop_deduction, bonus_amount, other_deduction, net_salary,
        status, payment_method, payment_reference, payment_date, remarks, paid_by
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8, $9, $10, $11,
        $12, $13, $14,
        $15, $16, $17, $18, $19,
        'paid', $20, $21, $22::date, $23, $24
      )
      ON CONFLICT (user_id, month, year)
      DO UPDATE SET
        days_in_month = EXCLUDED.days_in_month,
        present_days = EXCLUDED.present_days,
        half_days = EXCLUDED.half_days,
        holiday_days = EXCLUDED.holiday_days,
        casual_leave_days = EXCLUDED.casual_leave_days,
        approved_leave_days = EXCLUDED.approved_leave_days,
        absent_days = EXCLUDED.absent_days,
        allowed_casual_leaves = EXCLUDED.allowed_casual_leaves,
        excess_leave_days = EXCLUDED.excess_leave_days,
        lop_days = EXCLUDED.lop_days,
        base_salary = EXCLUDED.base_salary,
        lop_deduction = EXCLUDED.lop_deduction,
        bonus_amount = EXCLUDED.bonus_amount,
        other_deduction = EXCLUDED.other_deduction,
        net_salary = EXCLUDED.net_salary,
        status = 'paid',
        payment_method = EXCLUDED.payment_method,
        payment_reference = EXCLUDED.payment_reference,
        payment_date = EXCLUDED.payment_date,
        remarks = EXCLUDED.remarks,
        paid_by = EXCLUDED.paid_by,
        updated_at = NOW()
      RETURNING *
    `, [
      targetUserId, row.branch_id || 1, m, y, row.days_in_month,
      row.present_days, row.half_days || 0, row.holiday_days, row.casual_leave_days, row.approved_leave_days, row.absent_days,
      row.allowed_casual_leaves, row.excess_leave_days, row.lop_days,
      row.base_salary, row.lop_deduction, bonus, otherDed, netSalary,
      payment_method, payment_reference || null, payDate, remarks || null, req.user.user_id,
    ]);

    return res.json(formatResponse(true, savedRes.rows[0], 'Salary paid successfully'));
  } catch (err) {
    console.error('payStaffSalary error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function buildUserMonthAttendance(userId, month, year) {
  await ensureHrTables();
  const daysInMonth = getDaysInMonth(month, year);
  const monthStartStr = `${year}-${String(month).padStart(2, '0')}-01`;
  const monthEndStr = `${year}-${String(month).padStart(2, '0')}-${String(daysInMonth).padStart(2, '0')}`;

  const [attRes, leavesRes] = await Promise.all([
    db.query(`
      SELECT id, to_char(attendance_date, 'YYYY-MM-DD') as attendance_date, status, remarks
      FROM staff_attendance
      WHERE user_id = $1
        AND attendance_date >= $2::date
        AND attendance_date <= $3::date
      ORDER BY attendance_date DESC
    `, [userId, monthStartStr, monthEndStr]),
    db.query(`
      SELECT id, leave_type, to_char(from_date, 'YYYY-MM-DD') as from_date, to_char(to_date, 'YYYY-MM-DD') as to_date
      FROM staff_leaves
      WHERE user_id = $1
        AND status = 'approved'
        AND NOT (to_date < $2::date OR from_date > $3::date)
    `, [userId, monthStartStr, monthEndStr]).catch(() => ({ rows: [] })),
  ]);

  const summary = { present: 0, half_day: 0, casual_leave: 0, absent: 0, holiday: 0 };
  const markedDates = new Set();
  for (const r of attRes.rows) {
    markedDates.add(r.attendance_date);
    if (summary[r.status] !== undefined) summary[r.status]++;
  }

  const approvedMap = enumerateMonthApprovedLeaveDates(leavesRes.rows, month, year).get(userId) || new Map();
  const mergedRecords = [...attRes.rows];
  for (const [dt, lType] of approvedMap.entries()) {
    if (!markedDates.has(dt)) {
      summary.casual_leave++;
      mergedRecords.push({ id: `leave-${dt}`, attendance_date: dt, status: 'casual_leave', remarks: `Approved ${lType}` });
    }
  }
  mergedRecords.sort((a, b) => (a.attendance_date < b.attendance_date ? 1 : -1));
  return { month, year, days_in_month: daysInMonth, summary, records: mergedRecords };
}

async function getStaffMonthlyAttendance(req, res) {
  try {
    const targetUserId = parseInt(req.params.userId, 10);
    if (isNaN(targetUserId)) {
      return res.status(400).json(formatResponse(false, null, 'Invalid user ID'));
    }
    const now = new Date();
    const month = req.query.month ? parseInt(req.query.month, 10) : now.getMonth() + 1;
    const year = req.query.year ? parseInt(req.query.year, 10) : now.getFullYear();
    const data = await buildUserMonthAttendance(targetUserId, month, year);
    return res.json(formatResponse(true, data, 'Staff monthly attendance retrieved successfully'));
  } catch (err) {
    console.error('getStaffMonthlyAttendance error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getMyAttendance(req, res) {
  try {
    const now = new Date();
    const month = req.query.month ? parseInt(req.query.month, 10) : now.getMonth() + 1;
    const year = req.query.year ? parseInt(req.query.year, 10) : now.getFullYear();
    const data = await buildUserMonthAttendance(req.user.user_id, month, year);
    return res.json(formatResponse(true, data, 'My attendance retrieved successfully'));
  } catch (err) {
    console.error('getMyAttendance error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getMySalary(req, res) {
  try {
    await ensureHrTables();
    const now = new Date();
    const month = req.query.month ? parseInt(req.query.month, 10) : now.getMonth() + 1;
    const year = req.query.year ? parseInt(req.query.year, 10) : now.getFullYear();

    const currentRows = await computeMonthlyPayrollRows(null, month, year, req.user.user_id);
    const historyRes = await db.query(`
      SELECT sp.*, u.full_name, u.employee_id, u.department, u.designation
      FROM staff_payrolls sp
      JOIN users u ON sp.user_id = u.user_id
      WHERE sp.user_id = $1
      ORDER BY sp.year DESC, sp.month DESC
    `, [req.user.user_id]);

    return res.json(formatResponse(true, {
      current: currentRows[0] || null,
      history: historyRes.rows.map((r) => ({
        ...r,
        payment_date: r.payment_date ? String(r.payment_date).slice(0, 10) : null,
      })),
    }, 'My salary retrieved successfully'));
  } catch (err) {
    console.error('getMySalary error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

module.exports = {
  getDailyAttendance,
  saveDailyAttendance,
  getSalaryConfigs,
  updateSalaryConfig,
  getMonthlyPayroll,
  payStaffSalary,
  getStaffMonthlyAttendance,
  getMyAttendance,
  getMySalary,
};
