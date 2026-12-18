const db = require('../db');
const { formatResponse, escapeLike } = require('../utils/helpers');
const { resolveOrCreateLocation } = require('../utils/locationResolver');
const { validateDoctorAvailability, generateDoctorSlots } = require('../utils/doctorScheduleHelper');

// Helper to get today's date in IST (Asia/Kolkata)
function getTodayIST() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

// Helper to resolve doctor_id for current user
async function resolveDoctorId(userId) {
  const res = await db.query(`SELECT doctor_id FROM doctors WHERE user_id = $1`, [userId]);
  if (res.rows.length > 0) {
    return res.rows[0].doctor_id;
  }
  return null;
}

let packageRxFlagColsEnsured = false;
async function ensurePackageRxFlagColumns(client = db) {
  if (packageRxFlagColsEnsured) return;
  await client.query(`
    ALTER TABLE packages
      ADD COLUMN IF NOT EXISTS doctor_rx_updated BOOLEAN DEFAULT false,
      ADD COLUMN IF NOT EXISTS doctor_rx_updated_at TIMESTAMP
  `);
  await client.query(`
    ALTER TABLE payments
      ADD COLUMN IF NOT EXISTS doctor_rx_updated BOOLEAN DEFAULT false,
      ADD COLUMN IF NOT EXISTS doctor_rx_updated_at TIMESTAMP
  `);
  packageRxFlagColsEnsured = true;
}

async function markActivePackagesDoctorRxUpdated(client, patientId) {
  if (!patientId) return;
  await ensurePackageRxFlagColumns(client);
  await client.query(
    `UPDATE packages
     SET doctor_rx_updated = true, doctor_rx_updated_at = now()
     WHERE patient_id = $1 AND status IN ('active', 'pending')`,
    [patientId]
  );
  await client.query(
    `UPDATE payments
     SET doctor_rx_updated = true, doctor_rx_updated_at = now()
     WHERE patient_id = $1 AND status = 'success'`,
    [patientId]
  );
}

