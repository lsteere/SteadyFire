-- ============================================================================
-- 2084 — any spare device can take over a role                 (schema v2.84)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Replace used to offer only devices still sitting in the newly-commissioned
-- queue, because the client filtered on `is_new` (commission_acked_at IS NULL).
-- That was a proxy for the real rule — is anything pointing at this device —
-- and it was wrong in both directions: it hid a device paired months ago and
-- never configured (including the spare part a Replace itself creates, whose
-- node row keeps its old acknowledgement), and it offered one already renamed
-- in the setup queue, which the probe then refused. The authority was always
-- RemapService.describeTouched, which the commit path checks regardless.
--
-- node.remapCandidates is `read` for the same reason node.remapOffer is: it
-- reports rows the caller can already see and changes nothing. Performing the
-- swap stays `device.manage` on node.remap, untouched.

INSERT OR IGNORE INTO "authz_command" ("command", "capability") VALUES ('node.remapCandidates', 'read');
