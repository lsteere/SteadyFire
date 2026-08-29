-- ============================================================================
-- 2074 — a device that can name which unit it is   (schema v2.74)
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The `node` row could say what MODEL it is (vendor_id, product_id) but never
-- WHICH UNIT. The adapters have always read the answer — Matter off Basic
-- Information, YoLink as the vendor deviceId — and thrown it away at the row.
--
-- Three columns, not one composite key. A composite built from fields that read
-- null intermittently changes value between reads and matching silently breaks:
-- measured on this house, one sleepy Thread node answered SerialNumber from the
-- subscription cache but timed out on a live read of the same attribute.
-- Each column answers exactly one question:
--
--   serial_number  what the label says          (8-9 of 11 Matter nodes have one)
--   unique_id      what the vendor calls it     (10 of 11)
--   hardware_id    which radio this is          (11 of 11 — MAC / Thread EUI64)
--
-- Coverage is why all three are kept rather than picking a winner: no single one
-- covers the house. Two Leviton dimmers report no serial at all; one node
-- reports no UniqueID. Only hardware_id was present on every node, and it is the
-- one a vendor cannot choose not to have.
--
-- vendor_id / product_id already exist and are deliberately NOT folded in here.
-- They name a model, not a unit — two dimmers of the same model share them
-- exactly — so they are a cross-check (a hardware_id match with a vendor
-- mismatch is a contradiction worth refusing on), never part of the identity.

ALTER TABLE node ADD COLUMN serial_number text;
ALTER TABLE node ADD COLUMN unique_id     text;
ALTER TABLE node ADD COLUMN hardware_id   text;

-- No backfill statement: the values live on the devices, not in this database.
-- Node.syncToDatabase() fills a NULL identity column from live protocol data on
-- every sync, so the first boot after this migration captures all of them.
