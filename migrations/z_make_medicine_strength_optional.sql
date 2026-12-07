-- ============================================================
-- Migration: z_make_medicine_strength_optional.sql
-- Description: Ensure medicine_master.strength is nullable and
--              enforce case-insensitive trimmed uniqueness per
--              (medicine_name, COALESCE(strength, '')) so empty/NULL
--              potency values collide consistently without losing data.
-- ============================================================

-- 1. Safely allow NULL on strength column (non-destructive)
ALTER TABLE medicine_master ALTER COLUMN strength DROP NOT NULL;

-- 2. Normalize blank/whitespace-only strength strings to NULL
UPDATE medicine_master
SET strength = NULL
WHERE strength IS NOT NULL AND TRIM(strength) = '';

-- 3. Rebuild unique active index treating NULL and '' identically
DROP INDEX IF EXISTS idx_medicine_master_name_strength_active;
CREATE UNIQUE INDEX IF NOT EXISTS idx_medicine_master_name_strength_active
ON medicine_master (
  LOWER(REGEXP_REPLACE(TRIM(medicine_name), '\s+', ' ', 'g')),
  COALESCE(LOWER(TRIM(strength)), '')
)
WHERE status != 'deleted';