// 1. Dashboard
async function getDashboard(req, res) {
  try {
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);
    if (!docId && req.user.role !== 'super_admin') {
      return res.status(403).json(formatResponse(false, null, 'Doctor profile not found for this user account'));
    }

    const doctorFilterId = docId || (req.query.doctor_id ? parseInt(req.query.doctor_id) : null);
    const today = getTodayIST();

    // Appointments Counts today
    const apptsRes = await db.query(`
      SELECT 
        COUNT(*) as today_appts,
        COUNT(CASE WHEN status IN ('waiting', 'checked_in') THEN 1 END) as waiting,
        COUNT(CASE WHEN status = 'in_consultation' THEN 1 END) as in_consultation,
        COUNT(CASE WHEN status IN ('doctor_completed', 'completed', 'pro_pending', 'pro_completed', 'pharmacy_pending', 'dispensed') THEN 1 END) as completed_today
      FROM appointments
      WHERE ($1::integer IS NULL OR doctor_id = $1) AND appointment_date = $2
    `, [doctorFilterId, today]);

    // Upcoming Assigned Appointments Count (from today onward)
    const upcomingRes = await db.query(`
      SELECT COUNT(*) as upcoming_assigned
      FROM appointments
      WHERE ($1::integer IS NULL OR doctor_id = $1)
        AND appointment_date >= $2::date
        AND status NOT IN ('cancelled', 'completed', 'doctor_completed', 'pro_completed', 'dispensed')
    `, [doctorFilterId, today]);

    // Recommended Follow-ups Count today (including transferred patients)
    const followupsRes = await db.query(`
      SELECT COUNT(*) as recommended_followups
      FROM consultations c
      JOIN appointments a ON c.appointment_id = a.appointment_id
      WHERE ($1::integer IS NULL OR c.doctor_id = $1 OR a.doctor_id = $1)
        AND c.followup_recommended = true
        AND (c.followup_recommended_date = $2::date OR DATE(c.created_at) = $2::date)
    `, [doctorFilterId, today]);

    // Read-only My Follow-up View (recent recommendations history, including transferred patients)
    const followupHistoryRes = await db.query(`
      SELECT c.consultation_id, c.appointment_id, c.patient_id, p.full_name as patient_name,
             c.followup_recommended_date, c.followup_instructions, c.created_at, a.status as appointment_status
      FROM consultations c
      JOIN patients p ON c.patient_id = p.patient_id
      JOIN appointments a ON c.appointment_id = a.appointment_id
      WHERE ($1::integer IS NULL OR c.doctor_id = $1 OR a.doctor_id = $1) AND c.followup_recommended = true
      ORDER BY c.created_at DESC LIMIT 10
    `, [doctorFilterId]);

    // Target Summary for current month
    const now = new Date();
    const curMonth = now.getMonth() + 1;
    const curYear = now.getFullYear();

    const targetRes = await db.query(`
      SELECT revenue_target, unit_target, referral_target
      FROM doctor_targets
      WHERE ($1::integer IS NULL OR doctor_id = $1) AND month = $2 AND year = $3
    `, [doctorFilterId, curMonth, curYear]);

    // Target achievement calculations
    let revTarget = 200000;
    let unitTarget = 300000;
    let refTarget = 30000;

    if (targetRes.rows.length > 0) {
      revTarget = parseFloat(targetRes.rows[0].revenue_target || 200000);
      unitTarget = parseFloat(targetRes.rows[0].unit_target || 300000);
      refTarget = parseFloat(targetRes.rows[0].referral_target || 30000);
    }

    // Revenue achieved (consultation bills completed for doctor, net of refunds)
    const revAchievedRes = await db.query(`
      SELECT (
        COALESCE(SUM(b.final_amount), 0) -
        COALESCE((SELECT SUM(r.amount) FROM refunds r JOIN bills rb ON r.bill_id = rb.bill_id WHERE ($1::integer IS NULL OR rb.doctor_id = $1) AND EXTRACT(MONTH FROM r.created_at) = $2 AND EXTRACT(YEAR FROM r.created_at) = $3), 0)
      ) as total_revenue, COUNT(*) as completed_units
      FROM bills b
      WHERE ($1::integer IS NULL OR b.doctor_id = $1)
        AND b.status != 'refunded'
        AND EXTRACT(MONTH FROM b.created_at) = $2 AND EXTRACT(YEAR FROM b.created_at) = $3
    `, [doctorFilterId, curMonth, curYear]);

    const revAchieved = parseFloat(revAchievedRes.rows[0].total_revenue || 0);
    const unitAchieved = parseInt(revAchievedRes.rows[0].completed_units || 0) * 500; // estimated unit revenue
    const refAchievedRes = await db.query(`
      SELECT COUNT(*) as referrals FROM appointments
      WHERE ($1::integer IS NULL OR doctor_id = $1) AND appointment_type = 'new'
        AND EXTRACT(MONTH FROM appointment_date) = $2 AND EXTRACT(YEAR FROM appointment_date) = $3
    `, [doctorFilterId, curMonth, curYear]);
    const refAchieved = parseInt(refAchievedRes.rows[0].referrals || 0);

    const stats = apptsRes.rows[0];
    const dashboardData = {
      today_appts: parseInt(stats.today_appts || 0),
      waiting: parseInt(stats.waiting || 0),
      in_consultation: parseInt(stats.in_consultation || 0),
      completed_today: parseInt(stats.completed_today || 0),
      upcoming_assigned: parseInt(upcomingRes.rows[0]?.upcoming_assigned || 0),
      recommended_followups: parseInt(followupsRes.rows[0].recommended_followups || 0),
      my_followup_view: followupHistoryRes.rows,
      target_summary: {
        month: curMonth,
        year: curYear,
        revenue_target: {
          target: revTarget,
          achieved: revAchieved,
          remaining: Math.max(0, revTarget - revAchieved),
          achievement_pct: revTarget > 0 ? Math.min(100, parseFloat(((revAchieved / revTarget) * 100).toFixed(1))) : 0
        },
        unit_target: {
          target: unitTarget,
          achieved: unitAchieved,
          remaining: Math.max(0, unitTarget - unitAchieved),
          achievement_pct: unitTarget > 0 ? Math.min(100, parseFloat(((unitAchieved / unitTarget) * 100).toFixed(1))) : 0
        },
        referral_target: {
          target: refTarget,
          achieved: refAchieved,
          remaining: Math.max(0, refTarget - refAchieved),
          achievement_pct: refTarget > 0 ? Math.min(100, parseFloat(((refAchieved / refTarget) * 100).toFixed(1))) : 0
        }
      }
    };

    return res.json(formatResponse(true, dashboardData, 'Doctor dashboard retrieved successfully'));
  } catch (err) {
    console.error('getDoctorDashboard error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 2. Today's Appointments (also handles any single date via ?date=YYYY-MM-DD)
async function getTodayAppointments(req, res) {
  try {
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);
    const doctorFilterId = docId || (req.query.doctor_id ? parseInt(req.query.doctor_id) : null);

    const { type, status, date } = req.query;
    const targetDate = date || getTodayIST();

    let query = `
      SELECT a.appointment_id, a.appointment_id as token_number, a.patient_id,
             p.registration_id, p.full_name as patient_name, p.age, p.gender,
             a.appointment_date, a.appointment_time, a.appointment_type, a.status, a.created_at as checkin_time,
             u.full_name as doctor_name, d.specialization,
             c.consultation_id
      FROM appointments a
      JOIN patients p ON a.patient_id = p.patient_id
      JOIN doctors d ON a.doctor_id = d.doctor_id
      JOIN users u ON d.user_id = u.user_id
      LEFT JOIN LATERAL (
        SELECT consultation_id FROM consultations 
        WHERE appointment_id = a.appointment_id 
        ORDER BY consultation_id DESC LIMIT 1
      ) c ON true
      WHERE ($1::integer IS NULL OR a.doctor_id = $1) AND a.appointment_date = $2
    `;
    const params = [doctorFilterId, targetDate];

    if (type) {
      params.push(type);
      query += ` AND a.appointment_type = $${params.length}`;
    }
    if (status) {
      params.push(status);
      query += ` AND a.status = $${params.length}`;
    }

    query += ` ORDER BY a.appointment_id ASC, a.appointment_time ASC`;
    const result = await db.query(query, params);

    return res.json(formatResponse(true, result.rows, 'Doctor appointments retrieved successfully'));
  } catch (err) {
    console.error('getTodayAppointments error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 2b. Upcoming Appointments — returns all active appointments from today onward (next 60 days)
// This is critical for Doctor B to discover newly-reassigned future appointments
async function getUpcomingAppointments(req, res) {
  try {
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);
    const doctorFilterId = docId || (req.query.doctor_id ? parseInt(req.query.doctor_id) : null);

    const { type, days = 60 } = req.query;
    const today = getTodayIST();
    const maxDays = Math.min(parseInt(days) || 60, 180); // cap at 180 days
    const endDate = new Date(Date.now() + maxDays * 86400000).toISOString().split('T')[0];

    let query = `
      SELECT a.appointment_id, a.patient_id,
             p.registration_id, p.full_name as patient_name, p.age, p.gender,
             a.appointment_date, a.appointment_time, a.appointment_type, a.status,
             u.full_name as doctor_name, d.specialization,
             c.consultation_id
      FROM appointments a
      JOIN patients p ON a.patient_id = p.patient_id
      JOIN doctors d ON a.doctor_id = d.doctor_id
      JOIN users u ON d.user_id = u.user_id
      LEFT JOIN LATERAL (
        SELECT consultation_id FROM consultations
        WHERE appointment_id = a.appointment_id
        ORDER BY consultation_id DESC LIMIT 1
      ) c ON true
      WHERE ($1::integer IS NULL OR a.doctor_id = $1)
        AND a.appointment_date >= $2
        AND a.appointment_date <= $3
        AND a.status NOT IN ('cancelled', 'completed', 'doctor_completed', 'pro_completed', 'dispensed')
    `;
    const params = [doctorFilterId, today, endDate];

    if (type) {
      params.push(type);
      query += ` AND a.appointment_type = $${params.length}`;
    }

    query += ` ORDER BY a.appointment_date ASC, a.appointment_time ASC`;
    const result = await db.query(query, params);

    return res.json(formatResponse(true, result.rows, 'Upcoming appointments retrieved successfully'));
  } catch (err) {
    console.error('getUpcomingAppointments error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 3. Patient Queue
async function getPatientQueue(req, res) {
  try {
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);
    const doctorFilterId = docId || (req.query.doctor_id ? parseInt(req.query.doctor_id) : null);
    const today = getTodayIST();

    const result = await db.query(`
      SELECT a.appointment_id, a.appointment_id as token_number, a.patient_id,
             p.registration_id, p.full_name as patient_name, p.age, p.gender,
             a.appointment_time, a.appointment_type, a.doctor_id,
             EXTRACT(EPOCH FROM (now() - a.updated_at))/60 as waiting_time_minutes,
             a.status,
             c.consultation_id
      FROM appointments a
      JOIN patients p ON a.patient_id = p.patient_id
      LEFT JOIN LATERAL (
        SELECT consultation_id FROM consultations 
        WHERE appointment_id = a.appointment_id 
        ORDER BY consultation_id DESC LIMIT 1
      ) c ON true
      WHERE ($1::integer IS NULL OR a.doctor_id = $1)
        AND a.appointment_date = $2
        AND a.status IN ('waiting', 'checked_in', 'in_consultation')
      ORDER BY CASE WHEN a.status = 'in_consultation' THEN 1 ELSE 2 END, a.appointment_id ASC
    `, [doctorFilterId, today]);

    const formattedQueue = result.rows.map(r => ({
      ...r,
      waiting_time_minutes: Math.max(0, Math.floor(r.waiting_time_minutes || 0))
    }));

    return res.json(formatResponse(true, formattedQueue, 'Doctor patient queue retrieved successfully'));
  } catch (err) {
    console.error('getPatientQueue error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 4. Patients Search & Overview
async function getPatients(req, res) {
  try {
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);
    const doctorFilterId = docId || (req.query.doctor_id ? parseInt(req.query.doctor_id) : null);

    const { search, date } = req.query;

    let query = `
      SELECT DISTINCT p.patient_id, p.registration_id, p.full_name as patient_name,
             p.mobile_number, p.age, p.gender, p.village, p.mandal,
             MAX(a.appointment_date) as last_visit_date, MAX(a.status) as last_status
      FROM patients p
      JOIN appointments a ON p.patient_id = a.patient_id
      WHERE ($1::integer IS NULL OR a.doctor_id = $1)
    `;
    const params = [doctorFilterId];

    const rawSearch = (search || req.query.q || '').trim();

    if (rawSearch && rawSearch !== '%') {
      const esc = escapeLike(rawSearch);
      const cleanDigits = rawSearch.replace(/\D/g, '');
      const num = parseInt(rawSearch);

      const orClauses = [
        `p.full_name ILIKE $${params.length + 1}`,
        `p.mobile_number ILIKE $${params.length + 1}`,
        `p.registration_id ILIKE $${params.length + 1}`
      ];
      params.push(`%${esc}%`);

      if (!isNaN(num) && String(num) === rawSearch) {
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
    if (date) {
      params.push(date);
      query += ` AND a.appointment_date = $${params.length}`;
    }

    if (rawSearch && rawSearch !== '%') {
      const exactIdx = params.length + 1;
      params.push(rawSearch);
      const prefixIdx = params.length + 1;
      params.push(`${escapeLike(rawSearch)}%`);

      query += ` GROUP BY p.patient_id, p.registration_id, p.full_name, p.mobile_number, p.age, p.gender, p.village, p.mandal
                 ORDER BY 
                   CASE 
                     WHEN LOWER(p.full_name) = LOWER($${exactIdx}) OR p.mobile_number = $${exactIdx} OR LOWER(p.registration_id) = LOWER($${exactIdx}) THEN 1
                     WHEN LOWER(p.full_name) ILIKE $${prefixIdx} OR p.mobile_number ILIKE $${prefixIdx} OR LOWER(p.registration_id) ILIKE $${prefixIdx} THEN 2
                     ELSE 3
                   END,
                   last_visit_date DESC LIMIT 50`;
    } else {
      query += ` GROUP BY p.patient_id, p.registration_id, p.full_name, p.mobile_number, p.age, p.gender, p.village, p.mandal ORDER BY last_visit_date DESC LIMIT 50`;
    }

    const result = await db.query(query, params);

    return res.json(formatResponse(true, result.rows, 'Patients list retrieved successfully'));
  } catch (err) {
    console.error('getPatients error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getPatientOverview(req, res) {
  try {
    const patientId = parseInt(req.params.id);
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);

    // Patient basic details
    const patRes = await db.query(`SELECT * FROM patients WHERE patient_id = $1`, [patientId]);
    if (patRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Patient not found'));
    }

    const patient = patRes.rows[0];

    // Previous Consultations History
    const consultsRes = await db.query(`
      SELECT c.*,
             md.name as primary_diagnosis_name,
             sd.name as secondary_diagnosis_name,
             u.full_name as doctor_name,
             TO_CHAR(a.appointment_date, 'YYYY-MM-DD') as appointment_date,
             a.appointment_time::text as appointment_time,
             a.appointment_type
      FROM consultations c
      LEFT JOIN appointments a ON c.appointment_id = a.appointment_id
      LEFT JOIN master_diagnoses md ON c.primary_diagnosis_id = md.id
      LEFT JOIN master_diagnoses sd ON c.secondary_diagnosis_id = sd.id
      JOIN doctors d ON c.doctor_id = d.doctor_id
      JOIN users u ON d.user_id = u.user_id
      WHERE c.patient_id = $1 AND c.status = 'completed'
      ORDER BY COALESCE(a.appointment_date, c.created_at::date) DESC, c.created_at DESC
      LIMIT 50
    `, [patientId]);

    // Doctor-Only Consultation Documents (strictly visible to doctor role)
    let doctorDocs = [];
    if (req.user.role === 'doctor') {
      await ensureDoctorConsultationDocsTable(db);
      const docsRes = await db.query(`
        SELECT doc.id, doc.consultation_id, doc.patient_id, doc.file_name, doc.mime_type, doc.notes, doc.created_at,
               u.full_name as uploaded_by_name
        FROM doctor_consultation_documents doc
        LEFT JOIN users u ON doc.uploaded_by = u.user_id
        WHERE doc.patient_id = $1
        ORDER BY doc.id DESC
        LIMIT 100
      `, [patientId]);
      doctorDocs = docsRes.rows;
    }

    // Previous Prescriptions
    const prescRes = await db.query(`
      SELECT pr.id as prescription_id, pr.consultation_id, pr.created_at, u.full_name as doctor_name,
             json_agg(json_build_object(
               'medicine_name', mm.medicine_name,
               'dosage', pi.dosage,
               'frequency', pi.frequency,
               'duration_days', pi.duration_days,
               'route', pi.route,
               'quantity', pi.quantity
             ) ORDER BY pi.id ASC) as medicines
      FROM prescriptions pr
      JOIN doctors d ON pr.doctor_id = d.doctor_id
      JOIN users u ON d.user_id = u.user_id
      JOIN prescription_items pi ON pr.id = pi.prescription_id
      JOIN medicine_master mm ON pi.medicine_id = mm.id
      WHERE pr.patient_id = $1 AND pr.package_id IS NULL
      GROUP BY pr.id, pr.consultation_id, pr.created_at, u.full_name
      ORDER BY pr.created_at DESC LIMIT 50
    `, [patientId]);

    // PRO Package Prescriptions (with Given Date, exact Renewal Date = to_date, and edited medicines)
    const pkgPrescRes = await db.query(`
      SELECT pkg.package_id,
             pkg.package_name,
             pkg.package_type,
             pkg.status,
             pkg.from_date as given_date,
             pkg.to_date as end_date,
             pkg.to_date as renewal_date,
             pkg.updated_at,
             COALESCE(pro_u.full_name, 'PRO') as pro_name,
             pr.id as prescription_id,
             COALESCE(
               json_agg(
                 json_build_object(
                   'medicine_name', mm.medicine_name,
                   'dosage', pi.dosage,
                   'frequency', pi.frequency,
                   'duration_days', pi.duration_days,
                   'route', pi.route,
                   'quantity', pi.quantity
                 ) ORDER BY pi.id ASC
               ) FILTER (WHERE pi.id IS NOT NULL),
               '[]'::json
             ) as medicines
      FROM packages pkg
      LEFT JOIN users pro_u ON pkg.created_by = pro_u.user_id
      LEFT JOIN prescriptions pr ON pr.package_id = pkg.package_id OR pkg.prescription_id = pr.id
      LEFT JOIN prescription_items pi ON pr.id = pi.prescription_id
      LEFT JOIN medicine_master mm ON pi.medicine_id = mm.id
      WHERE pkg.patient_id = $1
      GROUP BY pkg.package_id, pkg.package_name, pkg.package_type, pkg.status,
               pkg.from_date, pkg.to_date, pkg.updated_at, pro_u.full_name, pr.id
      ORDER BY pkg.package_id DESC
      LIMIT 20
    `, [patientId]);

    // Previous Treatment Plans
    const treatRes = await db.query(`
      SELECT * FROM treatment_plans WHERE patient_id = $1 ORDER BY created_at DESC LIMIT 10
    `, [patientId]);

    // Mask doctor_notes & documents if non-doctor user calls overview
    const docsByConsult = new Map();
    for (const d of doctorDocs) {
      if (!docsByConsult.has(d.consultation_id)) docsByConsult.set(d.consultation_id, []);
      docsByConsult.get(d.consultation_id).push(d);
    }
    const sanitizedConsultations = consultsRes.rows.map(c => {
      if (req.user.role !== 'doctor' && req.user.role !== 'super_admin') {
        delete c.doctor_notes;
      }
      return {
        ...c,
        documents: req.user.role === 'doctor' ? (docsByConsult.get(c.consultation_id) || []) : []
      };
    });

    return res.json(formatResponse(true, {
      patient,
      previous_consultations: sanitizedConsultations,
      previous_prescriptions: prescRes.rows,
      package_prescriptions: pkgPrescRes.rows,
      previous_treatments: treatRes.rows,
      doctor_documents: doctorDocs
    }, 'Patient overview retrieved successfully'));

  } catch (err) {
    console.error('getPatientOverview error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 5. Start Consultation
async function startConsultation(req, res) {
  try {
    const { appointment_id } = req.body;
    if (!appointment_id) {
      return res.status(400).json(formatResponse(false, null, 'appointment_id is required'));
    }

    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);

    // Validate appointment exists and belongs to doctor
    const apptRes = await db.query(`
      SELECT * FROM appointments WHERE appointment_id = $1
    `, [parseInt(appointment_id)]);

    if (apptRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Appointment not found'));
    }

    const appt = apptRes.rows[0];

    if (docId && appt.doctor_id !== docId && req.user.role !== 'super_admin') {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Appointment is assigned to another doctor'));
    }

    const existingConsult = await db.query(`
      SELECT * FROM consultations WHERE appointment_id = $1 ORDER BY consultation_id DESC LIMIT 1
    `, [appt.appointment_id]);
    if (existingConsult.rows.length > 0) {
      if (appt.status !== 'in_consultation') {
        await db.query(`
          UPDATE appointments SET status = 'in_consultation', updated_at = now()
          WHERE appointment_id = $1
        `, [appt.appointment_id]);
      }
      return res.json(formatResponse(true, existingConsult.rows[0], 'Consultation already started. Active draft loaded.'));
    }

    if (appt.status !== 'waiting' && appt.status !== 'checked_in' && appt.status !== 'scheduled' && appt.status !== 'in_consultation') {
      return res.status(400).json(formatResponse(false, null, 'Cannot start consultation for completed/cancelled appointment'));
    }

    // Insert new consultation row
    const consultRes = await db.query(`
      INSERT INTO consultations (
        appointment_id, patient_id, doctor_id, status, start_time, branch_id
      ) VALUES ($1, $2, $3, 'draft', now(), $4)
      RETURNING *
    `, [appt.appointment_id, appt.patient_id, appt.doctor_id, appt.branch_id || 1]);

    // Transition appointment status to in_consultation
    await db.query(`
      UPDATE appointments SET status = 'in_consultation', updated_at = now()
      WHERE appointment_id = $1
    `, [appt.appointment_id]);

    res.locals.auditEntry = { module: 'Doctor Consultation', action: 'Start Consultation', recordId: consultRes.rows[0].consultation_id, newValue: consultRes.rows[0] };
    return res.status(201).json(formatResponse(true, consultRes.rows[0], 'Consultation started successfully'));

  } catch (err) {
    console.error('startConsultation error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 6. Update Clinical Consultation Data
async function updateConsultation(req, res) {
  try {
    const consultId = parseInt(req.params.id);
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);

    const checkRes = await db.query(`SELECT * FROM consultations WHERE consultation_id = $1`, [consultId]);
    if (checkRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Consultation not found'));
    }

    const consult = checkRes.rows[0];
    if (docId && consult.doctor_id !== docId && req.user.role !== 'super_admin') {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot edit another doctor consultation'));
    }

    const {
      present_illness, previous_medical_history, previous_treatment_history, surgical_history, family_history, current_medications, other_history,
      allergy_status, allergies, height_cm, weight_kg, temperature, pulse_rate, bp_systolic, bp_diastolic, respiratory_rate, spo2, other_vitals,
      chief_complaint, complaint_duration, complaint_severity, complaint_onset, associated_symptoms,
      symptoms, symptom_progression, general_examination, physical_examination, system_examination, local_examination, other_findings,
      primary_diagnosis_id, primary_diagnosis_text, secondary_diagnosis_id, secondary_diagnosis_text, diagnosis_description, diagnosis_notes,
      investigations, followup_recommended, followup_recommended_date, followup_instructions,
      pro_required, pro_reason, pro_priority, pro_instructions, doctor_notes
    } = req.body;

    const hasFollowupDate = Object.prototype.hasOwnProperty.call(req.body, 'followup_recommended_date');
    const clearFollowupDate = followup_recommended === false || (hasFollowupDate && !followup_recommended_date);

    // Server-side BMI calculation
    let calculatedBmi = null;
    const h = height_cm !== undefined ? parseFloat(height_cm) : (consult.height_cm ? parseFloat(consult.height_cm) : null);
    const w = weight_kg !== undefined ? parseFloat(weight_kg) : (consult.weight_kg ? parseFloat(consult.weight_kg) : null);
    if (h && w && h > 0) {
      calculatedBmi = parseFloat((w / Math.pow(h / 100, 2)).toFixed(1));
    }

    const updateRes = await db.query(`
      UPDATE consultations SET
        present_illness = COALESCE($1, present_illness),
        previous_medical_history = COALESCE($2, previous_medical_history),
        previous_treatment_history = COALESCE($3, previous_treatment_history),
        surgical_history = COALESCE($4, surgical_history),
        family_history = COALESCE($5, family_history),
        current_medications = COALESCE($6, current_medications),
        other_history = COALESCE($7, other_history),
        allergy_status = COALESCE($8, allergy_status),
        allergies = COALESCE($9::jsonb, allergies),
        height_cm = COALESCE($10, height_cm),
        weight_kg = COALESCE($11, weight_kg),
        temperature = COALESCE($12, temperature),
        pulse_rate = COALESCE($13, pulse_rate),
        bp_systolic = COALESCE($14, bp_systolic),
        bp_diastolic = COALESCE($15, bp_diastolic),
        respiratory_rate = COALESCE($16, respiratory_rate),
        spo2 = COALESCE($17, spo2),
        bmi = COALESCE($18, bmi),
        other_vitals = COALESCE($19::jsonb, other_vitals),
        chief_complaint = COALESCE($20, chief_complaint),
        complaint_duration = COALESCE($21, complaint_duration),
        complaint_severity = COALESCE($22, complaint_severity),
        complaint_onset = COALESCE($23, complaint_onset),
        associated_symptoms = COALESCE($24::jsonb, associated_symptoms),
        symptoms = COALESCE($25, symptoms),
        symptom_progression = COALESCE($26, symptom_progression),
        general_examination = COALESCE($27, general_examination),
        physical_examination = COALESCE($28, physical_examination),
        system_examination = COALESCE($29, system_examination),
        local_examination = COALESCE($30, local_examination),
        other_findings = COALESCE($31, other_findings),
        primary_diagnosis_id = COALESCE($32, primary_diagnosis_id),
        primary_diagnosis_text = COALESCE($33, primary_diagnosis_text),
        secondary_diagnosis_id = COALESCE($34, secondary_diagnosis_id),
        secondary_diagnosis_text = COALESCE($35, secondary_diagnosis_text),
        diagnosis_description = COALESCE($36, diagnosis_description),
        diagnosis_notes = COALESCE($37, diagnosis_notes),
        investigations = COALESCE($38::jsonb, investigations),
        followup_recommended = COALESCE($39, followup_recommended),
        followup_recommended_date = CASE WHEN $47 THEN NULL ELSE COALESCE($40, followup_recommended_date) END,
        followup_instructions = COALESCE($41, followup_instructions),
        pro_required = COALESCE($42, pro_required),
        pro_reason = COALESCE($43, pro_reason),
        pro_priority = COALESCE($44, pro_priority),
        pro_instructions = COALESCE($45, pro_instructions),
        doctor_notes = COALESCE($46, doctor_notes),
        updated_at = now()
      WHERE consultation_id = $48
      RETURNING *
    `, [
      present_illness || null, previous_medical_history || null, previous_treatment_history || null, surgical_history || null, family_history || null, current_medications || null, other_history || null,
      allergy_status || null, allergies ? JSON.stringify(allergies) : null,
      height_cm || null, weight_kg || null, temperature || null, pulse_rate || null, bp_systolic || null, bp_diastolic || null, respiratory_rate || null, spo2 || null, calculatedBmi,
      other_vitals ? JSON.stringify(other_vitals) : null,
      chief_complaint || null, complaint_duration || null, complaint_severity || null, complaint_onset || null, associated_symptoms ? JSON.stringify(associated_symptoms) : null,
      symptoms || null, symptom_progression || null, general_examination || null, physical_examination || null, system_examination || null, local_examination || null, other_findings || null,
      primary_diagnosis_id || null, primary_diagnosis_text || null, secondary_diagnosis_id || null, secondary_diagnosis_text || null, diagnosis_description || null, diagnosis_notes || null,
      investigations ? JSON.stringify(investigations) : null,
      followup_recommended !== undefined ? followup_recommended : null, followup_recommended_date || null, followup_instructions || null,
      pro_required !== undefined ? pro_required : null, pro_reason || null, pro_priority || null, pro_instructions || null, doctor_notes || null,
      clearFollowupDate,
      consultId
    ]);

    if (updateRes.rows[0]?.patient_id) {
      await markActivePackagesDoctorRxUpdated(db, updateRes.rows[0].patient_id);
    }

    res.locals.auditEntry = { module: 'Doctor Consultation', action: 'Update Clinical Data', recordId: consultId, newValue: updateRes.rows[0] };
    return res.json(formatResponse(true, updateRes.rows[0], 'Consultation clinical data updated successfully'));

  } catch (err) {
    console.error('updateConsultation error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 7. Master Diagnoses Search
async function searchDiagnoses(req, res) {
  try {
    const rawQ = (req.query.q || req.query.search || '').trim();
    const queryTerm = (rawQ && rawQ !== '%') ? `%${escapeLike(rawQ)}%` : '%';

    const result = await db.query(`
      SELECT id, name, COALESCE(category, 'General') as category,
        CASE 
          WHEN LOWER(name) = LOWER($2) THEN 1
          WHEN LOWER(name) ILIKE $3 THEN 2
          ELSE 3
        END as rank
      FROM (
        SELECT id, name, category, status FROM master_diagnoses
        UNION ALL
        SELECT id, name, 'Ailment' as category, status FROM master_ailments
      ) combined
      WHERE status = 'active' AND name ILIKE $1
      ORDER BY rank ASC, name ASC LIMIT 30
    `, [queryTerm, rawQ, `${escapeLike(rawQ)}%`]);

    return res.json(formatResponse(true, result.rows, 'Master diagnoses search retrieved successfully'));
  } catch (err) {
    console.error('searchDiagnoses error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 8. Prescription Management
async function createPrescription(req, res) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const { consultation_id, medicines, allow_empty } = req.body;

    if (!consultation_id || !Array.isArray(medicines) || (medicines.length === 0 && !allow_empty)) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'consultation_id and non-empty medicines array are required'));
    }

    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);

    const consultRes = await client.query(`SELECT * FROM consultations WHERE consultation_id = $1`, [parseInt(consultation_id)]);
    if (consultRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Consultation not found'));
    }

    const consult = consultRes.rows[0];
    if (docId && consult.doctor_id !== docId && req.user.role !== 'super_admin') {
      await client.query('ROLLBACK');
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot create prescription for another doctor consultation'));
    }

    // Check if prescription already exists for this consultation / appointment
    const existingRxRes = await client.query(
      `SELECT * FROM prescriptions WHERE consultation_id = $1 OR (appointment_id = $2 AND appointment_id IS NOT NULL) ORDER BY id ASC`,
      [consult.consultation_id, consult.appointment_id]
    );

    // Handle explicit clearing of all medicines when doctor removes every item
    if (medicines.length === 0 && allow_empty) {
      if (existingRxRes.rows.length === 0) {
        await markActivePackagesDoctorRxUpdated(client, consult.patient_id);

    await client.query('COMMIT');
        return res.json(formatResponse(true, { prescription: null, items: [] }, 'No prescription to clear'));
      }

      const rxIds = existingRxRes.rows.map(r => r.id);
      const lockedRes = await client.query(
        `SELECT pi.id, mm.medicine_name, pi.dispense_status, pi.dispensed_quantity,
                EXISTS(
                  SELECT 1 FROM bill_items bi
                  JOIN bills b ON bi.bill_id = b.bill_id
                  WHERE bi.rx_item_id = pi.id
                    AND COALESCE(b.status::text, '') NOT IN ('cancelled', 'refunded')
                ) AS is_billed
         FROM prescription_items pi
         LEFT JOIN medicine_master mm ON pi.medicine_id = mm.id
         WHERE pi.prescription_id = ANY($1::int[])`,
        [rxIds]
      );
      const lockedItem = lockedRes.rows.find(
        r => r.is_billed || ['dispensed', 'partially_dispensed'].includes(r.dispense_status) || (parseInt(r.dispensed_quantity, 10) || 0) > 0
      );
      if (lockedItem) {
        await client.query('ROLLBACK');
        return res.status(409).json(
          formatResponse(false, null, `Cannot remove "${lockedItem.medicine_name || 'medicine'}" because it has already been dispensed or billed`)
        );
      }

      await client.query(`DELETE FROM prescription_items WHERE prescription_id = ANY($1::int[])`, [rxIds]);
      await client.query(`DELETE FROM prescriptions WHERE id = ANY($1::int[])`, [rxIds]);
      await markActivePackagesDoctorRxUpdated(client, consult.patient_id);

    await client.query('COMMIT');

      res.locals.auditEntry = { module: 'Doctor Prescription', action: 'Clear Prescription', recordId: rxIds[0], newValue: { consultation_id: consult.consultation_id, items: [] } };
      return res.json(formatResponse(true, { prescription: null, items: [] }, 'Prescription cleared successfully'));
    }

    let prescription;
    let existingItems = [];
    if (existingRxRes.rows.length > 0) {
      prescription = existingRxRes.rows[0];
      prescription.prescription_id = prescription.id;

      // Update consultation_id and appointment_id if missing
      await client.query(`
        UPDATE prescriptions 
        SET consultation_id = $1, appointment_id = $2, patient_id = $3, doctor_id = $4
        WHERE id = $5
      `, [consult.consultation_id, consult.appointment_id, consult.patient_id, consult.doctor_id, prescription.id]);

      const existingItemsRes = await client.query(
        `SELECT pi.*, mm.medicine_name,
                EXISTS(
                  SELECT 1 FROM bill_items bi
                  JOIN bills b ON bi.bill_id = b.bill_id
                  WHERE bi.rx_item_id = pi.id
                    AND COALESCE(b.status::text, '') NOT IN ('cancelled', 'refunded')
                ) AS is_billed
         FROM prescription_items pi
         LEFT JOIN medicine_master mm ON pi.medicine_id = mm.id
         WHERE pi.prescription_id = $1
         ORDER BY pi.id ASC`,
        [prescription.id]
      );
      existingItems = existingItemsRes.rows;

      // If any extraneous duplicate prescriptions exist without billed/dispensed items, remove them
      if (existingRxRes.rows.length > 1) {
        const extraRxIds = existingRxRes.rows.slice(1).map(r => r.id);
        await client.query(`DELETE FROM prescription_items WHERE prescription_id = ANY($1::int[])`, [extraRxIds]);
        await client.query(`DELETE FROM prescriptions WHERE id = ANY($1::int[])`, [extraRxIds]);
      }
    } else {
      // Insert new prescription record
      const prescRes = await client.query(`
        INSERT INTO prescriptions (
          consultation_id, patient_id, doctor_id, appointment_id
        ) VALUES ($1, $2, $3, $4)
        RETURNING *
      `, [consult.consultation_id, consult.patient_id, consult.doctor_id, consult.appointment_id]);

      prescription = prescRes.rows[0];
      prescription.prescription_id = prescription.id;
    }

    // Reconcile incoming medicines against existing items in place to preserve rx_item_id links and dispensing history
    const usedExistingIds = new Set();
    const matchedEntries = medicines.map(item => {
      const medId = parseInt(item.medicine_id || item.id, 10);
      const itemId = item.item_id ? parseInt(item.item_id, 10) : null;
      let match = null;
      if (itemId) {
        match = existingItems.find(ei => ei.id === itemId && ei.medicine_id === medId && !usedExistingIds.has(ei.id));
      }
      if (!match && medId) {
        match = existingItems.find(ei => ei.medicine_id === medId && !usedExistingIds.has(ei.id));
      }
      if (match) usedExistingIds.add(match.id);
      return { item, medId, match };
    });

    const removedItems = existingItems.filter(ei => !usedExistingIds.has(ei.id));
    for (const rem of removedItems) {
      const isDispensed = ['dispensed', 'partially_dispensed'].includes(rem.dispense_status) || (parseInt(rem.dispensed_quantity, 10) || 0) > 0;
      if (isDispensed || rem.is_billed) {
        await client.query('ROLLBACK');
        return res.status(409).json(
          formatResponse(false, null, `Cannot remove "${rem.medicine_name || 'medicine'}" because it has already been dispensed or billed`)
        );
      }
    }
    if (removedItems.length > 0) {
      const removedIds = removedItems.map(r => r.id);
      await client.query(`
        UPDATE prescription_clarifications
        SET status = 'resolved',
            doctor_response = COALESCE(doctor_response, 'Medicine removed or replaced by doctor'),
            responded_by = $2,
            responded_at = now()
        WHERE prescription_item_id = ANY($1::int[])
          AND status = 'open'
      `, [removedIds, req.user.user_id]);
      await client.query(`DELETE FROM prescription_items WHERE id = ANY($1::int[])`, [removedIds]);
    }

    const savedItems = [];

    for (const { item, medId, match } of matchedEntries) {
      const nextDosage = item.dosage || '1 tab';
      const nextQty = parseInt(item.quantity, 10) || 1;
      const nextFreq = item.frequency || null;
      const nextRoute = item.route || 'oral';
      const nextDuration = item.duration_days ? parseInt(item.duration_days, 10) : null;
      const nextTiming = item.timing || null;
      const nextFood = item.food_instruction || null;
      const nextSpecial = item.special_instructions || null;

      if (match) {
        const dispensedQty = parseInt(match.dispensed_quantity, 10) || 0;
        if (nextQty < dispensedQty) {
          await client.query('ROLLBACK');
          return res.status(409).json(
            formatResponse(false, null, `Quantity for "${match.medicine_name || 'medicine'}" cannot be less than already dispensed quantity (${dispensedQty})`)
          );
        }

        let nextDispenseStatus = match.dispense_status;
        if (match.dispense_status === 'dispensed' && nextQty > dispensedQty) {
          nextDispenseStatus = 'partially_dispensed';
        }

        const itemRes = await client.query(`
          UPDATE prescription_items
          SET dosage = $1,
              quantity = $2,
              frequency = $3,
              route = $4,
              duration_days = $5,
              timing = $6,
              food_instruction = $7,
              special_instructions = $8,
              dispense_status = $9
          WHERE id = $10
          RETURNING *
        `, [
          nextDosage,
          nextQty,
          nextFreq,
          nextRoute,
          nextDuration,
          nextTiming,
          nextFood,
          nextSpecial,
          nextDispenseStatus,
          match.id
        ]);
        savedItems.push(itemRes.rows[0]);
      } else {
        const itemRes = await client.query(`
          INSERT INTO prescription_items (
            prescription_id, medicine_id, dosage, quantity, frequency, route, duration_days, timing, food_instruction, special_instructions
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          RETURNING *
        `, [
          prescription.id,
          medId,
          nextDosage,
          nextQty,
          nextFreq,
          nextRoute,
          nextDuration,
          nextTiming,
          nextFood,
          nextSpecial
        ]);
        savedItems.push(itemRes.rows[0]);
      }
    }

    // Recalculate prescription-level pharmacy_status when items are added/modified
    if (savedItems.length > 0 && prescription.pharmacy_status !== 'cancelled') {
      const fullyDispensedCount = savedItems.filter(i => i.dispense_status === 'dispensed').length;
      const anyDispensed = savedItems.some(
        i => ['dispensed', 'partially_dispensed'].includes(i.dispense_status) || (parseInt(i.dispensed_quantity, 10) || 0) > 0
      );
      const nextPharmacyStatus = fullyDispensedCount === savedItems.length
        ? 'dispensed'
        : anyDispensed
          ? 'partially_dispensed'
          : 'pending';

      if (nextPharmacyStatus !== prescription.pharmacy_status) {
        const rxStatRes = await client.query(
          `UPDATE prescriptions SET pharmacy_status = $1 WHERE id = $2 RETURNING *`,
          [nextPharmacyStatus, prescription.id]
        );
        if (rxStatRes.rows.length > 0) {
          prescription = rxStatRes.rows[0];
          prescription.prescription_id = prescription.id;
        }
      }
    }

    await markActivePackagesDoctorRxUpdated(client, consult.patient_id);

    await client.query('COMMIT');

    res.locals.auditEntry = {
      module: 'Doctor Prescription',
      action: existingRxRes.rows.length > 0 ? 'Update Prescription' : 'Create Prescription',
      recordId: prescription.id,
      newValue: prescription
    };
    return res.status(201).json(formatResponse(true, {
      prescription,
      items: savedItems
    }, existingRxRes.rows.length > 0 ? 'Prescription updated successfully' : 'Prescription created successfully'));

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('createPrescription error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getMyPrescriptions(req, res) {
  try {
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);
    const doctorFilterId = docId || (req.query.doctor_id ? parseInt(req.query.doctor_id) : null);

    const { patient_id, date, search, prescription_id, status } = req.query;

    let query = `
      SELECT pr.id as prescription_id, pr.consultation_id, pr.created_at, pr.patient_id, pr.doctor_id, pr.appointment_id,
             COALESCE(pr.pharmacy_status::text, 'pending') as pharmacy_status,
             p.full_name as patient_name, p.registration_id, p.mobile_number as patient_phone,
             p.age as patient_age, p.gender as patient_gender,
             doc_u.full_name as doctor_name,
             COALESCE(
               json_agg(
                 json_build_object(
                   'item_id', pi.id,
                   'medicine_id', pi.medicine_id,
                   'medicine_name', COALESCE(mm.medicine_name, 'Medicine #' || pi.medicine_id),
                   'generic_name', mm.generic_name,
                   'category', mm.category,
                   'dosage', pi.dosage,
                   'frequency', pi.frequency,
                   'duration_days', pi.duration_days,
                   'quantity', pi.quantity,
                   'route', pi.route,
                   'timing', pi.timing,
                   'food_instruction', pi.food_instruction,
                   'special_instructions', pi.special_instructions,
                   'dispense_status', pi.dispense_status
                 )
               ) FILTER (WHERE pi.id IS NOT NULL),
               '[]'::json
             ) as medicines
      FROM prescriptions pr
      JOIN patients p ON pr.patient_id = p.patient_id
      LEFT JOIN doctors d ON pr.doctor_id = d.doctor_id
      LEFT JOIN users doc_u ON d.user_id = doc_u.user_id
      LEFT JOIN prescription_items pi ON pr.id = pi.prescription_id
      LEFT JOIN medicine_master mm ON pi.medicine_id = mm.id
      WHERE ($1::integer IS NULL OR pr.doctor_id = $1)
    `;
    const params = [doctorFilterId];

    if (patient_id) {
      params.push(parseInt(patient_id));
      query += ` AND pr.patient_id = $${params.length}`;
    }
    if (prescription_id) {
      params.push(parseInt(prescription_id));
      query += ` AND pr.id = $${params.length}`;
    }
    if (date) {
      params.push(date);
      query += ` AND DATE(pr.created_at) = $${params.length}`;
    }
    if (status) {
      params.push(status);
      query += ` AND pr.pharmacy_status::text = $${params.length}`;
    }
    if (search && search.trim()) {
      params.push(`%${search.trim()}%`);
      const sIdx = params.length;
      query += ` AND (
        p.full_name ILIKE $${sIdx} OR
        p.registration_id ILIKE $${sIdx} OR
        p.mobile_number ILIKE $${sIdx} OR
        CAST(pr.id AS TEXT) ILIKE $${sIdx} OR
        CAST(pr.patient_id AS TEXT) ILIKE $${sIdx}
      )`;
    }

    query += ` GROUP BY pr.id, pr.consultation_id, pr.created_at, pr.patient_id, pr.doctor_id, pr.appointment_id, pr.pharmacy_status, p.full_name, p.registration_id, p.mobile_number, p.age, p.gender, doc_u.full_name ORDER BY pr.id DESC LIMIT 50`;
    const result = await db.query(query, params);

    return res.json(formatResponse(true, result.rows, 'Doctor prescriptions retrieved successfully'));
  } catch (err) {
    console.error('getMyPrescriptions error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getPrescriptionDetails(req, res) {
  try {
    const prescId = parseInt(req.params.id);
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);

    const prescRes = await db.query(`
      SELECT pr.id as prescription_id, pr.consultation_id, pr.created_at, pr.patient_id, pr.doctor_id, pr.appointment_id,
             COALESCE(pr.pharmacy_status::text, 'pending') as pharmacy_status,
             p.full_name as patient_name, p.registration_id, p.mobile_number as patient_phone,
             p.age as patient_age, p.gender as patient_gender,
             doc_u.full_name as doctor_name
      FROM prescriptions pr
      JOIN patients p ON pr.patient_id = p.patient_id
      LEFT JOIN doctors d ON pr.doctor_id = d.doctor_id
      LEFT JOIN users doc_u ON d.user_id = doc_u.user_id
      WHERE pr.id = $1
    `, [prescId]);

    if (prescRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Prescription not found'));
    }

    const prescription = prescRes.rows[0];

    // Tenancy / Isolation: Doctor can only view their own prescription (unless super_admin)
    if (docId && prescription.doctor_id !== docId && req.user.role !== 'super_admin') {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot access another doctor prescription'));
    }

    const itemsRes = await db.query(`
      SELECT pi.*, mm.medicine_name, mm.generic_name, mm.category, mm.strength, mm.unit
      FROM prescription_items pi
      LEFT JOIN medicine_master mm ON pi.medicine_id = mm.id
      WHERE pi.prescription_id = $1
      ORDER BY pi.id ASC
    `, [prescId]);

    prescription.medicines = itemsRes.rows;

    return res.json(formatResponse(true, prescription, 'Prescription details retrieved successfully'));
  } catch (err) {
    console.error('getPrescriptionDetails error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 9. Treatment Plan Management
async function createTreatmentPlan(req, res) {
  try {
    const {
      consultation_id, treatment_name, treatment_type, start_date, duration, duration_unit, frequency, instructions, treatment_notes
    } = req.body;

    if (!consultation_id || !treatment_name || !treatment_type || !start_date || !duration || !duration_unit) {
      return res.status(400).json(formatResponse(false, null, 'consultation_id, treatment_name, treatment_type, start_date, duration, duration_unit are required'));
    }

    const durNum = parseInt(duration);
    if (isNaN(durNum) || durNum <= 0) {
      return res.status(400).json(formatResponse(false, null, 'Duration must be a positive integer'));
    }

    const startDateStr = start_date.toString().split('T')[0];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDateStr)) {
      return res.status(400).json(formatResponse(false, null, 'Invalid start_date format. Expected YYYY-MM-DD'));
    }

    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);

    const consultRes = await db.query(`SELECT * FROM consultations WHERE consultation_id = $1`, [parseInt(consultation_id)]);
    if (consultRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Consultation not found'));
    }

    const consult = consultRes.rows[0];
    if (docId && consult.doctor_id !== docId && req.user.role !== 'super_admin') {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot create treatment plan for another doctor consultation'));
    }

    // Rule 7 & Rule 16: Completed consultation immutability
    if (consult.status === 'completed') {
      return res.status(422).json(formatResponse(false, null, 'Cannot add treatment plan to a completed consultation'));
    }

    // Server-side End Date Calculation
    const parts = startDateStr.split('-');
    const yr = parseInt(parts[0]);
    const mo = parseInt(parts[1]) - 1;
    const dy = parseInt(parts[2]);
    const endDateObj = new Date(yr, mo, dy);
    const unitStr = duration_unit.toLowerCase();

    if (unitStr.startsWith('day')) {
      endDateObj.setDate(endDateObj.getDate() + durNum);
    } else if (unitStr.startsWith('week')) {
      endDateObj.setDate(endDateObj.getDate() + (durNum * 7));
    } else if (unitStr.startsWith('month')) {
      endDateObj.setMonth(endDateObj.getMonth() + durNum);
    } else {
      endDateObj.setDate(endDateObj.getDate() + durNum);
    }

    const yearStr = endDateObj.getFullYear();
    const monthStr = String(endDateObj.getMonth() + 1).padStart(2, '0');
    const dayStr = String(endDateObj.getDate()).padStart(2, '0');
    const calculatedEndDate = `${yearStr}-${monthStr}-${dayStr}`;

    const planRes = await db.query(`
      INSERT INTO treatment_plans (
        consultation_id, patient_id, doctor_id, treatment_name, treatment_type,
        start_date, duration, duration_unit, end_date, frequency, instructions, treatment_notes,
        status, branch_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'active', $13)
      RETURNING *,
        to_char(start_date, 'YYYY-MM-DD') as start_date,
        to_char(end_date, 'YYYY-MM-DD') as end_date
    `, [
      consult.consultation_id, consult.patient_id, consult.doctor_id, treatment_name, treatment_type,
      startDateStr, durNum, duration_unit, calculatedEndDate, frequency || null, instructions || null, treatment_notes || null,
      consult.branch_id || 1
    ]);

    const plan = planRes.rows[0];

    res.locals.auditEntry = { module: 'Doctor Treatment', action: 'Create Treatment Plan', recordId: plan.treatment_id, newValue: plan };
    return res.status(201).json(formatResponse(true, plan, 'Treatment plan created successfully'));

  } catch (err) {
    console.error('createTreatmentPlan error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getMyTreatmentPlans(req, res) {
  try {
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);
    const doctorFilterId = docId || (req.query.doctor_id ? parseInt(req.query.doctor_id) : null);

    const { status, search, patient_id } = req.query;

    let query = `
      SELECT tp.treatment_id, tp.consultation_id, tp.patient_id, tp.doctor_id,
             tp.treatment_name, tp.treatment_type,
             to_char(tp.start_date, 'YYYY-MM-DD') as start_date,
             tp.duration, tp.duration_unit,
             to_char(tp.end_date, 'YYYY-MM-DD') as end_date,
             tp.frequency, tp.instructions, tp.treatment_notes,
             tp.status, tp.branch_id, tp.created_at, tp.updated_at,
             p.full_name as patient_name, p.registration_id, p.mobile_number, p.gender, p.age,
             doc_u.full_name as doctor_name, d.doctor_code
      FROM treatment_plans tp
      JOIN patients p ON tp.patient_id = p.patient_id
      LEFT JOIN doctors d ON tp.doctor_id = d.doctor_id
      LEFT JOIN users doc_u ON d.user_id = doc_u.user_id
      WHERE ($1::integer IS NULL OR tp.doctor_id = $1)
    `;
    const params = [doctorFilterId];

    if (patient_id) {
      params.push(parseInt(patient_id));
      query += ` AND tp.patient_id = $${params.length}`;
    }

    if (status) {
      params.push(status.toLowerCase());
      query += ` AND tp.status = $${params.length}`;
    }

    if (search && search.trim()) {
      params.push(`%${search.trim()}%`);
      const sIdx = params.length;
      query += ` AND (
        tp.treatment_name ILIKE $${sIdx} OR
        tp.treatment_type ILIKE $${sIdx} OR
        p.full_name ILIKE $${sIdx} OR
        p.registration_id ILIKE $${sIdx} OR
        p.mobile_number ILIKE $${sIdx} OR
        CAST(tp.treatment_id AS TEXT) ILIKE $${sIdx} OR
        CAST(tp.patient_id AS TEXT) ILIKE $${sIdx}
      )`;
    }

    query += ` ORDER BY tp.treatment_id DESC LIMIT 50`;
    const result = await db.query(query, params);

    return res.json(formatResponse(true, result.rows, 'Doctor treatment plans retrieved successfully'));
  } catch (err) {
    console.error('getMyTreatmentPlans error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getTreatmentPlanDetails(req, res) {
  try {
    const planId = parseInt(req.params.id);
    if (isNaN(planId)) {
      return res.status(400).json(formatResponse(false, null, 'Invalid treatment plan ID'));
    }

    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);

    const planRes = await db.query(`
      SELECT tp.treatment_id, tp.consultation_id, tp.patient_id, tp.doctor_id,
             tp.treatment_name, tp.treatment_type,
             to_char(tp.start_date, 'YYYY-MM-DD') as start_date,
             tp.duration, tp.duration_unit,
             to_char(tp.end_date, 'YYYY-MM-DD') as end_date,
             tp.frequency, tp.instructions, tp.treatment_notes,
             tp.status, tp.branch_id, tp.created_at, tp.updated_at,
             p.full_name as patient_name, p.registration_id, p.mobile_number as patient_phone,
             p.age as patient_age, p.gender as patient_gender,
             doc_u.full_name as doctor_name, d.doctor_code,
             c.status as consultation_status, c.created_at as consultation_date
      FROM treatment_plans tp
      JOIN patients p ON tp.patient_id = p.patient_id
      LEFT JOIN consultations c ON tp.consultation_id = c.consultation_id
      LEFT JOIN doctors d ON tp.doctor_id = d.doctor_id
      LEFT JOIN users doc_u ON d.user_id = doc_u.user_id
      WHERE tp.treatment_id = $1
    `, [planId]);

    if (planRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Treatment plan not found'));
    }

    const plan = planRes.rows[0];

    // Tenancy / Doctor Isolation Check
    if (docId && plan.doctor_id !== docId && req.user.role !== 'super_admin') {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot access another doctor treatment plan'));
    }

    return res.json(formatResponse(true, plan, 'Treatment plan details retrieved successfully'));
  } catch (err) {
    console.error('getTreatmentPlanDetails error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function updateTreatmentPlan(req, res) {
  try {
    const planId = parseInt(req.params.id);
    if (isNaN(planId)) {
      return res.status(400).json(formatResponse(false, null, 'Invalid treatment plan ID'));
    }

    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);

    const planRes = await db.query(`SELECT * FROM treatment_plans WHERE treatment_id = $1`, [planId]);
    if (planRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Treatment plan not found'));
    }

    const plan = planRes.rows[0];

    // Tenancy / Doctor Isolation Check
    if (docId && plan.doctor_id !== docId && req.user.role !== 'super_admin') {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot edit another doctor treatment plan'));
    }

    const { status, instructions, treatment_notes, frequency, treatment_name, treatment_type, start_date, duration, duration_unit } = req.body;

    // Status lifecycle validation
    const validStatuses = ['active', 'completed', 'cancelled'];
    if (status && !validStatuses.includes(status.toLowerCase())) {
      return res.status(422).json(formatResponse(false, null, `Invalid status: ${status}. Valid statuses are: active, completed, cancelled`));
    }

    // Lifecycle transition rules:
    // Once completed or cancelled, treatment plan status cannot be altered
    if (status && plan.status !== 'active' && plan.status !== status.toLowerCase()) {
      return res.status(422).json(formatResponse(false, null, `Cannot change status of a ${plan.status} treatment plan`));
    }

    let calculatedEndDate = plan.end_date ? new Date(plan.end_date).toISOString().split('T')[0] : null;
    const newStartDate = start_date ? start_date.toString().split('T')[0] : (plan.start_date ? new Date(plan.start_date).toISOString().split('T')[0] : null);
    const newDuration = duration !== undefined ? parseInt(duration) : plan.duration;
    const newDurationUnit = duration_unit || plan.duration_unit;

    if (duration !== undefined && (isNaN(newDuration) || newDuration <= 0)) {
      return res.status(400).json(formatResponse(false, null, 'Duration must be a positive integer'));
    }

    if (start_date || duration !== undefined || duration_unit) {
      if (newStartDate && newDuration && newDurationUnit) {
        const parts = newStartDate.split('-');
        const yr = parseInt(parts[0]);
        const mo = parseInt(parts[1]) - 1;
        const dy = parseInt(parts[2]);
        const endDateObj = new Date(yr, mo, dy);
        const unitStr = newDurationUnit.toLowerCase();

        if (unitStr.startsWith('day')) {
          endDateObj.setDate(endDateObj.getDate() + newDuration);
        } else if (unitStr.startsWith('week')) {
          endDateObj.setDate(endDateObj.getDate() + (newDuration * 7));
        } else if (unitStr.startsWith('month')) {
          endDateObj.setMonth(endDateObj.getMonth() + newDuration);
        } else {
          endDateObj.setDate(endDateObj.getDate() + newDuration);
        }

        const yearStr = endDateObj.getFullYear();
        const monthStr = String(endDateObj.getMonth() + 1).padStart(2, '0');
        const dayStr = String(endDateObj.getDate()).padStart(2, '0');
        calculatedEndDate = `${yearStr}-${monthStr}-${dayStr}`;
      }
    }

    const newStatus = status ? status.toLowerCase() : plan.status;

    const updatedRes = await db.query(`
      UPDATE treatment_plans SET
        status = $1,
        instructions = COALESCE($2, instructions),
        treatment_notes = COALESCE($3, treatment_notes),
        frequency = COALESCE($4, frequency),
        treatment_name = COALESCE($5, treatment_name),
        treatment_type = COALESCE($6, treatment_type),
        start_date = COALESCE($7, start_date),
        duration = COALESCE($8, duration),
        duration_unit = COALESCE($9, duration_unit),
        end_date = COALESCE($10, end_date),
        updated_at = now()
      WHERE treatment_id = $11
      RETURNING *,
        to_char(start_date, 'YYYY-MM-DD') as start_date,
        to_char(end_date, 'YYYY-MM-DD') as end_date
    `, [
      newStatus,
      instructions !== undefined ? instructions : null,
      treatment_notes !== undefined ? treatment_notes : null,
      frequency !== undefined ? frequency : null,
      treatment_name || null,
      treatment_type || null,
      newStartDate || null,
      newDuration || null,
      newDurationUnit || null,
      calculatedEndDate || null,
      planId
    ]);

    const updatedPlan = updatedRes.rows[0];
    res.locals.auditEntry = { module: 'Doctor Treatment', action: 'Update Treatment Plan', recordId: planId, newValue: updatedPlan };
    return res.json(formatResponse(true, updatedPlan, 'Treatment plan updated successfully'));
  } catch (err) {
    console.error('updateTreatmentPlan error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 10. Consultation Summary, Save Draft & Complete
async function getConsultationSummary(req, res) {
  try {
    const consultId = parseInt(req.params.id);
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);

    const consultRes = await db.query(`
      SELECT c.*, p.full_name as patient_name, p.registration_id, md.name as primary_diagnosis_name
      FROM consultations c
      JOIN patients p ON c.patient_id = p.patient_id
      LEFT JOIN master_diagnoses md ON c.primary_diagnosis_id = md.id
      WHERE c.consultation_id = $1
    `, [consultId]);

    if (consultRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Consultation not found'));
    }

    const consult = consultRes.rows[0];

    const prescRes = await db.query(`
      SELECT pr.id as prescription_id, count(pi.id) as medicine_count
      FROM prescriptions pr
      JOIN prescription_items pi ON pr.id = pi.prescription_id
      WHERE pr.consultation_id = $1
      GROUP BY pr.id
    `, [consultId]);

    const treatRes = await db.query(`
      SELECT treatment_id, treatment_name, duration, duration_unit FROM treatment_plans WHERE consultation_id = $1
    `, [consultId]);

    return res.json(formatResponse(true, {
      summary: {
        consultation_id: consult.consultation_id,
        patient_name: consult.patient_name,
        registration_id: consult.registration_id,
        chief_complaint: consult.chief_complaint,
        diagnosis: consult.primary_diagnosis_name || consult.primary_diagnosis_text || 'Not Recorded',
        investigations_count: (consult.investigations || []).length,
        prescriptions_summary: prescRes.rows.length > 0 ? `${prescRes.rows[0].medicine_count} Medicines` : 'No Prescriptions',
        treatments: treatRes.rows,
        followup_recommended: consult.followup_recommended,
        followup_recommended_date: consult.followup_recommended_date,
        pro_required: consult.pro_required,
        status: consult.status
      }
    }, 'Consultation summary retrieved successfully'));
  } catch (err) {
    console.error('getConsultationSummary error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function saveDraft(req, res) {
  try {
    const consultId = parseInt(req.params.id || req.body.consultation_id);
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);

    const consultRes = await db.query(`SELECT * FROM consultations WHERE consultation_id = $1`, [consultId]);
    if (consultRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Consultation not found'));
    }

    const consult = consultRes.rows[0];
    if (docId && consult.doctor_id !== docId && req.user.role !== 'super_admin') {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot save draft for another doctor consultation'));
    }

    if (consult.status === 'completed') {
      await db.query(`
        UPDATE consultations SET updated_at = now() WHERE consultation_id = $1
      `, [consultId]);
      return res.json(formatResponse(true, { consultation_id: consultId, status: 'completed' }, 'Consultation changes saved successfully.'));
    }

    // Persist draft status and ensure appointment stays in_consultation
    await db.query(`
      UPDATE consultations SET status = 'draft', updated_at = now() WHERE consultation_id = $1
    `, [consultId]);

    await db.query(`
      UPDATE appointments SET status = 'in_consultation', updated_at = now() WHERE appointment_id = $1
    `, [consult.appointment_id]);

    return res.json(formatResponse(true, { consultation_id: consultId, status: 'draft' }, 'Consultation draft saved successfully. Patient status remains in_consultation.'));
  } catch (err) {
    console.error('saveDraft error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function completeConsultation(req, res) {
  try {
    const consultId = parseInt(req.params.id || req.body.consultation_id);
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);

    const consultRes = await db.query(`SELECT * FROM consultations WHERE consultation_id = $1`, [consultId]);
    if (consultRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Consultation not found'));
    }

    const consult = consultRes.rows[0];
    if (docId && consult.doctor_id !== docId && req.user.role !== 'super_admin') {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot complete another doctor consultation'));
    }

    const { chief_complaint, primary_diagnosis_text, prescription_items } = req.body;
    if (chief_complaint || primary_diagnosis_text) {
      await db.query(`
        UPDATE consultations
        SET chief_complaint = COALESCE($1, chief_complaint),
            primary_diagnosis_text = COALESCE($2, primary_diagnosis_text),
            updated_at = now()
        WHERE consultation_id = $3
      `, [chief_complaint || null, primary_diagnosis_text || null, consultId]);

      if (chief_complaint) consult.chief_complaint = chief_complaint;
      if (primary_diagnosis_text) consult.primary_diagnosis_text = primary_diagnosis_text;
    }

    if (prescription_items && Array.isArray(prescription_items) && prescription_items.length > 0) {
      let rxRes = await db.query(`SELECT id FROM prescriptions WHERE consultation_id = $1`, [consultId]);
      let rxId;
      if (rxRes.rows.length === 0) {
        const newRx = await db.query(`
          INSERT INTO prescriptions (consultation_id, patient_id, doctor_id, appointment_id, pharmacy_status)
          VALUES ($1, $2, $3, $4, 'pending') RETURNING id
        `, [consultId, consult.patient_id, consult.doctor_id, consult.appointment_id]);
        rxId = newRx.rows[0].id;
      } else {
        rxId = rxRes.rows[0].id;
        await db.query(`
          UPDATE prescription_clarifications
          SET status = 'resolved',
              doctor_response = COALESCE(doctor_response, 'Prescription updated by doctor'),
              responded_by = $2,
              responded_at = now()
          WHERE prescription_id = $1
            AND status = 'open'
        `, [rxId, req.user.user_id]);
        await db.query(`DELETE FROM prescription_items WHERE prescription_id = $1`, [rxId]);
      }

      for (const item of prescription_items) {
        const medId = parseInt(item.medicine_id || item.id || 1);
        const qty = parseInt(item.quantity || 1);
        const days = parseInt(item.duration_days || item.days || 1);
        await db.query(`
          INSERT INTO prescription_items (prescription_id, medicine_id, dosage, frequency, route, duration_days, quantity)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
        `, [rxId, medId, item.dosage || '1 tab', item.frequency || '1/day', item.route || 'oral', days, qty]);
      }
      await markActivePackagesDoctorRxUpdated(db, consult.patient_id);
    }

    // Transition consultation status to completed
    const updatedConsult = await db.query(`
      UPDATE consultations SET status = 'completed', end_time = now(), updated_at = now()
      WHERE consultation_id = $1
      RETURNING *
    `, [consultId]);

    // Transition appointment status to doctor_completed (which PRO queue picks up as pro_pending)
    await db.query(`
      UPDATE appointments SET status = 'doctor_completed', updated_at = now()
      WHERE appointment_id = $1
    `, [consult.appointment_id]);

    res.locals.auditEntry = { module: 'Doctor Consultation', action: 'Complete Consultation', recordId: consultId, newValue: updatedConsult.rows[0] };
    return res.json(formatResponse(true, {
      consultation: updatedConsult.rows[0],
      appointment_status: 'doctor_completed',
      handoff_target: 'PRO / Manager Queue'
    }, 'Consultation completed successfully. Patient transitioned to PRO Queue.'));

  } catch (err) {
    console.error('completeConsultation error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 11. Consultation History
async function getConsultationHistory(req, res) {
  try {
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);
    const doctorFilterId = docId || (req.query.doctor_id ? parseInt(req.query.doctor_id) : null);

    const { patient_id, date, diagnosis, status } = req.query;

    let query = `
      SELECT c.*, p.full_name as patient_name, p.registration_id, md.name as primary_diagnosis_name
      FROM consultations c
      JOIN patients p ON c.patient_id = p.patient_id
      LEFT JOIN master_diagnoses md ON c.primary_diagnosis_id = md.id
      WHERE ($1::integer IS NULL OR c.doctor_id = $1)
    `;
    const params = [doctorFilterId];

    if (patient_id) {
      params.push(parseInt(patient_id));
      query += ` AND c.patient_id = $${params.length}`;
    }
    if (date) {
      params.push(date);
      query += ` AND DATE(c.created_at) = $${params.length}`;
    }
    if (status) {
      params.push(status);
      query += ` AND c.status = $${params.length}`;
    }
    if (diagnosis) {
      params.push(`%${diagnosis}%`);
      query += ` AND (md.name ILIKE $${params.length} OR c.primary_diagnosis_text ILIKE $${params.length})`;
    }

    query += ` ORDER BY c.consultation_id DESC LIMIT 50`;
    const result = await db.query(query, params);

    // Sanitize doctor_notes for non-doctor roles
    const sanitizedRows = result.rows.map(r => {
      if (req.user.role !== 'doctor' && req.user.role !== 'super_admin') {
        delete r.doctor_notes;
      }
      return r;
    });

    return res.json(formatResponse(true, sanitizedRows, 'Consultation history retrieved successfully'));
  } catch (err) {
    console.error('getConsultationHistory error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getConsultationDetails(req, res) {
  try {
    const consultId = parseInt(req.params.id);
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);

    const result = await db.query(`
      SELECT c.*, p.full_name as patient_name, p.registration_id, md.name as primary_diagnosis_name
      FROM consultations c
      JOIN patients p ON c.patient_id = p.patient_id
      LEFT JOIN master_diagnoses md ON c.primary_diagnosis_id = md.id
      WHERE c.consultation_id = $1
    `, [consultId]);

    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Consultation not found'));
    }

    const consult = result.rows[0];

    // Scoping check for doctors
    if (docId && consult.doctor_id !== docId && req.user.role !== 'super_admin') {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Cannot access another doctor consultation'));
    }

    // Mask doctor_notes if non-doctor/non-admin
    if (req.user.role !== 'doctor' && req.user.role !== 'super_admin') {
      delete consult.doctor_notes;
    }

    // Fetch prescriptions for this consultation
    const prescRes = await db.query(`
      SELECT pr.id as prescription_id, pr.created_at, pr.pharmacy_status,
             json_agg(json_build_object(
               'item_id', pi.id,
               'medicine_id', pi.medicine_id,
               'medicine_name', mm.medicine_name,
               'dosage', pi.dosage,
               'quantity', pi.quantity,
               'frequency', pi.frequency,
               'route', pi.route,
               'duration_days', pi.duration_days,
               'dispense_status', pi.dispense_status,
               'dispensed_quantity', pi.dispensed_quantity
             ) ORDER BY pi.id ASC) as medicines
      FROM prescriptions pr
      JOIN prescription_items pi ON pr.id = pi.prescription_id
      JOIN medicine_master mm ON pi.medicine_id = mm.id
      WHERE pr.consultation_id = $1
      GROUP BY pr.id, pr.created_at, pr.pharmacy_status
      ORDER BY pr.id ASC
    `, [consultId]);

    // Fetch treatment plans for this consultation
    const treatRes = await db.query(`
      SELECT * FROM treatment_plans WHERE consultation_id = $1 ORDER BY treatment_id ASC
    `, [consultId]);

    consult.prescriptions = prescRes.rows;
    consult.treatment_plans = treatRes.rows;

    return res.json(formatResponse(true, consult, 'Consultation details retrieved successfully'));
  } catch (err) {
    console.error('getConsultationDetails error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 12. My Targets (View-only for Doctors)
async function getMyTargets(req, res) {
  try {
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);

    // Strict role scoping
    let doctorFilterId = docId;
    if (req.user.role === 'doctor') {
      if (!docId) {
        return res.status(404).json(formatResponse(false, null, 'Doctor profile not found for current user'));
      }
      doctorFilterId = docId;
    } else if (req.user.role === 'super_admin') {
      doctorFilterId = req.query.doctor_id ? parseInt(req.query.doctor_id) : docId;
    } else {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Unauthorized role'));
    }

    const { month, year } = req.query;
    const now = new Date();
    const targetMonth = month ? parseInt(month) : now.getMonth() + 1;
    const targetYear = year ? parseInt(year) : now.getFullYear();

    const targetRes = await db.query(`
      SELECT * FROM doctor_targets
      WHERE ($1::integer IS NULL OR doctor_id = $1) AND month = $2 AND year = $3
    `, [doctorFilterId, targetMonth, targetYear]);

    let revTarget = 0;
    let unitTarget = 0;
    let refTarget = 0;
    let hasTargets = false;

    if (targetRes.rows.length > 0) {
      hasTargets = true;
      revTarget = parseFloat(targetRes.rows[0].revenue_target || 0);
      unitTarget = parseFloat(targetRes.rows[0].unit_target || 0);
      refTarget = parseFloat(targetRes.rows[0].referral_target || 0);
    }

    const revAchievedRes = await db.query(`
      SELECT (
        COALESCE(SUM(p.amount), 0) -
        COALESCE((SELECT SUM(r.amount) FROM refunds r JOIN bills rb ON r.bill_id = rb.bill_id WHERE ($1::integer IS NULL OR rb.doctor_id = $1) AND EXTRACT(MONTH FROM r.created_at) = $2 AND EXTRACT(YEAR FROM r.created_at) = $3), 0)
      ) as total_revenue, COUNT(DISTINCT b.bill_id) as completed_units
      FROM payments p
      JOIN bills b ON p.bill_id = b.bill_id
      WHERE ($1::integer IS NULL OR b.doctor_id = $1)
        AND b.status != 'refunded'
        AND p.status IN ('success', 'partially_refunded')
        AND EXTRACT(MONTH FROM p.payment_date) = $2 AND EXTRACT(YEAR FROM p.payment_date) = $3
    `, [doctorFilterId, targetMonth, targetYear]);

    const revAchieved = parseFloat(revAchievedRes.rows[0].total_revenue || 0);
    const unitAchieved = revAchieved;

    // Monetary referral revenue achieved
    const refRevRes = await db.query(`
      SELECT COALESCE(SUM(p.amount), 0) as total
      FROM payments p
      JOIN bills b ON p.bill_id = b.bill_id
      JOIN patients pt ON b.patient_id = pt.patient_id
      WHERE ($1::integer IS NULL OR b.doctor_id = $1)
        AND p.status = 'success'
        AND (EXISTS (SELECT 1 FROM referrals r WHERE r.patient_id = pt.patient_id) OR COALESCE(pt.source, '') ILIKE '%referral%')
        AND EXTRACT(MONTH FROM p.payment_date) = $2 AND EXTRACT(YEAR FROM p.payment_date) = $3
    `, [doctorFilterId, targetMonth, targetYear]);
    const refAchieved = parseFloat(refRevRes.rows[0].total || 0);

    return res.json(formatResponse(true, {
      has_targets: hasTargets,
      month: targetMonth,
      year: targetYear,
      revenue_target: {
        target: revTarget,
        achieved: revAchieved,
        remaining: Math.max(0, revTarget - revAchieved),
        achievement_pct: revTarget > 0 ? parseFloat(((revAchieved / revTarget) * 100).toFixed(1)) : 0
      },
      unit_target: {
        target: unitTarget,
        achieved: unitAchieved,
        remaining: Math.max(0, unitTarget - unitAchieved),
        achievement_pct: unitTarget > 0 ? parseFloat(((unitAchieved / unitTarget) * 100).toFixed(1)) : 0
      },
      referral_target: {
        target: refTarget,
        achieved: refAchieved,
        remaining: Math.max(0, refTarget - refAchieved),
        achievement_pct: refTarget > 0 ? parseFloat(((refAchieved / refTarget) * 100).toFixed(1)) : 0
      }
    }, 'Doctor target performance retrieved successfully'));
  } catch (err) {
    console.error('getMyTargets error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// Reject write on doctor targets for Doctor role
async function blockTargetMutation(req, res) {
  return res.status(403).json(formatResponse(false, null, 'Forbidden: Targets are read-only for Doctor role. Only Super Admin can manage targets.'));
}

// 13. Doctor Profile & Schedule
async function getProfile(req, res) {
  try {
    const userId = req.user.user_id;
    const docRes = await db.query(`
      SELECT u.user_id, u.employee_id, u.full_name, u.mobile_number, u.email, u.gender, u.date_of_joining, u.department, u.profile_photo as photo_url, u.profile_photo,
             d.doctor_id, d.qualification, d.specialization, d.medical_registration_number,
             d.status as doctor_status, d.branch_id
      FROM users u
      LEFT JOIN doctors d ON u.user_id = d.user_id
      WHERE u.user_id = $1
    `, [userId]);

    if (docRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Doctor profile not found'));
    }

    return res.json(formatResponse(true, docRes.rows[0], 'Doctor profile retrieved successfully'));
  } catch (err) {
    console.error('getProfile error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function updateProfile(req, res) {
  try {
    const userId = req.user.user_id;
    const { mobile_number, email } = req.body;

    if (mobile_number !== undefined && mobile_number !== null && String(mobile_number).trim() !== '') {
      let numericMobile = String(mobile_number).trim().replace(/\D/g, '');
      if (numericMobile.length === 12 && numericMobile.startsWith('91')) numericMobile = numericMobile.slice(2);
      if (!/^[0-9]{10}$/.test(numericMobile)) {
        return res.status(400).json(formatResponse(false, null, 'Mobile number must be exactly 10 digits'));
      }
    }

    // Doctor can only update personal contact fields. Professional fields are restricted to Super Admin.
    const result = await db.query(`
      UPDATE users SET
        mobile_number = COALESCE($1, mobile_number),
        email = COALESCE($2, email),
        updated_at = now()
      WHERE user_id = $3
      RETURNING user_id, full_name, mobile_number, email
    `, [mobile_number || null, email || null, userId]);

    res.locals.auditEntry = { module: 'Doctor Profile', action: 'Update Profile', recordId: userId, newValue: result.rows[0] };
    return res.json(formatResponse(true, result.rows[0], 'Doctor profile contact details updated successfully. Professional fields are Super-Admin-managed.'));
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

async function getSchedule(req, res) {
  try {
    return res.json(formatResponse(true, {
      schedule: [
        { day: 'Monday', start_time: '09:00 AM', end_time: '01:00 PM', slot_duration: '15 mins' },
        { day: 'Monday', start_time: '05:00 PM', end_time: '08:00 PM', slot_duration: '15 mins' },
        { day: 'Tuesday', start_time: '09:00 AM', end_time: '01:00 PM', slot_duration: '15 mins' },
        { day: 'Wednesday', start_time: '09:00 AM', end_time: '01:00 PM', slot_duration: '15 mins' },
        { day: 'Thursday', start_time: '09:00 AM', end_time: '01:00 PM', slot_duration: '15 mins' },
        { day: 'Friday', start_time: '09:00 AM', end_time: '01:00 PM', slot_duration: '15 mins' },
        { day: 'Saturday', start_time: '09:00 AM', end_time: '01:00 PM', slot_duration: '15 mins' }
      ]
    }, 'Doctor schedule retrieved successfully'));
  } catch (err) {
    console.error('getSchedule error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// 14. Doctor Leaves
async function applyLeave(req, res) {
  try {
    const { from_date, to_date, reason, remarks } = req.body;
    if (!from_date || !to_date || !reason || !String(reason).trim()) {
      return res.status(400).json(formatResponse(false, null, 'from_date, to_date, and reason are required'));
    }

    // Validate date format YYYY-MM-DD
    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRegex.test(from_date) || !dateRegex.test(to_date)) {
      return res.status(400).json(formatResponse(false, null, 'from_date and to_date must be in YYYY-MM-DD format'));
    }

    const fromTime = new Date(from_date).getTime();
    const toTime = new Date(to_date).getTime();
    if (isNaN(fromTime) || isNaN(toTime)) {
      return res.status(400).json(formatResponse(false, null, 'Invalid calendar date provided'));
    }

    if (to_date < from_date) {
      return res.status(400).json(formatResponse(false, null, 'to_date cannot be earlier than from_date'));
    }

    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);

    // Strict role scoping
    let targetDoctorId = docId;
    if (req.user.role === 'doctor') {
      if (!docId) {
        return res.status(404).json(formatResponse(false, null, 'Doctor profile not found for current user'));
      }
      targetDoctorId = docId;
    } else if (req.user.role === 'super_admin') {
      targetDoctorId = req.body.doctor_id ? parseInt(req.body.doctor_id) : docId;
      if (!targetDoctorId) {
        return res.status(400).json(formatResponse(false, null, 'doctor_id is required for super_admin'));
      }
    } else {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Unauthorized role'));
    }

    // Check for duplicate / overlapping active leaves (pending or approved)
    const overlapCheck = await db.query(`
      SELECT id, from_date, to_date, status
      FROM doctor_leaves
      WHERE doctor_id = $1
        AND status IN ('pending', 'approved')
        AND from_date <= $3::date AND to_date >= $2::date
      LIMIT 1
    `, [targetDoctorId, from_date, to_date]);

    if (overlapCheck.rows.length > 0) {
      return res.status(409).json(formatResponse(false, null, 'You already have an active or pending leave request overlapping this date range'));
    }

    const branchId = req.user.branch_id || 1;
    const trimmedReason = String(reason).trim();
    const trimmedRemarks = remarks ? String(remarks).trim() : null;

    const leaveRes = await db.query(`
      INSERT INTO doctor_leaves (
        doctor_id, from_date, to_date, reason, remarks, status, branch_id
      ) VALUES ($1, $2, $3, $4, $5, 'pending'::reset_status, $6)
      RETURNING id, doctor_id, to_char(from_date, 'YYYY-MM-DD') as from_date, to_char(to_date, 'YYYY-MM-DD') as to_date, reason, remarks, status, approved_by, branch_id, created_at, updated_at
    `, [targetDoctorId, from_date, to_date, trimmedReason, trimmedRemarks, branchId]);

    const formattedLeave = leaveRes.rows[0];

    res.locals.auditEntry = { module: 'Doctor Leaves', action: 'Apply Leave', recordId: formattedLeave.id, newValue: formattedLeave };
    return res.status(201).json(formatResponse(true, formattedLeave, 'Leave request submitted successfully. Awaiting Super Admin approval.'));
  } catch (err) {
    console.error('applyLeave error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getMyLeaves(req, res) {
  try {
    const userId = req.user.user_id;
    const docId = await resolveDoctorId(userId);

    // Strict role scoping
    let targetDoctorId = docId;
    if (req.user.role === 'doctor') {
      if (!docId) {
        return res.status(404).json(formatResponse(false, null, 'Doctor profile not found for current user'));
      }
      targetDoctorId = docId;
    } else if (req.user.role === 'super_admin') {
      targetDoctorId = req.query.doctor_id ? parseInt(req.query.doctor_id) : docId;
    } else {
      return res.status(403).json(formatResponse(false, null, 'Forbidden: Unauthorized role'));
    }

    const result = await db.query(`
      SELECT 
        dl.id,
        dl.doctor_id,
        to_char(dl.from_date, 'YYYY-MM-DD') as from_date,
        to_char(dl.to_date, 'YYYY-MM-DD') as to_date,
        dl.reason,
        dl.remarks,
        dl.status,
        dl.approved_by,
        u_app.full_name as approved_by_name,
        dl.branch_id,
        dl.created_at,
        dl.updated_at
      FROM doctor_leaves dl
      LEFT JOIN users u_app ON dl.approved_by = u_app.user_id
      WHERE ($1::integer IS NULL OR dl.doctor_id = $1)
      ORDER BY dl.id DESC
    `, [targetDoctorId]);

    return res.json(formatResponse(true, result.rows, 'Doctor leave requests retrieved successfully'));
  } catch (err) {
    console.error('getMyLeaves error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function doctorPrescriptionModificationDecision(req, res) {
  const client = await db.pool.connect();
  try {
    const modId = parseInt(req.params.id || req.body.clarification_id || req.body.modification_id);
    const { decision } = req.body;
    if (!['approved', 'rejected'].includes(decision)) {
      return res.status(400).json(formatResponse(false, null, 'Decision must be approved or rejected'));
    }

    await client.query('BEGIN');
    const modRes = await client.query(`SELECT * FROM prescription_modifications WHERE id = $1`, [modId]);
    if (modRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Prescription modification request not found'));
    }

    const mod = modRes.rows[0];
    const userId = req.user.user_id;

    if (decision === 'approved') {
      const field = mod.field_changed;
      const val = mod.modified_value;

      if (field === 'duration') {
        await client.query(`UPDATE prescription_items SET quantity = $1 WHERE id = $2`, [parseInt(val) || 5, mod.prescription_item_id]);
      } else if (field === 'quantity') {
        await client.query(`UPDATE prescription_items SET quantity = $1 WHERE id = $2`, [parseInt(val) || 5, mod.prescription_item_id]);
      } else if (field === 'dosage') {
        await client.query(`UPDATE prescription_items SET dosage = $1 WHERE id = $2`, [val, mod.prescription_item_id]);
      } else if (field === 'medicine') {
        await client.query(`UPDATE prescription_items SET medicine_id = $1 WHERE id = $2`, [parseInt(val) || 1, mod.prescription_item_id]);
      }
    }

    const updatedMod = await client.query(`
      UPDATE prescription_modifications
      SET status = $1, doctor_decision_by = $2, doctor_decision_at = now()
      WHERE id = $3
      RETURNING *
    `, [decision, userId, modId]);

    await markActivePackagesDoctorRxUpdated(client, consult.patient_id);

    await client.query('COMMIT');
    res.locals.auditEntry = { module: 'Doctor Prescription', action: 'Prescription Modification Decision', recordId: modId, newValue: updatedMod.rows[0] };
    return res.json(formatResponse(true, updatedMod.rows[0], `Prescription modification ${decision} successfully`));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('doctorPrescriptionModificationDecision error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function respondToClarification(req, res) {
  const client = await db.pool.connect();
  try {
    const clarificationId = parseInt(req.params.id);
    const response = req.body.response || req.body.doctor_response;
    const { updates_to_prescription_item } = req.body;

    if (!response) {
      return res.status(400).json(formatResponse(false, null, 'response (or doctor_response) string is required'));
    }

    await client.query('BEGIN');

    const cRes = await client.query(`SELECT * FROM prescription_clarifications WHERE id = $1`, [clarificationId]);
    if (cRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Prescription clarification request not found'));
    }

    const clarification = cRes.rows[0];

    // Update clarification record
    const updatedRes = await client.query(`
      UPDATE prescription_clarifications
      SET doctor_response = $1, responded_by = $2, responded_at = now(), status = 'responded'
      WHERE id = $3 RETURNING *
    `, [response, req.user.user_id, clarificationId]);

    // Apply prescription item updates if provided
    if (clarification.prescription_item_id && updates_to_prescription_item) {
      const { dosage, quantity, instructions, frequency } = updates_to_prescription_item;
      await client.query(`
        UPDATE prescription_items
        SET dosage = COALESCE($1, dosage),
            quantity = COALESCE($2, quantity),
            frequency = COALESCE($3, frequency),
            special_instructions = COALESCE($4, special_instructions),
            dispense_status = 'pending'
        WHERE id = $5
      `, [dosage || null, quantity || null, frequency || null, instructions || null, clarification.prescription_item_id]);
    }

    await markActivePackagesDoctorRxUpdated(client, consult.patient_id);

    await client.query('COMMIT');
    res.locals.auditEntry = { module: 'Doctor Clarification', action: 'Respond to Clarification', recordId: clarificationId, newValue: updatedRes.rows[0] };
    return res.json(formatResponse(true, updatedRes.rows[0], 'Doctor response submitted successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('respondToClarification error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  } finally {
    client.release();
  }
}

async function getDoctorClarifications(req, res) {
  try {
    const { status, priority } = req.query;
    const branchId = req.user.branch_id || 1;

    let doctorId = null;
    if (req.user.role === 'doctor') {
      const dRes = await db.query('SELECT doctor_id FROM doctors WHERE user_id = $1', [req.user.user_id]);
      if (dRes.rows.length > 0) {
        doctorId = dRes.rows[0].doctor_id;
      }
    }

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
        COALESCE(
          pr.consultation_id,
          (SELECT c.consultation_id FROM consultations c WHERE c.appointment_id = pr.appointment_id ORDER BY c.consultation_id DESC LIMIT 1)
        ) as consultation_id,
        pi.dosage as item_dosage,
        pi.quantity as item_quantity,
        pi.dispense_status as item_dispense_status,
        mm.medicine_name,
        mm.strength as medicine_strength,
        COALESCE((
          SELECT SUM(ms.quantity)
          FROM medicine_stock ms
          WHERE ms.medicine_id = pi.medicine_id
            AND ms.branch_id = pc.branch_id
            AND ms.expiry_date >= CURRENT_DATE
        ), 0) as current_available_qty
      FROM prescription_clarifications pc
      JOIN patients p ON pc.patient_id = p.patient_id
      JOIN users u ON pc.raised_by = u.user_id
      LEFT JOIN users du ON pc.responded_by = du.user_id
      JOIN prescriptions pr ON pc.prescription_id = pr.id
      JOIN doctors d ON pr.doctor_id = d.doctor_id
      JOIN users doc_u ON d.user_id = doc_u.user_id
      LEFT JOIN prescription_items pi ON pc.prescription_item_id = pi.id
      LEFT JOIN medicine_master mm ON pi.medicine_id = mm.id
      WHERE pc.branch_id = $1
        AND (
          pc.prescription_item_id IS NULL
          OR (
            pi.id IS NOT NULL
            AND COALESCE(pi.dispense_status::text, 'pending') != 'dispensed'
            AND NOT (
              pc.issue_type = 'medicine_unavailable'
              AND COALESCE((
                SELECT SUM(ms.quantity)
                FROM medicine_stock ms
                WHERE ms.medicine_id = pi.medicine_id
                  AND ms.branch_id = pc.branch_id
                  AND ms.expiry_date >= CURRENT_DATE
              ), 0) >= (
                CASE
                  WHEN pi.dispense_status::text = 'partially_dispensed'
                  THEN GREATEST(1, COALESCE(pi.quantity, 1) - COALESCE(pi.dispensed_quantity, 0))
                  ELSE COALESCE(pi.quantity, 1)
                END
              )
            )
          )
        )
    `;
    const params = [branchId];

    if (doctorId) {
      params.push(doctorId);
      query += ` AND pr.doctor_id = $${params.length}`;
    }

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

    query += ` ORDER BY pc.id DESC`;
    const result = await db.query(query, params);
    return res.json(formatResponse(true, result.rows, 'Doctor clarifications retrieved successfully'));
  } catch (err) {
    console.error('getDoctorClarifications error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// Active Doctors list for doctor portal (reassignment / referral)
async function getActiveDoctors(req, res) {
  try {
    let branchId = req.user.branch_id || 1;
    if (req.user.role === 'doctor') {
      const docRes = await db.query(`SELECT branch_id FROM doctors WHERE user_id = $1`, [req.user.user_id]);
      if (docRes.rows.length > 0 && docRes.rows[0].branch_id) {
        branchId = docRes.rows[0].branch_id;
      }
    }

    const result = await db.query(`
      SELECT d.doctor_id, d.doctor_code, u.full_name as doctor_name, d.specialization, d.qualification,
             d.new_consultation_fee, d.renewal_consultation_fee, d.followup_consultation_fee, d.working_days, d.start_time, d.end_time
      FROM doctors d
      JOIN users u ON d.user_id = u.user_id
      WHERE (d.branch_id = $1 OR $2 = 'super_admin') AND d.status = 'active' AND u.status = 'active'
      ORDER BY u.full_name ASC
    `, [branchId, req.user.role]);

    return res.json(formatResponse(true, result.rows, 'Active doctors retrieved successfully'));
  } catch (err) {
    console.error('getActiveDoctors error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

// Slot generator for doctor portal
async function getDoctorAvailableSlots(req, res) {
  try {
    const doctorId = parseInt(req.params.id || req.query.doctor_id);
    const dateStr = req.query.date;
    const excludeApptId = req.query.exclude_appointment_id ? parseInt(req.query.exclude_appointment_id) : null;

    if (!doctorId || isNaN(doctorId)) {
      return res.status(400).json(formatResponse(false, null, 'Valid doctor_id is required'));
    }
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return res.status(400).json(formatResponse(false, null, 'Valid date (YYYY-MM-DD) is required'));
    }

    const result = await generateDoctorSlots(db, doctorId, dateStr, excludeApptId);
    return res.json(formatResponse(true, result, 'Doctor slots retrieved successfully'));
  } catch (err) {
    console.error('getDoctorAvailableSlots error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error while fetching doctor slots'));
  }
}

// Patient detail correction in doctor portal
async function updatePatient(req, res) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const patientId = parseInt(req.params.id);
    if (!patientId || isNaN(patientId)) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Valid patient ID is required'));
    }

    const ptRes = await client.query(`SELECT * FROM patients WHERE patient_id = $1 FOR UPDATE`, [patientId]);
    if (ptRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Patient not found'));
    }

    const currentPatient = ptRes.rows[0];

    // Branch authorization check
    let userBranchId = req.user.branch_id || 1;
    if (req.user.role === 'doctor') {
      const docRes = await client.query(`SELECT branch_id FROM doctors WHERE user_id = $1`, [req.user.user_id]);
      if (docRes.rows.length > 0 && docRes.rows[0].branch_id) {
        userBranchId = docRes.rows[0].branch_id;
      }
    }

    if (currentPatient.branch_id !== userBranchId && req.user.role !== 'super_admin') {
      await client.query('ROLLBACK');
      return res.status(403).json(formatResponse(false, null, 'Cannot edit patient from another branch'));
    }

    const {
      full_name,
      mobile_number,
      age,
      gender,
      village_mandal,
      village,
      mandal,
      village_id,
      mandal_id,
      address,
      ailment_reason,
      source
    } = req.body;

    let cleanFullName = currentPatient.full_name;
    if (full_name !== undefined) {
      if (!full_name || typeof full_name !== 'string' || !full_name.trim()) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, 'Patient full name cannot be empty or whitespace'));
      }
      cleanFullName = full_name.trim();
    }

    let cleanMobile = currentPatient.mobile_number;
    if (mobile_number !== undefined) {
      const mobStr = mobile_number.toString().trim();
      let numericMobile = mobStr.replace(/\D/g, '');
      if (numericMobile.length === 12 && numericMobile.startsWith('91')) {
        numericMobile = numericMobile.slice(2);
      }
      if (numericMobile.length !== 10) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, 'Mobile number must be a valid 10-digit number'));
      }

      cleanMobile = numericMobile;
    }

    let cleanAge = currentPatient.age;
    if (age !== undefined && age !== null && age !== '') {
      const parsedAge = parseInt(age);
      if (isNaN(parsedAge) || parsedAge < 0 || parsedAge > 120) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, 'Age must be a valid number between 0 and 120'));
      }
      cleanAge = parsedAge;
    }

    let cleanGender = currentPatient.gender;
    if (gender !== undefined) {
      const g = gender.toString().toLowerCase().trim();
      if (!['male', 'female', 'other'].includes(g)) {
        await client.query('ROLLBACK');
        return res.status(400).json(formatResponse(false, null, "Gender must be 'male', 'female', or 'other'"));
      }
      cleanGender = g;
    }

    let cleanVillage = currentPatient.village;
    let cleanMandal = currentPatient.mandal;
    let cleanVillageId = currentPatient.village_id;
    let cleanMandalId = currentPatient.mandal_id;

    if (village_mandal !== undefined || village !== undefined || mandal !== undefined || village_id !== undefined || mandal_id !== undefined) {
      const locRes = await resolveOrCreateLocation(client, {
        village_mandal,
        village,
        mandal,
        village_id,
        mandal_id
      });
      if (locRes.error) {
        await client.query('ROLLBACK');
        return res.status(locRes.statusCode || 400).json(formatResponse(false, null, locRes.error));
      }
      cleanVillage = locRes.village;
      cleanMandal = locRes.mandal;
      cleanVillageId = locRes.village_id;
      cleanMandalId = locRes.mandal_id;
    }

    const cleanAddress = address !== undefined ? address : currentPatient.address;
    const cleanAilment = ailment_reason !== undefined ? ailment_reason : currentPatient.ailment_reason;
    const cleanSource = source !== undefined ? source : currentPatient.source;

    // Execute UPDATE — patient_id and registration_id are immutable
    const updateRes = await client.query(`
      UPDATE patients
      SET full_name = $1,
          mobile_number = $2,
          age = $3,
          gender = $4,
          village = $5,
          mandal = $6,
          village_id = $7,
          mandal_id = $8,
          address = $9,
          ailment_reason = $10,
          source = $11,
          updated_at = now()
      WHERE patient_id = $12
      RETURNING *
    `, [
      cleanFullName, cleanMobile, cleanAge, cleanGender,
      cleanVillage, cleanMandal, cleanVillageId, cleanMandalId,
      cleanAddress, cleanAilment, cleanSource,
      patientId
    ]);

    const updatedPatient = updateRes.rows[0];

    // Audit Log
    await client.query(`
      INSERT INTO audit_logs (
        user_id, role, action, module, record_id, old_value, new_value, remarks, branch_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    `, [
      req.user.user_id,
      req.user.role,
      'Edit Patient Details',
      'Patients',
      String(patientId),
      JSON.stringify(currentPatient),
      JSON.stringify(updatedPatient),
      'Patient demographic details updated by doctor',
      userBranchId
    ]);

    await markActivePackagesDoctorRxUpdated(client, consult.patient_id);

    await client.query('COMMIT');
    return res.json(formatResponse(true, updatedPatient, 'Patient details updated successfully'));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('doctor updatePatient error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error while updating patient'));
  } finally {
    client.release();
  }
}

// Appointment reschedule / doctor reassignment in doctor portal
async function reassignOrRescheduleAppointment(req, res, isReassign = false) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const apptId = parseInt(req.params.id);
    if (!apptId || isNaN(apptId)) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Valid appointment ID is required'));
    }

    const { appointment_date, appointment_time, doctor_id, reason } = req.body;

    if (!appointment_date || !appointment_time) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'appointment_date and appointment_time are required'));
    }

    if (isReassign && (!reason || typeof reason !== 'string' || reason.trim().length < 3)) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'A valid reason (minimum 3 characters) is required for doctor reassignment'));
    }

    // Lock appointment
    const apptRes = await client.query(`
      SELECT a.*, p.branch_id as patient_branch_id, p.full_name as patient_name
      FROM appointments a
      JOIN patients p ON a.patient_id = p.patient_id
      WHERE a.appointment_id = $1
      FOR UPDATE OF a
    `, [apptId]);

    if (apptRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json(formatResponse(false, null, 'Appointment not found'));
    }

    const appt = apptRes.rows[0];

    // Branch authorization check
    let userBranchId = req.user.branch_id || 1;
    let currentDocId = null;
    if (req.user.role === 'doctor') {
      const docRes = await client.query(`SELECT doctor_id, branch_id FROM doctors WHERE user_id = $1`, [req.user.user_id]);
      if (docRes.rows.length > 0) {
        currentDocId = docRes.rows[0].doctor_id;
        userBranchId = docRes.rows[0].branch_id || userBranchId;
      }
    }

    if (req.user.role !== 'super_admin' && appt.patient_branch_id !== userBranchId) {
      await client.query('ROLLBACK');
      return res.status(403).json(formatResponse(false, null, 'Cannot modify appointment belonging to another branch'));
    }

    // Immutability checks: Completed or In Consultation appointments cannot be reassigned
    const completedStatuses = ['completed', 'doctor_completed', 'dispensed', 'pro_completed'];
    if (completedStatuses.includes(appt.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, `Cannot reassign or reschedule an appointment that is already ${appt.status}`));
    }
    if (appt.status === 'cancelled') {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Cannot reassign or reschedule a cancelled appointment'));
    }
    if (appt.status === 'in_consultation') {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Cannot reassign an appointment currently in consultation'));
    }

    const targetDoctorId = doctor_id ? parseInt(doctor_id) : appt.doctor_id;
    if (!targetDoctorId || isNaN(targetDoctorId)) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, 'Valid doctor_id is required'));
    }

    // Validate Doctor Availability
    const avail = await validateDoctorAvailability(
      client,
      targetDoctorId,
      appointment_date,
      appointment_time,
      apptId,
      appt.patient_branch_id,
      appt.patient_id
    );

    if (!avail.valid) {
      await client.query('ROLLBACK');
      return res.status(400).json(formatResponse(false, null, avail.error));
    }

    const doctorChanged = targetDoctorId !== appt.doctor_id;
    let transferredBill = null;

    if (doctorChanged) {
      // Find consultation bill attached to this appointment (or by patient + old_doctor)
      const billRes = await client.query(`
        SELECT * FROM bills
        WHERE (appointment_id = $1 OR (patient_id = $2 AND doctor_id = $3 AND bill_type = 'consultation'))
          AND bill_type = 'consultation'
        ORDER BY bill_id DESC
        LIMIT 1
        FOR UPDATE
      `, [apptId, appt.patient_id, appt.doctor_id]);

      if (billRes.rows.length > 0) {
        const existingBill = billRes.rows[0];
        const updatedBillRes = await client.query(`
          UPDATE bills
          SET doctor_id = $1,
              appointment_id = $2,
              updated_at = now()
          WHERE bill_id = $3
          RETURNING *
        `, [targetDoctorId, apptId, existingBill.bill_id]);

        transferredBill = updatedBillRes.rows[0];
      }
    }

    // Update appointment record
    const updatedApptRes = await client.query(`
      UPDATE appointments
      SET doctor_id = $1,
          appointment_date = $2,
          appointment_time = $3,
          updated_at = now()
      WHERE appointment_id = $4
      RETURNING *
    `, [targetDoctorId, appointment_date, appointment_time, apptId]);

    const updatedAppt = updatedApptRes.rows[0];

    // Audit Log
    const actionName = doctorChanged ? 'Reassign Doctor' : 'Reschedule Appointment';
    await client.query(`
      INSERT INTO audit_logs (
        user_id, role, action, module, record_id, old_value, new_value, remarks, branch_id
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    `, [
      req.user.user_id,
      req.user.role,
      actionName,
      'Appointments',
      String(apptId),
      JSON.stringify({ doctor_id: appt.doctor_id, appointment_date: appt.appointment_date, appointment_time: appt.appointment_time }),
      JSON.stringify({ doctor_id: targetDoctorId, appointment_date, appointment_time, bill_transferred: !!transferredBill, bill_id: transferredBill ? transferredBill.bill_id : null }),
      reason || (doctorChanged ? `Doctor reassigned from ${appt.doctor_id} to ${targetDoctorId}` : 'Appointment rescheduled'),
      userBranchId
    ]);

    await markActivePackagesDoctorRxUpdated(client, consult.patient_id);

    await client.query('COMMIT');

    const message = doctorChanged
      ? (transferredBill
          ? 'Doctor reassigned successfully. Consultation fee attribution transferred to new doctor.'
          : 'Doctor reassigned successfully.')
      : 'Appointment rescheduled successfully';

    return res.json(formatResponse(true, {
      appointment: updatedAppt,
      bill_transferred: !!transferredBill,
      bill_id: transferredBill ? transferredBill.bill_id : null,
      old_doctor_id: appt.doctor_id,
      new_doctor_id: targetDoctorId
    }, message));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('doctor reassignOrRescheduleAppointment error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error while updating appointment'));
  } finally {
    client.release();
  }
}

async function rescheduleAppointment(req, res) {
  return reassignOrRescheduleAppointment(req, res, false);
}

async function reassignDoctor(req, res) {
  return reassignOrRescheduleAppointment(req, res, true);
}

let doctorDocsTableEnsured = false;
async function ensureDoctorConsultationDocsTable(client = db) {
  if (doctorDocsTableEnsured) return;
  await client.query(`
    CREATE TABLE IF NOT EXISTS doctor_consultation_documents (
      id SERIAL PRIMARY KEY,
      consultation_id INTEGER NOT NULL REFERENCES consultations(consultation_id) ON DELETE CASCADE,
      patient_id INTEGER NOT NULL REFERENCES patients(patient_id) ON DELETE CASCADE,
      doctor_id INTEGER,
      uploaded_by INTEGER REFERENCES users(user_id),
      file_name TEXT NOT NULL,
      mime_type TEXT,
      file_data TEXT NOT NULL,
      notes TEXT,
      created_at TIMESTAMP DEFAULT now()
    )
  `);
  doctorDocsTableEnsured = true;
}

async function uploadConsultationDocument(req, res) {
  try {
    await ensureDoctorConsultationDocsTable(db);
    const consultId = parseInt(req.params.id, 10);
    const { file_name, mime_type, file_data, notes } = req.body;
    if (!consultId || !file_name || !file_data) {
      return res.status(400).json(formatResponse(false, null, 'Consultation ID, file_name, and file_data are required'));
    }
    if (String(file_data).length > 7 * 1024 * 1024) {
      return res.status(400).json(formatResponse(false, null, 'Document size exceeds 5 MB limit'));
    }

    const consultRes = await db.query(`SELECT consultation_id, patient_id, doctor_id FROM consultations WHERE consultation_id = $1`, [consultId]);
    if (consultRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Consultation not found'));
    }
    const c = consultRes.rows[0];

    const insertRes = await db.query(
      `INSERT INTO doctor_consultation_documents (
         consultation_id, patient_id, doctor_id, uploaded_by, file_name, mime_type, file_data, notes
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, consultation_id, patient_id, doctor_id, uploaded_by, file_name, mime_type, notes, created_at`,
      [
        consultId,
        c.patient_id,
        c.doctor_id,
        req.user.user_id,
        String(file_name).trim().slice(0, 255),
        mime_type ? String(mime_type).trim().slice(0, 120) : 'application/octet-stream',
        String(file_data),
        notes ? String(notes).trim() : null
      ]
    );
    return res.status(201).json(formatResponse(true, insertRes.rows[0], 'Document uploaded successfully'));
  } catch (err) {
    console.error('uploadConsultationDocument error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function getConsultationDocuments(req, res) {
  try {
    await ensureDoctorConsultationDocsTable(db);
    const consultId = parseInt(req.params.id, 10);
    if (!consultId) {
      return res.status(400).json(formatResponse(false, null, 'Valid consultation ID is required'));
    }
    const result = await db.query(
      `SELECT doc.id, doc.consultation_id, doc.patient_id, doc.file_name, doc.mime_type, doc.notes, doc.created_at,
              u.full_name as uploaded_by_name
       FROM doctor_consultation_documents doc
       LEFT JOIN users u ON doc.uploaded_by = u.user_id
       WHERE doc.consultation_id = $1
       ORDER BY doc.id DESC`,
      [consultId]
    );
    return res.json(formatResponse(true, result.rows, 'Consultation documents retrieved successfully'));
  } catch (err) {
    console.error('getConsultationDocuments error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function viewConsultationDocument(req, res) {
  try {
    await ensureDoctorConsultationDocsTable(db);
    const docId = parseInt(req.params.docId, 10);
    if (!docId) {
      return res.status(400).json(formatResponse(false, null, 'Valid document ID is required'));
    }
    const result = await db.query(`SELECT * FROM doctor_consultation_documents WHERE id = $1`, [docId]);
    if (result.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Document not found'));
    }
    const row = result.rows[0];
    let mimeType = row.mime_type || 'application/octet-stream';
    let base64Str = row.file_data;
    const match = /^data:([^;]+);base64,(.+)$/.exec(row.file_data);
    if (match) {
      mimeType = match[1] || mimeType;
      base64Str = match[2];
    }
    const buffer = Buffer.from(base64Str, 'base64');
    const safeName = (row.file_name || `doc_${row.id}`).replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
    return res.send(buffer);
  } catch (err) {
    console.error('viewConsultationDocument error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

async function deleteConsultationDocument(req, res) {
  try {
    await ensureDoctorConsultationDocsTable(db);
    const docId = parseInt(req.params.docId, 10);
    if (!docId) {
      return res.status(400).json(formatResponse(false, null, 'Valid document ID is required'));
    }
    const delRes = await db.query(`DELETE FROM doctor_consultation_documents WHERE id = $1 RETURNING id`, [docId]);
    if (delRes.rows.length === 0) {
      return res.status(404).json(formatResponse(false, null, 'Document not found'));
    }
    return res.json(formatResponse(true, { id: docId }, 'Document deleted successfully'));
  } catch (err) {
    console.error('deleteConsultationDocument error:', err);
    return res.status(500).json(formatResponse(false, null, 'Internal server error'));
  }
}

module.exports = {
  getDashboard,
  getTodayAppointments,
  getUpcomingAppointments,
  getPatientQueue,
  getPatients,
  getPatientOverview,
  startConsultation,
  updateConsultation,
  searchDiagnoses,
  createPrescription,
  getMyPrescriptions,
  getPrescriptionDetails,
  createTreatmentPlan,
  getMyTreatmentPlans,
  getTreatmentPlanDetails,
  updateTreatmentPlan,
  getConsultationSummary,
  saveDraft,
  completeConsultation,
  getConsultationHistory,
  getConsultationDetails,
  getMyTargets,
  blockTargetMutation,
  getProfile,
  updateProfile,
  getSchedule,
  applyLeave,
  getMyLeaves,
  doctorPrescriptionModificationDecision,
  respondToClarification,
  getDoctorClarifications,
  getActiveDoctors,
  getDoctorAvailableSlots,
  updatePatient,
  rescheduleAppointment,
  reassignDoctor,
  uploadConsultationDocument,
  getConsultationDocuments,
  viewConsultationDocument,
  deleteConsultationDocument
};
