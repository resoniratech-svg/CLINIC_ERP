-- Safe, idempotent, additive schema enhancements:
-- 1. Persisted pharmacy dispense slip snapshots & reprint tracking (multi-round + audit support)
-- 2. Nullable bill_items.rx_item_id link for duplicate prescription-item billing prevention in PRO billing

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

CREATE INDEX IF NOT EXISTS idx_dispense_slips_rx ON prescription_dispense_slips(prescription_id, round_number);

ALTER TABLE bill_items ADD COLUMN IF NOT EXISTS rx_item_id INTEGER REFERENCES prescription_items(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_bill_items_rx_item ON bill_items(rx_item_id) WHERE rx_item_id IS NOT NULL;
