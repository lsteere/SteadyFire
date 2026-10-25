-- ============================================================================
-- 3077 — what a removed record was called                   (schema v3.77)
-- A routine or watch aimed at a deleted kit, device, group or mode kept only
-- its cid, so the reason line read "A device this routine uses is missing:
-- Kit.01a15c7f-…". The record row is gone, so nothing could name it.
--
-- removed_record keeps the name a record had, written just before it is
-- removed, and how it went:
--   deleted  a person removed it in this app
--   missing  it went without anyone removing it here — a service gone from its
--            device, a node removed outside the app, a kit that fits no type
-- The first write wins: Remove Device records 'deleted', and the protocol's
-- own node-removed event that follows must not turn it into 'missing'.
--
-- Read only when a live lookup finds nothing — never to decide whether a
-- record exists. The live tables still answer that. removed.getAll is filed
-- under read, with every other list a client loads at sign-in.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

CREATE TABLE removed_record (
    cid         text NOT NULL,
    name        text NOT NULL,
    how         text NOT NULL,
    removed_at  text NOT NULL,
    CONSTRAINT removed_record_pkey PRIMARY KEY (cid),
    CONSTRAINT removed_record_how_check CHECK (how IN ('deleted', 'missing'))
);

INSERT INTO authz_command (command, capability)
SELECT 'removed.getAll', 'read'
 WHERE NOT EXISTS (SELECT 1 FROM authz_command WHERE command = 'removed.getAll');
