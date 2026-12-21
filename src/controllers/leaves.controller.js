const db = require('../db');
const { formatResponse, escapeLike } = require('../utils/helpers');

let staffLeavesEnsured = false;
async function ensureStaffLeavesTable(client = db) {
  if (staffLeavesEnsured) return;
  await client.query(`
    CREATE TABLE IF NOT EXISTS staff_leaves (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
      role VARCHAR(40) NOT NULL,
      branch_id INTEGER DEFAULT 1,
      leave_type VARCHAR(40) NOT NULL DEFAULT 'casual',
      from_date DATE NOT NULL,
      to_date DATE NOT NULL,
      reason TEXT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      reviewed_by INTEGER REFERENCES users(user_id),
      reviewed_at TIMESTAMP,
      review_note TEXT,
      doctor_leave_id INTEGER,
      proof_file_name TEXT,
      proof_mime_type TEXT,
      proof_data TEXT,
      created_at TIMESTAMP DEFAULT now(),
      updated_at TIMESTAMP DEFAULT now()
    )
  `);
  await client.query(`
    ALTER TABLE staff_leaves
      ALTER COLUMN leave_type TYPE VARCHAR(100),
      ADD COLUMN IF NOT EXISTS proof_file_name TEXT,
      ADD COLUMN IF NOT EXISTS proof_mime_type TEXT,
      ADD COLUMN IF NOT EXISTS proof_data TEXT
  `);
  staffLeavesEnsured = true;
}

