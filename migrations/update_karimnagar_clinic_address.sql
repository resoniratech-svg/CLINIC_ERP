-- Safe, idempotent migration: update Karimnagar branch address/phone/email & hospital_settings
-- Does NOT modify other branches or delete/alter any existing transactional data.

ALTER TABLE branches ADD COLUMN IF NOT EXISTS email VARCHAR(255);

BEGIN;

-- 1. Update ONLY the Karimnagar branch (by branch_code or branch_name)
UPDATE branches
SET
  address = '# 6-6-576, Near Mancherial Chowrastha, Near Civil Hospital, Opp. Vasudeva Hospital, Karimnagar, Telangana - 505 001.',
  phone_number = '+91 70366 70881 / 70366 70887',
  email = 'doctor@wecarehomeopathy.com',
  updated_at = NOW()
WHERE
  UPPER(COALESCE(branch_code, '')) IN ('KRM001', 'KNR001')
  OR LOWER(COALESCE(branch_name, '')) LIKE '%karimnagar%';

-- 2. Sync official hospital_settings keys
INSERT INTO hospital_settings (setting_key, setting_value)
VALUES
  ('hospital_name', 'We Care Homeopathy'),
  ('hospital_display_name', 'WE CARE HOMEOPATHY'),
  ('clinic_city_header', 'KARIMNAGAR'),
  ('hospital_logo', '/assets/wecare_logo_cropped.png'),
  ('hospital_address', '# 6-6-576, Near Mancherial Chowrastha, Near Civil Hospital, Opp. Vasudeva Hospital, Karimnagar, Telangana - 505 001.'),
  ('address_line1', '# 6-6-576, Near Mancherial Chowrastha, Near Civil Hospital,'),
  ('address_line2', 'Opp. Vasudeva Hospital, Karimnagar, Telangana - 505 001.'),
  ('city', 'Karimnagar'),
  ('state', 'Telangana'),
  ('pincode', '505 001'),
  ('hospital_phone', '+91 70366 70881 / 70366 70887'),
  ('hospital_email', 'doctor@wecarehomeopathy.com')
ON CONFLICT (setting_key) DO UPDATE SET
  setting_value = EXCLUDED.setting_value,
  updated_at = NOW();

COMMIT;
