-- ============================================================================
-- 2075 — a device can take over another's role                (schema v2.75)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Re-pair and Replace (design/Recommissioning_Design.md), phase 2. Both move a
-- configuration onto different hardware; neither stores anything, so this
-- migration is only the two authorization rows the new commands need.
--
-- Commands fail CLOSED without a row here, and the boot audit in Commands.js
-- names any handler that has none — so a command shipped without this line
-- would refuse everyone and say why, which is the right failure but not a
-- shipped feature.
--
-- node.remapOffer is `read`. It answers "is this device one half of a re-pair",
-- derives that from rows the caller can already see, changes nothing, and is
-- asked automatically whenever a device page opens — gating it behind device
-- management would blank the notice for exactly the household members most
-- likely to be looking at a device that stopped working.
--
-- node.remap is `device.manage`, the same capability as node.remove, because it
-- is the same decision from the other side: it is taken INSTEAD of Remove, and
-- anyone trusted to destroy a device's configuration is trusted to move it.

INSERT OR IGNORE INTO "authz_command" ("command", "capability") VALUES ('node.remapOffer', 'read');
INSERT OR IGNORE INTO "authz_command" ("command", "capability") VALUES ('node.remap',      'device.manage');