async function applyLeave(req, res) {
  const client = await db.pool.connect();
  try {
    await ensureStaffLeavesTable(client);

    if (req.user.role === 'super_admin') {
      client.release();
      return res.status(403).json(formatResponse(false, null, 'Super Admin manages leaves and does not submit leave requests'));
    }

    const { leave_type, from_date, to_date, reason, proof_file_name, proof_mime_type, proof_data } = req.body;
    const rawType = String(leave_type || 'casual').trim();
    const resolvedType = rawType ? rawType.slice(0, 100) : 'casual';

    if (!from_date || !to_date || !reason || !String(reason).trim()) {
      client.release();
      return res.status(400).json(formatResponse(false, null, 'from_date, to_date, and reason are required'));
    }
    if (String(from_date) > String(to_date)) {
      client.release();
      return res.status(400).json(formatResponse(false, null, 'From Date cannot be after To Date'));
    }

    await client.query('BEGIN');

    // Prevent overlapping pending/approved leave requests for the same user
    const overlapRes = await client.query(
      `SELECT id, from_date, to_date, status
       FROM staff_leaves
       WHERE user_id = $1
         AND status IN ('pending', 'approved')
         AND NOT (to_date < $2::date OR from_date > $3::date)
       LIMIT 1`,
      [req.user.user_id, from_date, to_date]
    );
    if (overlapRes.rows.length > 0) {
      await client.query('ROLLBACK');
      client.release();
      return res.status(400).json(
        formatResponse(false, null, `You already have a ${overlapRes.rows[0].status} leave request overlapping those dates`)
      );
    }

    let doctorLeaveId = null;
    if (req.user.role === 'doctor') {
      const docRes = await client.query(`SELECT doctor_id FROM doctors WHERE user_id = $1 LIMIT 1`, [req.user.user_id]);
      if (docRes.rows.length > 0) {
        await client.query('SAVEPOINT doctor_leave_sp');
        try {
          const dlRes = await client.query(
            `INSERT INTO doctor_leaves (doctor_id, leave_date, from_date, to_date, reason, status)
             VALUES ($1, $2::date, $2::date, $3::date, $4, 'pending')
             RETURNING id`,
            [docRes.rows[0].doctor_id, from_date, to_date, String(reason).trim()]
          );
          await client.query('RELEASE SAVEPOINT doctor_leave_sp');
          doctorLeaveId = dlRes.rows[0]?.id || null;
        } catch (dlErr) {
          await client.query('ROLLBACK TO SAVEPOINT doctor_leave_sp');
          await client.query('RELEASE SAVEPOINT doctor_leave_sp');
        }
      }
    }

    const cleanProofData = proof_data ? String(proof_data) : null;
    if (cleanProofData && cleanProofData.length > 7 * 1024 * 1024) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Proof document is too large (max 5 MB)'));
    }
    const cleanProofName = proof_file_name ? String(proof_file_name).trim().slice(0, 255) : null;
    const cleanProofMime = proof_mime_type ? String(proof_mime_type).trim().slice(0, 120) : null;

    const insertRes = await client.query(
      `INSERT INTO staff_leaves (
         user_id, role, branch_id, leave_type, from_date, to_date, reason, status, doctor_leave_id,
         proof_file_name, proof_mime_type, proof_data
       ) VALUES ($1, $2, $3, $4, $5::date, $6::date, $7, 'pending', $8, $9, $10, $11)
       RETURNING id, user_id, role, branch_id, leave_type, from_date, to_date, reason, status, doctor_leave_id, proof_file_name, proof_mime_type, created_at`,
      [
        req.user.user_id,
        req.user.role,
        req.user.branch_id || 1,
        resolvedType,
        from_date,
        to_date,
        String(reason).trim(),
        doctorLeaveId,
        cleanProofName,
        cleanProofMime,
        cleanProofData
      ]
    );

    await client.query('COMMIT');
    res.locals.auditEntry = {
      module: 'Staff Leaves',
      action: 'Apply Leave',
      recordId: insertRes.rows[0].id,
      newValue: insertRes.rows[0]
    };
    return res.status(201).json(formatResponse(true, insertRes.rows[0], 'Leave request submitted successfully'));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('applyLeave error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getMyLeaves(req, res) {
  try {
    await ensureStaffLeavesTable(db);
    const result = await db.query(
      `SELECT sl.id, sl.user_id, sl.role, sl.branch_id, sl.leave_type, sl.reason, sl.status,
              sl.reviewed_by, sl.reviewed_at, sl.review_note, sl.doctor_leave_id,
              sl.proof_file_name, sl.proof_mime_type,
              (sl.proof_data IS NOT NULL AND sl.proof_data != '') as has_proof,
              sl.created_at, sl.updated_at,
              to_char(sl.from_date, 'YYYY-MM-DD') as from_date,
              to_char(sl.to_date, 'YYYY-MM-DD') as to_date,
              (sl.to_date - sl.from_date + 1) as days_count,
              ru.full_name as reviewed_by_name
       FROM staff_leaves sl
       LEFT JOIN users ru ON sl.reviewed_by = ru.user_id
       WHERE sl.user_id = $1
       ORDER BY sl.id DESC`,
      [req.user.user_id]
    );
    return res.json(formatResponse(true, result.rows, 'My leave requests retrieved successfully'));
  } catch (err) {
    console.error('getMyLeaves error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getAllLeaves(req, res) {
  try {
    await ensureStaffLeavesTable(db);
    const { status, role, search } = req.query;

    let query = `
      SELECT sl.id, sl.user_id, sl.role, sl.branch_id, sl.leave_type, sl.reason, sl.status,
             sl.reviewed_by, sl.reviewed_at, sl.review_note, sl.doctor_leave_id,
             sl.proof_file_name, sl.proof_mime_type,
             (sl.proof_data IS NOT NULL AND sl.proof_data != '') as has_proof,
             sl.created_at, sl.updated_at,
             to_char(sl.from_date, 'YYYY-MM-DD') as from_date,
             to_char(sl.to_date, 'YYYY-MM-DD') as to_date,
             (sl.to_date - sl.from_date + 1) as days_count,
             u.full_name as staff_name,
             u.employee_id,
             u.mobile_number,
             u.department,
             b.branch_name,
             ru.full_name as reviewed_by_name
      FROM staff_leaves sl
      JOIN users u ON sl.user_id = u.user_id
      LEFT JOIN branches b ON sl.branch_id = b.branch_id
      LEFT JOIN users ru ON sl.reviewed_by = ru.user_id
      WHERE 1=1
    `;
    const params = [];

    if (status && status !== 'all') {
      params.push(status);
      query += ` AND sl.status = $${params.length}`;
    }
    if (role && role !== 'all') {
      params.push(role);
      query += ` AND sl.role = $${params.length}`;
    }
    if (search && String(search).trim()) {
      const esc = escapeLike(String(search).trim());
      params.push(`%${esc}%`);
      query += ` AND (u.full_name ILIKE $${params.length} OR u.employee_id ILIKE $${params.length} OR sl.reason ILIKE $${params.length})`;
    }

    query += ` ORDER BY CASE WHEN sl.status = 'pending' THEN 0 ELSE 1 END, sl.id DESC`;

    const [listRes, countRes] = await Promise.all([
      db.query(query, params),
      db.query(`
        SELECT
          COUNT(*)::int as total,
          COUNT(*) FILTER (WHERE status = 'pending')::int as pending,
          COUNT(*) FILTER (WHERE status = 'approved')::int as approved,
          COUNT(*) FILTER (WHERE status = 'rejected')::int as rejected
        FROM staff_leaves
      `)
    ]);

    return res.json(formatResponse(true, {
      leaves: listRes.rows,
      counts: countRes.rows[0] || { total: 0, pending: 0, approved: 0, rejected: 0 }
    }, 'All leave requests retrieved successfully'));
  } catch (err) {
    console.error('getAllLeaves error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function reviewLeave(req, res) {
  const client = await db.pool.connect();
  try {
    await ensureStaffLeavesTable(client);
    const leaveId = parseInt(req.params.id, 10);
    const { status, review_note } = req.body;

    if (!leaveId || !['approved', 'rejected'].includes(status)) {
      client.release();
      return res.status(400).json(formatResponse(false, null, "Valid leave ID and status ('approved' or 'rejected') are required"));
    }

    await client.query('BEGIN');

    const existingRes = await client.query(`SELECT * FROM staff_leaves WHERE id = $1 FOR UPDATE`, [leaveId]);
    if (existingRes.rows.length === 0) {
      await client.query('ROLLBACK');
      client.release();
      return res.status(404).json(formatResponse(false, null, 'Leave request not found'));
    }
    const existing = existingRes.rows[0];

    const updatedRes = await client.query(
      `UPDATE staff_leaves
       SET status = $1,
           reviewed_by = $2,
           reviewed_at = now(),
           review_note = $3,
           updated_at = now()
       WHERE id = $4
       RETURNING *`,
      [status, req.user.user_id, review_note ? String(review_note).trim() : null, leaveId]
    );

    if (existing.doctor_leave_id) {
      await client.query(
        `UPDATE doctor_leaves SET status = $1 WHERE id = $2`,
        [status, existing.doctor_leave_id]
      ).catch(() => {});
    }

    await client.query('COMMIT');
    res.locals.auditEntry = {
      module: 'Leave Management',
      action: status === 'approved' ? 'Approve Leave' : 'Reject Leave',
      recordId: leaveId,
      oldValue: existing,
      newValue: updatedRes.rows[0]
    };
    return res.json(formatResponse(true, updatedRes.rows[0], `Leave request ${status} successfully`));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('reviewLeave error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getLeaveProof(req, res) {
  try {
    await ensureStaffLeavesTable(db);
    const leaveId = parseInt(req.params.id, 10);
    if (!leaveId) {
      return res.status(400).json(formatResponse(false, null, 'Valid leave ID is required'));
    }

    const result = await db.query(
      `SELECT id, user_id, proof_file_name, proof_mime_type, proof_data FROM staff_leaves WHERE id = $1`,
      [leaveId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Leave request not found'));
    }
    const row = result.rows[0];

    if (req.user.role !== 'super_admin' && row.user_id !== req.user.user_id) {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot access another user leave document'));
    }

    if (!row.proof_data) {
      return res.status(404).json(formatResponse(false, null, 'No proof document attached'));
    }

    let mimeType = row.proof_mime_type || 'application/octet-stream';
    let base64Str = row.proof_data;
    const match = /^data:([^;]+);base64,(.+)$/.exec(row.proof_data);
    if (match) {
      mimeType = match[1] || mimeType;
      base64Str = match[2];
    }

    const buffer = Buffer.from(base64Str, 'base64');
    const safeName = (row.proof_file_name || `leave_proof_${row.id}`).replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
    return res.send(buffer);
  } catch (err) {
    console.error('getLeaveProof error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

module.exports = {
  applyLeave,
  getMyLeaves,
  getAllLeaves,
  reviewLeave,
  getLeaveProof
};
