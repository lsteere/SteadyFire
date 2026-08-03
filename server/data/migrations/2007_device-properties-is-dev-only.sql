-- ============================================================================
-- 2007 — node.getDetails is a developer tool   (schema v2.7)
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- The Device Properties page is reached only from the Developer card on the
-- Service Manager, which is gated on dev.tools — but its data command sat at
-- `read`, which every signed-in account holds.
--
-- ★ A HIDDEN CARD IS NOT A CLOSED DOOR. The whole client bundle ships to the
-- browser, so every command name in it is public; the policy is the only thing
-- that actually decides who may run one. A UI gate stops the tidy path and
-- nothing else.
--
-- Verified before moving it: `node.getDetails` is issued by exactly one page
-- (pageDeviceProperties.jsx) and referenced once more as that page's route
-- guard in App.jsx PAGE_COMMAND. Nothing a non-developer can reach uses it, so
-- the raise costs no one anything.
--
-- ⚠ Deliberately NOT moved: cluster.setState / cluster.toggle stay at
-- `device.control`. The Device Control page is a raw front-end onto the very
-- same commands that turn a light on from an ordinary device card — raising
-- them would take device control away from every user to hide a developer page.
-- The page's LISTING (node.getControl) is what is dev-gated, and that is the
-- half that is actually developer-only.
UPDATE authz_command
   SET capability = 'dev.tools'
 WHERE command = 'node.getDetails';
