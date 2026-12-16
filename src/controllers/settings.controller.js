const db = require('../db');
const jwt = require('jsonwebtoken');
const { formatResponse, isValidMobile } = require('../utils/helpers');
const { CLINIC_INFO, isPlaceholderAddress, isPlaceholderPhone } = require('../config/clinicInfo');

async function getPermissionsMatrix(req, res) {
  try {
    const result = await db.query(`SELECT * FROM role_permissions_matrix ORDER BY role, module`);
    return res.json(formatResponse(true, result.rows, 'Roles & Permissions matrix retrieved successfully'));
  } catch (err) {
    console.error('getPermissionsMatrix error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function updatePermissionsMatrix(req, res) {
  try {
    const { role, module, access_level } = req.body;
    if (!role || !module || !access_level) {
      return res.status(400).json(formatResponse(false, null, 'role, module, and access_level are required'));
    }

    const result = await db.query(`
      INSERT INTO role_permissions_matrix (role, module, access_level)
      VALUES ($1, $2, $3)
      ON CONFLICT (role, module) DO UPDATE SET access_level = $3
      RETURNING *
    `, [role, module, access_level]);

    res.locals.auditEntry = { module: 'Roles & Permissions', action: 'Update Permission Matrix', recordId: result.rows[0].id, newValue: result.rows[0] };
    return res.json(formatResponse(true, result.rows[0], 'Permissions matrix updated successfully'));
  } catch (err) {
    console.error('updatePermissionsMatrix error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getHospitalSettings(req, res) {
  try {
    const result = await db.query(`SELECT * FROM hospital_settings`);
    const settingsMap = {
      hospital_name: CLINIC_INFO.brandName,
      hospital_display_name: CLINIC_INFO.receiptClinicTitle,
      clinic_city_header: CLINIC_INFO.defaultBranchCity,
      hospital_address: CLINIC_INFO.fullAddress,
      hospital_phone: CLINIC_INFO.phoneDisplay,
      hospital_email: CLINIC_INFO.email
    };
    result.rows.forEach((r) => {
      settingsMap[r.setting_key] = r.setting_value;
    });
    if (isPlaceholderAddress(settingsMap.hospital_address)) {
      settingsMap.hospital_address = CLINIC_INFO.fullAddress;
    }
    if (isPlaceholderPhone(settingsMap.hospital_phone)) {
      settingsMap.hospital_phone = CLINIC_INFO.phoneDisplay;
    }
    if (!settingsMap.hospital_email || /^admin@hospital\.com$/i.test(String(settingsMap.hospital_email).trim())) {
      settingsMap.hospital_email = CLINIC_INFO.email;
    }
    return res.json(formatResponse(true, settingsMap, 'Hospital settings retrieved successfully'));
  } catch (err) {
    console.error('getHospitalSettings error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function syncPrimaryBranchContact(updatedMap = {}) {
  const addr = updatedMap.hospital_address;
  const phone = updatedMap.hospital_phone;
  const email = updatedMap.hospital_email;
  if (!addr && !phone && !email) return;

  const setClauses = [];
  const params = [];
  if (addr !== undefined && String(addr).trim()) {
    params.push(String(addr).trim());
    setClauses.push(`address = $${params.length}`);
  }
  if (phone !== undefined && String(phone).trim()) {
    params.push(String(phone).trim());
    setClauses.push(`phone_number = $${params.length}`);
  }
  if (email !== undefined && String(email).trim()) {
    params.push(String(email).trim());
    setClauses.push(`email = $${params.length}`);
  }
  if (setClauses.length === 0) return;

  await db.query(
    `UPDATE branches
     SET ${setClauses.join(', ')}, updated_at = NOW()
     WHERE branch_id = 1
        OR UPPER(COALESCE(branch_code, '')) IN ('KRM001', 'KNR001')
        OR LOWER(COALESCE(branch_name, '')) LIKE '%karimnagar%'`,
    params
  );
}

async function updateHospitalSettings(req, res) {
  try {
    const { setting_key, setting_value } = req.body;
    if (setting_key) {
      const result = await db.query(`
        INSERT INTO hospital_settings (setting_key, setting_value)
        VALUES ($1, $2)
        ON CONFLICT (setting_key) DO UPDATE SET setting_value = $2, updated_at = now()
        RETURNING *
      `, [setting_key, setting_value || '']);

      if (['hospital_address', 'hospital_phone', 'hospital_email'].includes(setting_key)) {
        await syncPrimaryBranchContact({ [setting_key]: setting_value });
      }

      res.locals.auditEntry = { module: 'Hospital Settings', action: 'Update Setting', recordId: result.rows[0].id, newValue: result.rows[0] };
      return res.json(formatResponse(true, result.rows[0], 'Hospital setting updated successfully'));
    }

    if (setting_value !== undefined && !setting_key && Object.keys(req.body).length === 1) {
      return res.status(400).json(formatResponse(false, null, 'setting_key is required'));
    }

    if (typeof req.body === 'object' && Object.keys(req.body).length > 0) {
      const updatedRows = [];
      for (const [key, value] of Object.entries(req.body)) {
        if (key && key !== 'setting_value' && key !== 'setting_key' && typeof value !== 'undefined') {
          const result = await db.query(`
            INSERT INTO hospital_settings (setting_key, setting_value)
            VALUES ($1, $2)
            ON CONFLICT (setting_key) DO UPDATE SET setting_value = $2, updated_at = now()
            RETURNING *
          `, [key, String(value)]);
          updatedRows.push(result.rows[0]);
        }
      }

      await syncPrimaryBranchContact(req.body);

      res.locals.auditEntry = { module: 'Hospital Settings', action: 'Bulk Update Settings', recordId: 1, newValue: req.body };
      return res.json(formatResponse(true, updatedRows, 'Hospital settings updated successfully'));
    }

    return res.status(400).json(formatResponse(false, null, 'setting_key or settings dictionary is required'));
  } catch (err) {
    console.error('updateHospitalSettings error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

const masterTableMap = {
  'villages': 'master_villages',
  'mandals': 'master_mandals',
  'lead-sources': 'master_lead_sources',
  'lead_sources': 'master_lead_sources',
  'referral-sources': 'master_referral_sources',
  'referral_sources': 'master_referral_sources',
  'departments': 'master_departments',
  'specializations': 'master_specializations',
  'charge-types': 'master_charge_types',
  'charge_types': 'master_charge_types',
  'expense-categories': 'master_expense_categories',
  'expense_categories': 'master_expense_categories',
  'ailments': 'master_ailments',
  'ailment': 'master_ailments',
  'aliments': 'master_ailments',
  'aliment': 'master_ailments',
  'patient-problems': 'master_ailments',
  'patient_problems': 'master_ailments'
};

async function getMasterData(req, res) {
  try {
    const type = req.params.type;
    const tableName = masterTableMap[type];
    if (!tableName) {
      return res.status(404).json(formatResponse(false, null, `Master data type '${type}' not found`));
    }

    const { status, q, mandal_id } = req.query;
    let query = '';
    const params = [];

    if (tableName === 'master_villages') {
      query = `
        SELECT v.*, m.name as mandal_name
        FROM master_villages v
        LEFT JOIN master_mandals m ON v.mandal_id = m.id
        WHERE 1=1
      `;
    } else {
      query = `SELECT * FROM ${tableName} WHERE 1=1`;
    }

    if (tableName === 'master_villages' && mandal_id) {
      params.push(parseInt(mandal_id, 10));
      query += ` AND v.mandal_id = $${params.length}`;
    }

    if (status) {
      params.push(status);
      query += ` AND ${tableName === 'master_villages' ? 'v.' : ''}status = $${params.length}`;
    }

    if (q && q.trim()) {
      params.push(`%${q.trim()}%`);
      if (tableName === 'master_villages') {
        query += ` AND (v.name ILIKE $${params.length} OR m.name ILIKE $${params.length})`;
      } else {
        query += ` AND name ILIKE $${params.length}`;
      }
    }

    query += ` ORDER BY ${tableName === 'master_villages' ? 'v.' : ''}name ASC, ${tableName === 'master_villages' ? 'v.' : ''}id ASC`;

    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, `Master ${type} retrieved successfully`));
  } catch (err) {
    console.error('getMasterData error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function addMasterData(req, res) {
  try {
    const type = req.params.type;
    const tableName = masterTableMap[type];
    if (!tableName) {
      return res.status(404).json(formatResponse(false, null, `Master data type '${type}' not found`));
    }

    const { name, mandal_id } = req.body;
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json(formatResponse(false, null, 'name is required'));
    }

    const trimmedName = name.trim();

    // Check duplicate (case-insensitive, scoped by mandal_id for villages)
    let existing;
    if (tableName === 'master_villages') {
      const mandalIdNum = mandal_id ? parseInt(mandal_id, 10) : null;
      if (mandalIdNum) {
        existing = await db.query(
          `SELECT * FROM master_villages WHERE LOWER(TRIM(name)) = LOWER(TRIM($1)) AND mandal_id = $2`,
          [trimmedName, mandalIdNum]
        );
      } else {
        existing = await db.query(
          `SELECT * FROM master_villages WHERE LOWER(TRIM(name)) = LOWER(TRIM($1)) AND mandal_id IS NULL`,
          [trimmedName]
        );
      }
    } else {
      existing = await db.query(
        `SELECT * FROM ${tableName} WHERE LOWER(TRIM(name)) = LOWER(TRIM($1))`,
        [trimmedName]
      );
    }

    if (existing.rows.length > 0) {
      return res.status(400).json(formatResponse(false, null, `Entry '${trimmedName}' already exists in ${type}`));
    }

    let result;
    if (tableName === 'master_villages' && mandal_id) {
      result = await db.query(`
        INSERT INTO master_villages (name, mandal_id, status) VALUES ($1, $2, 'active') RETURNING *
      `, [trimmedName, mandal_id]);
    } else {
      result = await db.query(`
        INSERT INTO ${tableName} (name, status) VALUES ($1, 'active') RETURNING *
      `, [trimmedName]);
    }

    const created = result.rows[0] || { name: trimmedName, status: 'active' };
    res.locals.auditEntry = { module: 'Master Data', action: `Add Master ${type}`, newValue: created };
    return res.status(201).json(formatResponse(true, created, `Master ${type} entry added successfully`));
  } catch (err) {
    console.error('addMasterData error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function updateMasterData(req, res) {
  try {
    const type = req.params.type;
    const id = parseInt(req.params.id, 10);
    const tableName = masterTableMap[type];
    if (!tableName) {
      return res.status(404).json(formatResponse(false, null, `Master data type '${type}' not found`));
    }
    if (!id || isNaN(id)) {
      return res.status(400).json(formatResponse(false, null, 'Valid ID is required'));
    }

    const { name, mandal_id } = req.body;
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json(formatResponse(false, null, 'name is required'));
    }

    const trimmedName = name.trim();

    // Check existence
    const current = await db.query(`SELECT * FROM ${tableName} WHERE id = $1`, [id]);
    if (current.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Master entry not found'));
    }

    // Check duplicate (case-insensitive across other rows, scoped by mandal_id for villages)
    let duplicate;
    if (tableName === 'master_villages') {
      const targetMandalId = mandal_id !== undefined ? (mandal_id ? parseInt(mandal_id, 10) : null) : current.rows[0].mandal_id;
      if (targetMandalId) {
        duplicate = await db.query(
          `SELECT * FROM master_villages WHERE LOWER(TRIM(name)) = LOWER(TRIM($1)) AND mandal_id = $2 AND id != $3`,
          [trimmedName, targetMandalId, id]
        );
      } else {
        duplicate = await db.query(
          `SELECT * FROM master_villages WHERE LOWER(TRIM(name)) = LOWER(TRIM($1)) AND mandal_id IS NULL AND id != $2`,
          [trimmedName, id]
        );
      }
    } else {
      duplicate = await db.query(
        `SELECT * FROM ${tableName} WHERE LOWER(TRIM(name)) = LOWER(TRIM($1)) AND id != $2`,
        [trimmedName, id]
      );
    }
    if (duplicate.rows.length > 0) {
      return res.status(400).json(formatResponse(false, null, `Entry '${trimmedName}' already exists in ${type}`));
    }

    let result;
    if (tableName === 'master_villages' && mandal_id !== undefined) {
      result = await db.query(`
        UPDATE master_villages
        SET name = $1, mandal_id = $2
        WHERE id = $3
        RETURNING *
      `, [trimmedName, mandal_id || null, id]);
    } else {
      result = await db.query(`
        UPDATE ${tableName}
        SET name = $1
        WHERE id = $2
        RETURNING *
      `, [trimmedName, id]);
    }

    const updated = result.rows[0];
    res.locals.auditEntry = {
      module: 'Master Data',
      action: `Update Master ${type}`,
      recordId: id,
      oldValue: current.rows[0],
      newValue: updated
    };
    return res.json(formatResponse(true, updated, `Master ${type} entry updated successfully`));
  } catch (err) {
    console.error('updateMasterData error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function toggleMasterDataStatus(req, res) {
  try {
    const type = req.params.type;
    const id = parseInt(req.params.id, 10);
    const tableName = masterTableMap[type];
    if (!tableName) {
      return res.status(404).json(formatResponse(false, null, `Master data type '${type}' not found`));
    }
    if (!id || isNaN(id)) {
      return res.status(400).json(formatResponse(false, null, 'Valid ID is required'));
    }

    const current = await db.query(`SELECT * FROM ${tableName} WHERE id = $1`, [id]);
    if (current.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Master entry not found'));
    }

    const currentStatus = current.rows[0].status || 'active';
    const newStatus = req.body.status || (currentStatus === 'active' ? 'inactive' : 'active');

    const result = await db.query(`
      UPDATE ${tableName} SET status = $1 WHERE id = $2 RETURNING *
    `, [newStatus, id]);

    const updated = result.rows[0];
    res.locals.auditEntry = {
      module: 'Master Data',
      action: `Toggle Master ${type} Status`,
      recordId: id,
      oldValue: current.rows[0],
      newValue: updated
    };
    return res.json(formatResponse(true, updated, `Master ${type} status updated to '${newStatus}'`));
  } catch (err) {
    console.error('toggleMasterDataStatus error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getProfile(req, res) {
  try {
    const userId = req.user?.user_id;
    if (!userId) {
      return res.status(401).json(formatResponse(false, null, 'Authentication required'));
    }

    const userRes = await db.query(`
      SELECT u.user_id, u.employee_id, u.full_name, u.mobile_number, u.email, u.gender,
             u.username, u.department, u.designation, u.profile_photo as photo_url, u.profile_photo, u.branch_id, u.role, u.status,
             u.last_login_at, u.created_at, u.updated_at,
             b.branch_name, b.branch_code
      FROM users u
      LEFT JOIN branches b ON u.branch_id = b.branch_id
      WHERE u.user_id = $1 AND u.status != 'deleted'
    `, [userId]);

    if (userRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'User profile not found'));
    }

    return res.json(formatResponse(true, userRes.rows[0], 'Profile retrieved successfully'));
  } catch (err) {
    console.error('getProfile error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function updateProfile(req, res) {
  try {
    const userId = req.user?.user_id;
    if (!userId) {
      return res.status(401).json(formatResponse(false, null, 'Authentication required'));
    }

    // 1. Fetch current user from DB
    const oldUserRes = await db.query(`
      SELECT u.*, b.branch_name, b.branch_code
      FROM users u
      LEFT JOIN branches b ON u.branch_id = b.branch_id
      WHERE u.user_id = $1 AND u.status != 'deleted'
    `, [userId]);

    if (oldUserRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'User profile not found'));
    }
    const oldUser = oldUserRes.rows[0];

    const {
      full_name,
      fullName,
      username,
      mobile_number,
      mobileNumber,
      phone,
      branch_id,
      branchId,
      branch_name,
      branchName,
      branch_code,
      branchCode,
      department
    } = req.body;

    // 2. Validate Full Name (required)
    const rawFullName = full_name !== undefined ? full_name : (fullName !== undefined ? fullName : oldUser.full_name);
    const cleanFullName = rawFullName !== null && rawFullName !== undefined ? String(rawFullName).trim() : '';
    if (!cleanFullName) {
      return res.status(400).json(formatResponse(false, null, 'Full Name is required'));
    }

    // 3. Validate Username (required, format, unique)
    const rawUsername = username !== undefined ? username : oldUser.username;
    let cleanUsername = rawUsername !== null && rawUsername !== undefined ? String(rawUsername).trim() : '';
    // Strip leading @ if entered by user (e.g. "@admin" -> "admin")
    cleanUsername = cleanUsername.replace(/^@+/, '').trim();

    if (!cleanUsername) {
      return res.status(400).json(formatResponse(false, null, 'Username is required'));
    }

    if (cleanUsername.length < 3) {
      return res.status(400).json(formatResponse(false, null, 'Username must be at least 3 characters long'));
    }

    if (!/^[a-zA-Z0-9_.-]+$/.test(cleanUsername)) {
      return res.status(400).json(formatResponse(false, null, 'Username can only contain alphanumeric characters, underscores, hyphens, and dots'));
    }

    // Check username uniqueness against other users
    const dupUserCheck = await db.query(
      `SELECT user_id FROM users WHERE LOWER(username) = LOWER($1) AND user_id != $2 AND status != 'deleted'`,
      [cleanUsername, userId]
    );
    if (dupUserCheck.rows.length > 0) {
      return res.status(400).json(formatResponse(false, null, `Username "${cleanUsername}" already exists. Please choose a different username.`));
    }

    // 4. Validate Mobile Number (optional / if provided)
    const rawMobile = mobile_number !== undefined ? mobile_number : (mobileNumber !== undefined ? mobileNumber : (phone !== undefined ? phone : null));
    let cleanMobile = oldUser.mobile_number;
    if (rawMobile !== null && rawMobile !== undefined) {
      const numericMobile = String(rawMobile).trim().replace(/[\s\-()+]/g, '');
      if (numericMobile) {
        if (!isValidMobile(numericMobile)) {
          return res.status(400).json(formatResponse(false, null, 'Mobile number must be exactly 10 digits'));
        }
        cleanMobile = numericMobile;
      }
    }

    // 5. Validate Assigned Branch (required if provided, must exist & be active)
    const rawBranchId = branch_id !== undefined ? branch_id : (branchId !== undefined ? branchId : oldUser.branch_id);
    let targetBranchId = parseInt(rawBranchId, 10);
    if (isNaN(targetBranchId) || targetBranchId <= 0) {
      targetBranchId = oldUser.branch_id;
    }

    const branchCheck = await db.query(
      `SELECT branch_id, branch_name, branch_code FROM branches WHERE branch_id = $1 AND status = 'active'`,
      [targetBranchId]
    );
    if (branchCheck.rows.length === 0) {
      return res.status(400).json(formatResponse(false, null, 'Selected branch is invalid or inactive. Please choose a valid active branch.'));
    }
    let activeBranch = branchCheck.rows[0];
    const oldBranchName = activeBranch.branch_name;
    const oldBranchCode = activeBranch.branch_code;
    let branchUpdated = false;

    // 5b. Validate & prepare Branch Name update
    const rawBranchName = branch_name !== undefined ? branch_name : branchName;
    let cleanBranchName = activeBranch.branch_name;
    if (rawBranchName !== undefined && rawBranchName !== null) {
      cleanBranchName = String(rawBranchName).trim();
      if (!cleanBranchName) {
        return res.status(400).json(formatResponse(false, null, 'Branch Name is required'));
      }
      if (cleanBranchName.length < 2 || cleanBranchName.length > 150) {
        return res.status(400).json(formatResponse(false, null, 'Branch Name must be between 2 and 150 characters'));
      }

      // Check case-insensitive duplicate branch names against other active branches
      const dupBranchCheck = await db.query(
        `SELECT branch_id FROM branches WHERE LOWER(TRIM(branch_name)) = LOWER(TRIM($1)) AND branch_id != $2 AND status != 'deleted'`,
        [cleanBranchName, targetBranchId]
      );
      if (dupBranchCheck.rows.length > 0) {
        return res.status(400).json(formatResponse(false, null, `Branch name "${cleanBranchName}" already exists. Please choose a different branch name.`));
      }
    }

    // 5c. Validate & prepare Branch Code update (optional — allow clearing to null)
    const rawBranchCode = branch_code !== undefined ? branch_code : branchCode;
    let cleanBranchCode = activeBranch.branch_code;
    if (rawBranchCode !== undefined) {
      const trimmedBranchCode = rawBranchCode === null ? '' : String(rawBranchCode).trim().toUpperCase();
      if (!trimmedBranchCode) {
        cleanBranchCode = null;
      } else {
        if (trimmedBranchCode.length < 2 || trimmedBranchCode.length > 30) {
          return res.status(400).json(formatResponse(false, null, 'Branch Code must be between 2 and 30 characters'));
        }
        if (!/^[a-zA-Z0-9_.-]+$/.test(trimmedBranchCode)) {
          return res.status(400).json(formatResponse(false, null, 'Branch Code can only contain alphanumeric characters, hyphens, underscores, and dots'));
        }

        // Check uniqueness of branch_code against other active branches
        const dupCodeCheck = await db.query(
          `SELECT branch_id FROM branches WHERE LOWER(TRIM(branch_code)) = LOWER(TRIM($1)) AND branch_id != $2 AND status != 'deleted'`,
          [trimmedBranchCode, targetBranchId]
        );
        if (dupCodeCheck.rows.length > 0) {
          return res.status(400).json(formatResponse(false, null, `Branch code "${trimmedBranchCode}" already exists. Please choose a different branch code.`));
        }
        cleanBranchCode = trimmedBranchCode;
      }
    }

    // 6. Department (optional string)
    const rawDept = department !== undefined ? department : oldUser.department;
    const cleanDept = rawDept !== null && rawDept !== undefined ? String(rawDept).trim() : null;

    // 7. Execute transactional database update for User and Branch
    const client = await db.pool.connect();
    let updatedUser;
    try {
      await client.query('BEGIN');

      // Update branch if branch_name or branch_code changed
      if (cleanBranchName !== activeBranch.branch_name || cleanBranchCode !== activeBranch.branch_code) {
        const updateBranchRes = await client.query(
          `UPDATE branches
           SET branch_name = $1,
               branch_code = $2,
               updated_at = now()
           WHERE branch_id = $3
           RETURNING branch_id, branch_name, branch_code, address, phone_number, status, updated_at`,
          [cleanBranchName, cleanBranchCode, targetBranchId]
        );
        activeBranch = updateBranchRes.rows[0];
        branchUpdated = true;
      }

      // Update user record
      const updateRes = await client.query(
        `UPDATE users
         SET full_name = $1,
             username = $2,
             mobile_number = $3,
             department = $4,
             branch_id = $5,
             updated_at = now()
         WHERE user_id = $6
         RETURNING user_id, employee_id, full_name, username, mobile_number, email, gender, department, designation, branch_id, role, status, last_login_at, created_at, updated_at`,
        [
          cleanFullName,
          cleanUsername,
          cleanMobile || oldUser.mobile_number,
          cleanDept,
          targetBranchId,
          userId
        ]
      );

      await client.query('COMMIT');

      updatedUser = {
        ...updateRes.rows[0],
        branch_name: activeBranch.branch_name,
        branch_code: activeBranch.branch_code
      };
    } catch (txErr) {
      await client.query('ROLLBACK');
      throw txErr;
    } finally {
      client.release();
    }

    // 8. Generate refreshed JWT token with updated full_name, username, and branch details
    const tokenPayload = {
      user_id: updatedUser.user_id,
      employee_id: updatedUser.employee_id,
      full_name: updatedUser.full_name,
      username: updatedUser.username,
      role: updatedUser.role,
      branch_id: updatedUser.branch_id,
      branch_name: updatedUser.branch_name,
      branch_code: updatedUser.branch_code
    };

    const token = jwt.sign(tokenPayload, process.env.JWT_SECRET || 'super_secret_jwt_key_123!', {
      expiresIn: '24h'
    });

    // 9. Audit Logging
    res.locals.auditEntry = {
      module: 'Settings',
      action: branchUpdated ? 'Update Super Admin Profile & Branch Details' : 'Update Super Admin Profile',
      recordId: userId,
      oldValue: {
        full_name: oldUser.full_name,
        username: oldUser.username,
        mobile_number: oldUser.mobile_number,
        department: oldUser.department,
        branch_id: oldUser.branch_id,
        branch_name: oldBranchName,
        branch_code: oldBranchCode
      },
      newValue: {
        full_name: updatedUser.full_name,
        username: updatedUser.username,
        mobile_number: updatedUser.mobile_number,
        department: updatedUser.department,
        branch_id: updatedUser.branch_id,
        branch_name: activeBranch.branch_name,
        branch_code: activeBranch.branch_code
      }
    };

    return res.json(formatResponse(true, {
      user: updatedUser,
      branch: activeBranch,
      token
    }, 'Profile and branch details updated successfully'));
  } catch (err) {
    console.error('updateProfile error:', err);
    if (err.code === '23505') {
      const field = err.detail && err.detail.includes('mobile_number') ? 'Mobile number' :
                    err.detail && err.detail.includes('username') ? 'Username' : 'Field';
      return res.status(400).json(formatResponse(false, null, `${field} already exists`));
    }
    if (err.code === '22001') {
      return res.status(400).json(formatResponse(false, null, 'Mobile number must be exactly 10 digits'));
    }
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getBranches(req, res) {
  try {
    const result = await db.query(`
      SELECT branch_id, branch_name, branch_code, address, phone_number, status
      FROM branches
      WHERE status = 'active'
      ORDER BY branch_id ASC
    `);
    return res.json(formatResponse(true, result.rows, 'Active branches retrieved successfully'));
  } catch (err) {
    console.error('getBranches error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function updateBranch(req, res) {
  try {
    const branchId = parseInt(req.params.id, 10);
    if (isNaN(branchId) || branchId <= 0) {
      return res.status(400).json(formatResponse(false, null, 'Invalid branch ID'));
    }

    const { branch_name, branchName, branch_code, branchCode } = req.body;
    const branchCheck = await db.query(
      `SELECT branch_id, branch_name, branch_code, status FROM branches WHERE branch_id = $1 AND status != 'deleted'`,
      [branchId]
    );
    if (branchCheck.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Branch not found'));
    }
    const existingBranch = branchCheck.rows[0];

    let cleanBranchName = existingBranch.branch_name;
    const rawBranchName = branch_name !== undefined ? branch_name : branchName;
    if (rawBranchName !== undefined && rawBranchName !== null) {
      cleanBranchName = String(rawBranchName).trim();
      if (!cleanBranchName) {
        return res.status(400).json(formatResponse(false, null, 'Branch Name is required'));
      }
      if (cleanBranchName.length < 2 || cleanBranchName.length > 150) {
        return res.status(400).json(formatResponse(false, null, 'Branch Name must be between 2 and 150 characters'));
      }

      const dupCheck = await db.query(
        `SELECT branch_id FROM branches WHERE LOWER(TRIM(branch_name)) = LOWER(TRIM($1)) AND branch_id != $2 AND status != 'deleted'`,
        [cleanBranchName, branchId]
      );
      if (dupCheck.rows.length > 0) {
        return res.status(400).json(formatResponse(false, null, `Branch name "${cleanBranchName}" already exists. Please choose a different branch name.`));
      }
    }

    let cleanBranchCode = existingBranch.branch_code;
    const rawBranchCode = branch_code !== undefined ? branch_code : branchCode;
    if (rawBranchCode !== undefined && rawBranchCode !== null) {
      cleanBranchCode = String(rawBranchCode).trim().toUpperCase();
      if (!cleanBranchCode) {
        return res.status(400).json(formatResponse(false, null, 'Branch Code is required'));
      }
      if (cleanBranchCode.length < 2 || cleanBranchCode.length > 30) {
        return res.status(400).json(formatResponse(false, null, 'Branch Code must be between 2 and 30 characters'));
      }
      if (!/^[a-zA-Z0-9_.-]+$/.test(cleanBranchCode)) {
        return res.status(400).json(formatResponse(false, null, 'Branch Code can only contain alphanumeric characters, hyphens, underscores, and dots'));
      }

      const dupCodeCheck = await db.query(
        `SELECT branch_id FROM branches WHERE LOWER(TRIM(branch_code)) = LOWER(TRIM($1)) AND branch_id != $2 AND status != 'deleted'`,
        [cleanBranchCode, branchId]
      );
      if (dupCodeCheck.rows.length > 0) {
        return res.status(400).json(formatResponse(false, null, `Branch code "${cleanBranchCode}" already exists. Please choose a different branch code.`));
      }
    }

    const updateRes = await db.query(
      `UPDATE branches
       SET branch_name = $1,
           branch_code = $2,
           updated_at = now()
       WHERE branch_id = $3
       RETURNING branch_id, branch_name, branch_code, address, phone_number, status, updated_at`,
      [cleanBranchName, cleanBranchCode, branchId]
    );
    const updatedBranch = updateRes.rows[0];

    res.locals.auditEntry = {
      module: 'Settings',
      action: 'Update Branch Details',
      recordId: branchId,
      oldValue: {
        branch_id: branchId,
        branch_name: existingBranch.branch_name,
        branch_code: existingBranch.branch_code
      },
      newValue: {
        branch_id: branchId,
        branch_name: updatedBranch.branch_name,
        branch_code: updatedBranch.branch_code
      }
    };

    return res.json(formatResponse(true, updatedBranch, 'Branch details updated successfully'));
  } catch (err) {
    console.error('updateBranch error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

module.exports = {
  getPermissionsMatrix,
  updatePermissionsMatrix,
  getHospitalSettings,
  updateHospitalSettings,
  getMasterData,
  addMasterData,
  updateMasterData,
  toggleMasterDataStatus,
  getProfile,
  updateProfile,
  getBranches,
  updateBranch
};
