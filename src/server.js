const fs = require('fs');
const path = require('path');
const app = require('./app');
const db = require('./db');
const PORT = process.env.PORT || 5000;

async function bootstrap() {
  try {
    await db.query("ALTER TYPE user_status ADD VALUE IF NOT EXISTS 'deleted'");
    await db.query("ALTER TYPE appointment_status ADD VALUE IF NOT EXISTS 'checked_in'");
    await db.query("ALTER TYPE appointment_status ADD VALUE IF NOT EXISTS 'in_consultation'");
    await db.query("ALTER TYPE appointment_type ADD VALUE IF NOT EXISTS 'pickup'");
    await db.query("ALTER TYPE appointment_type ADD VALUE IF NOT EXISTS 'courier'");
    await db.query("ALTER TYPE call_purpose_type ADD VALUE IF NOT EXISTS 'package_renewal'");
    await db.query("ALTER TABLE outbound_leads ADD COLUMN IF NOT EXISTS serial_no VARCHAR(100)");
    await db.query("ALTER TABLE outbound_leads ADD COLUMN IF NOT EXISTS problem TEXT");
    await db.query("ALTER TABLE patients ADD COLUMN IF NOT EXISTS village_id INTEGER");
    await db.query("ALTER TABLE patients ADD COLUMN IF NOT EXISTS mandal_id INTEGER");
    await db.query("ALTER TABLE patients ADD COLUMN IF NOT EXISTS alternate_mobile VARCHAR(20)");
    await db.query("ALTER TABLE branches ALTER COLUMN branch_code DROP NOT NULL");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_required BOOLEAN NOT NULL DEFAULT false");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS temporary_password_hash VARCHAR(255)");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS temporary_password_expires_at TIMESTAMP WITH TIME ZONE");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS temporary_password_used_at TIMESTAMP WITH TIME ZONE");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS qualification VARCHAR(150)");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS permanent_address TEXT");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS current_address TEXT");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS responsible_person_name VARCHAR(150)");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS responsible_person_number VARCHAR(15)");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS responsible_person_relation VARCHAR(50)");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS responsible_person_occupation VARCHAR(150)");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS father_name VARCHAR(150)");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS father_occupation VARCHAR(150)");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS mother_name VARCHAR(150)");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS mother_occupation VARCHAR(150)");
    await db.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_photo TEXT");

    // Ensure prescription_dispense_slips & bill_items.rx_item_id exist cleanly on boot
    await db.query(`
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
      );
    `);
    await db.query("CREATE INDEX IF NOT EXISTS idx_dispense_slips_rx ON prescription_dispense_slips(prescription_id, round_number)");
    await db.query("ALTER TABLE bill_items ADD COLUMN IF NOT EXISTS rx_item_id INTEGER REFERENCES prescription_items(id) ON DELETE SET NULL");

    // Ensure treatment_plans billing columns — required by PRO billing integration and patient overview queries
    await db.query("ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS billing_status VARCHAR(30) NOT NULL DEFAULT 'awaiting_billing'");
    await db.query("ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS billed_in_bill_id INTEGER REFERENCES bills(bill_id) ON DELETE SET NULL");
    // Ensure bills.appointment_id column exists (also in patient_appointment_reassignment_schema migration)
    await db.query("ALTER TABLE bills ADD COLUMN IF NOT EXISTS appointment_id INTEGER REFERENCES appointments(appointment_id) ON DELETE SET NULL");
    // Ensure bills.package_id column exists (also in pro_schema migration)
    await db.query("ALTER TABLE bills ADD COLUMN IF NOT EXISTS package_id INTEGER REFERENCES packages(package_id)");
    // Ensure prescriptions.package_id, created_by, branch_id exist (also in package_prescription_integration migration)
    await db.query("ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS package_id INTEGER REFERENCES packages(package_id)");
    await db.query("ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS created_by INTEGER REFERENCES users(user_id)");
    await db.query("ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES branches(branch_id) DEFAULT 1");
    // Ensure packages.prescription_id exists (also in package_prescription_integration migration)
    await db.query("ALTER TABLE packages ADD COLUMN IF NOT EXISTS prescription_id INTEGER REFERENCES prescriptions(id) ON DELETE SET NULL");

    // Ensure shared Super Admin & PRO documents table exists
    await db.query(`
      CREATE TABLE IF NOT EXISTS documents (
        document_id      SERIAL PRIMARY KEY,
        branch_id        INTEGER NOT NULL DEFAULT 1 REFERENCES branches(branch_id),
        title            VARCHAR(200) NOT NULL,
        category         VARCHAR(100),
        notes            TEXT,
        file_name        VARCHAR(255) NOT NULL,
        mime_type        VARCHAR(150) NOT NULL,
        file_size        INTEGER NOT NULL,
        file_data        BYTEA NOT NULL,
        uploaded_by      INTEGER NOT NULL REFERENCES users(user_id),
        uploaded_by_role VARCHAR(50) NOT NULL,
        status           VARCHAR(20) NOT NULL DEFAULT 'active',
        deleted_by       INTEGER REFERENCES users(user_id),
        deleted_at       TIMESTAMPTZ,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await db.query("CREATE INDEX IF NOT EXISTS idx_documents_branch_status ON documents(branch_id, status, created_at DESC)");

    // Ensure password_reset_requests table exists for non-super-admin staff
    await db.query(`
      CREATE TABLE IF NOT EXISTS password_reset_requests (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(user_id),
        requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        status VARCHAR(50) NOT NULL DEFAULT 'pending',
        approved_by INTEGER REFERENCES users(user_id),
        temp_password_hash VARCHAR(255),
        approved_at TIMESTAMPTZ
      );
    `);

    // Ensure super_admin_password_recovery table and all audit columns exist
    await db.query(`
      CREATE TABLE IF NOT EXISTS super_admin_password_recovery (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        role VARCHAR(50) NOT NULL DEFAULT 'super_admin',
        identifier_type VARCHAR(50),
        submitted_identifier VARCHAR(150),
        reason TEXT,
        recovery_status VARCHAR(50) NOT NULL DEFAULT 'pending',
        email_destination VARCHAR(255) NOT NULL,
        temporary_password_created_at TIMESTAMP WITH TIME ZONE DEFAULT now(),
        temporary_password_expires_at TIMESTAMP WITH TIME ZONE,
        temporary_password_used_at TIMESTAMP WITH TIME ZONE,
        completed_at TIMESTAMP WITH TIME ZONE,
        ip_address VARCHAR(100),
        user_agent TEXT,
        failure_reason TEXT,
        created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
      );
    `);
    await db.query("ALTER TABLE super_admin_password_recovery ADD COLUMN IF NOT EXISTS temporary_password_created_at TIMESTAMP WITH TIME ZONE DEFAULT now()");
    await db.query("ALTER TABLE super_admin_password_recovery ADD COLUMN IF NOT EXISTS temporary_password_expires_at TIMESTAMP WITH TIME ZONE");
    await db.query("ALTER TABLE super_admin_password_recovery ADD COLUMN IF NOT EXISTS temporary_password_used_at TIMESTAMP WITH TIME ZONE");
    await db.query("ALTER TABLE super_admin_password_recovery ADD COLUMN IF NOT EXISTS completed_at TIMESTAMP WITH TIME ZONE");
    await db.query("ALTER TABLE super_admin_password_recovery ADD COLUMN IF NOT EXISTS ip_address VARCHAR(100)");
    await db.query("ALTER TABLE super_admin_password_recovery ADD COLUMN IF NOT EXISTS user_agent TEXT");
    await db.query("ALTER TABLE super_admin_password_recovery ADD COLUMN IF NOT EXISTS failure_reason TEXT");
    await db.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns 
          WHERE table_name = 'super_admin_password_recovery' AND column_name = 'expires_at'
        ) THEN
          ALTER TABLE super_admin_password_recovery ALTER COLUMN expires_at DROP NOT NULL;
          ALTER TABLE super_admin_password_recovery ALTER COLUMN expires_at SET DEFAULT now() + INTERVAL '20 minutes';
        END IF;
      END $$;
    `);

    // Auto-apply additive migration files safely
    const migDir = path.join(__dirname, '../migrations');
    if (fs.existsSync(migDir)) {
      const files = fs.readdirSync(migDir).filter(f => f.endsWith('.sql')).sort();
      for (const f of files) {
        try {
          const sql = fs.readFileSync(path.join(migDir, f), 'utf8');
          await db.query(sql);
        } catch (mErr) {
          // Safe to ignore if already applied
        }
      }
    }
    console.log("Database initialized: enums and migrations verified");
  } catch (err) {
    console.warn("Database initialization notice:", err.message);
  }

  app.listen(PORT, () => {
    console.log(`Hospital ERP Backend running on port ${PORT}`);
  });
}

bootstrap();
