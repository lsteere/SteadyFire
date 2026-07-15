-- ============================================================================
-- 0020 — Policy rows for the Device Catalog editor (catalog.get / catalog.update)
-- ============================================================================
-- The Device Catalog editor (Server Config ▸ Device Catalog) edits the
-- runtime-cached dictionary tables (endpoint_type_dict, attribute_dict) live.
-- Both commands are dev-tools only. Unlisted commands fail closed to
-- system.admin (Authz._DEFAULT_CAP), so map them explicitly to dev.tools —
-- exactly like the Security Policy editor's authz.get / authz.update (mig 0016).
-- Generic (SQLite + PostgreSQL) DML.
-- ============================================================================

INSERT INTO authz_command (command, capability) VALUES
    ('catalog.get',    'dev.tools'),
    ('catalog.update', 'dev.tools')
ON CONFLICT (command) DO UPDATE SET capability = excluded.capability;
