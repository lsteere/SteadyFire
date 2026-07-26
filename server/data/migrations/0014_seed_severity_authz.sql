-- ---------------------------------------------------------------------------
-- 0014 — authz rows for the severity commands
-- ---------------------------------------------------------------------------
-- Authz is fail-closed: a command with no authz_command row is denied for
-- everyone, so a new command is not usable until it is listed here.
--
--   severity.policy.get    -> 'read'
--       Not a dev-tools call. The server never stamps a severity level onto
--       entity payloads (it sends facts and the client resolves them), so a
--       client that cannot read the matrix cannot colour anything at all. It
--       belongs with device.getAll and mode.getAll as plain boot reads.
--
--   severity.policy.update -> 'dev.tools'
--       The matrix editor, alongside catalog.update and authz.update.
--
-- Bucket 3: system-owned rows in a shared table, seeded on fixed keys so a box
-- carrying its own edits keeps them.
-- ---------------------------------------------------------------------------

INSERT INTO authz_command (command, capability)
SELECT 'severity.policy.get', 'read'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'severity.policy.get');

INSERT INTO authz_command (command, capability)
SELECT 'severity.policy.update', 'dev.tools'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'severity.policy.update');
