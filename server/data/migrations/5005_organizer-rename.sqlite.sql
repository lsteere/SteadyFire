-- ============================================================================
-- 5005 — the organizer's tables, columns, ids and commands say what they hold   (schema v5.5)
-- Hand-written schema + data migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================
--
-- The Organizer holds text notes, to-do lists and (from 5006) dates, so "note"
-- and "card" no longer describe its rows: a date is never drawn as a card.
-- design/Dates_Design.md §10.
--
--   note / note_item            → organizer_entry / organizer_item
--   card_id                     → entry_id   (both tables)
--   card_title                  → entry_title
--   'Note.…' ids                → 'Entry.…'  (ENTITY.ENTRY; 'Note' is retired)
--   note.* commands             → organizer.*
--   capability 'notes'          → 'organizer'
--
-- The tables are REBUILT rather than renamed so the primary-key constraint
-- names change too (SQLite's RENAME keeps them). Nothing has a foreign key into
-- either table. Ids from before cids ('n-<ts>-<rand>') are left as they are:
-- the startup prefix audit already treats them as outside its contract.

CREATE TABLE organizer_entry (
    entry_id text NOT NULL,
    owner_user_id text NOT NULL,
    type text NOT NULL,
    title text,
    body text,
    shared_with text,
    sort integer DEFAULT 0 NOT NULL,
    updated_at text NOT NULL,
    deleted integer DEFAULT 0 NOT NULL,
    archived integer DEFAULT 0 NOT NULL,
    archived_at bigint,
    archived_by text,
    edited_by text,
    conflict integer DEFAULT 0 NOT NULL,
    CONSTRAINT organizer_entry_pkey PRIMARY KEY (entry_id)
);

INSERT INTO organizer_entry (entry_id, owner_user_id, type, title, body, shared_with, sort,
                             updated_at, deleted, archived, archived_at, archived_by, edited_by, conflict)
SELECT CASE WHEN substr(card_id, 1, 5) = 'Note.' THEN 'Entry.' || substr(card_id, 6) ELSE card_id END,
       owner_user_id, type, title, body, shared_with, sort,
       updated_at, deleted, archived, archived_at, archived_by, edited_by, conflict
  FROM note;

CREATE TABLE organizer_item (
    item_id text NOT NULL,
    entry_id text NOT NULL,
    text text,
    done integer DEFAULT 0 NOT NULL,
    done_at bigint,
    sort integer DEFAULT 0 NOT NULL,
    updated_at bigint NOT NULL,
    edited_by text,
    archived integer DEFAULT 0 NOT NULL,
    archived_at bigint,
    archived_by text,
    entry_title text,
    conflict integer DEFAULT 0 NOT NULL,
    conflict_group text,
    high_priority integer DEFAULT 0 NOT NULL,
    CONSTRAINT organizer_item_pkey PRIMARY KEY (item_id)
);

INSERT INTO organizer_item (item_id, entry_id, text, done, done_at, sort, updated_at, edited_by,
                            archived, archived_at, archived_by, entry_title, conflict, conflict_group,
                            high_priority)
SELECT item_id,
       CASE WHEN substr(card_id, 1, 5) = 'Note.' THEN 'Entry.' || substr(card_id, 6) ELSE card_id END,
       text, done, done_at, sort, updated_at, edited_by,
       archived, archived_at, archived_by, card_title, conflict, conflict_group,
       high_priority
  FROM note_item;

DROP TABLE note_item;
DROP TABLE note;

CREATE INDEX idx_organizer_entry_archived ON organizer_entry (archived, archived_at);
CREATE INDEX idx_organizer_entry_owner    ON organizer_entry (owner_user_id);
CREATE INDEX idx_organizer_item_archived  ON organizer_item (archived, archived_at);
CREATE INDEX idx_organizer_item_entry     ON organizer_item (entry_id);

-- The other places an entry's id is stored.
UPDATE user_favorites SET cid = 'Entry.' || substr(cid, 6) WHERE substr(cid, 1, 5) = 'Note.';
UPDATE removed_record SET cid = 'Entry.' || substr(cid, 6) WHERE substr(cid, 1, 5) = 'Note.';

-- Commands and the capability.
UPDATE authz_command    SET command    = 'organizer.' || substr(command, 6) WHERE substr(command, 1, 5) = 'note.';
UPDATE authz_command    SET capability = 'organizer' WHERE capability = 'notes';
UPDATE authz_role_grant SET capability = 'organizer' WHERE capability = 'notes';
