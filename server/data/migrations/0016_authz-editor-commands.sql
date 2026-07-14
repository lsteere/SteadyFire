-- ============================================================================
-- 0016 — Policy rows for the Security Policy editor (authz.get / authz.update).
--
-- Both sit under dev.tools: reading the policy reveals the full command map
-- and editing it is the most privileged operation in the system, so the editor
-- is a developer surface, not an admin one. The fail-closed default would
-- already lock these to system.admin; listing them keeps the policy the single
-- editable source of truth (and makes the editor visible to canRun gating).
-- ============================================================================

INSERT INTO authz_command (command, capability) VALUES
    ('authz.get',    'dev.tools'),
    ('authz.update', 'dev.tools');
