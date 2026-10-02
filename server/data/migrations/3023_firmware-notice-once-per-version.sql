-- ============================================================================
-- 3023 — firmware notice once per version   (schema v3.23)
-- node gains firmware_notified_version: the update version we last announced
-- for this device. The sweep decided "newly found" against its in-memory map,
-- which is empty after every restart, so each restart re-announced every
-- pending update (one device was announced three times in forty minutes).
--
-- The update LIST stays memory-only — it is a fact about the vendor's ledger.
-- That we already TOLD the house is a fact about the house, so it is kept.
-- Text, not integer: the sweep is protocol-agnostic and a version is compared
-- for equality only.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

ALTER TABLE node ADD COLUMN firmware_notified_version text;
