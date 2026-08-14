-- ============================================================================
-- 2030 — one word for how urgent this is                   (schema v2.30)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- shared/Severity.js says severity is DERIVED AND NEVER STORED, and names one
-- four-rung ladder — LEVEL: nominal, notice, serious, emergency — as the
-- product's single answer to "how bad is this". Alerting never heard about it,
-- and grew three vocabularies of its own instead:
--
--   alert_.priority          'normal' | 'urgent'      (text)
--   alert_.is_emergency      0 | 1                    (boolean, beside it)
--   notification_pref
--     .min_priority          'low'|'normal'|'high'|'urgent'
--   notification_log
--     .priority              the same four words, stamped on what was sent
--
-- Two of those live on the SAME ROW and could disagree, and on this database
-- they already did: "Speaker Unavailable" (local_audio.unreachable) carried
-- priority 'urgent' with is_emergency 0 — it reads urgent in the list and does
-- not bypass suppression, because is_emergency is the flag delivery checks and
-- the word beside it was decoration. That is the whole argument for this
-- migration: a fact stored twice is a fact that can contradict itself.
--
-- ⚠ THIS REWRITES ROWS, NOT CALL SITES — read
-- docs/annunciators-and-sirens.md §6, which is where the decision was recorded.
-- Every JS/JSX literal of 'normal' / 'urgent' / is_emergency in the alerting
-- path moves with it in the same commit.

-- ── alert_ ──────────────────────────────────────────────────────────────────
-- Two rungs today, and deliberately only two: SERIOUS (2) respects quiet hours
-- and notification prefs, EMERGENCY (3) overrides them. That is exactly the
-- choice the editor already offered ("Normal" / "Emergency") — this stores it
-- once, in the product's own words, instead of twice in words of its own.
-- NOTICE (1) and NOMINAL (0) are reachable by the column and offered by nothing;
-- an alert that interrupts nobody is a log line, and there is one of those.
--
-- ★ is_emergency IS THE SURVIVING FACT. Where the two disagreed, the flag wins,
-- because the flag is what the delivery path actually read — so behaviour is
-- unchanged for all 17 rows, and only the WORD on "Speaker Unavailable" moves
-- (urgent -> Serious), to the one that was always true of it.
ALTER TABLE alert_ ADD COLUMN level integer DEFAULT 2 NOT NULL;
UPDATE alert_ SET level = CASE WHEN is_emergency = 1 THEN 3 ELSE 2 END;
ALTER TABLE alert_ DROP COLUMN is_emergency;
ALTER TABLE alert_ DROP COLUMN priority;

-- ── notification_pref ───────────────────────────────────────────────────────
-- The user's per-channel floor was compared against alert_.priority through a
-- rank table (_PRIORITY_RANK) that existed only to turn both words back into
-- numbers. LEVEL is already numeric — that is the stated reason it is numeric —
-- so the comparison becomes `level >= min_level` and the rank table goes.
--
-- 'normal' -> 2 keeps today's behaviour exactly: every alert now carries 2 or 3,
-- so a floor of 2 passes all of them, which is what a 'normal' floor did when
-- the alert side ranked 1 and 3. All 4 live rows are 'normal'; the other three
-- words are mapped anyway because nothing stops a row being written by hand.
ALTER TABLE notification_pref ADD COLUMN min_level integer DEFAULT 2 NOT NULL;
UPDATE notification_pref SET min_level = CASE min_priority
    WHEN 'low'    THEN 0
    WHEN 'normal' THEN 2
    WHEN 'high'   THEN 2
    WHEN 'urgent' THEN 3
    ELSE 2 END;
ALTER TABLE notification_pref DROP COLUMN min_priority;

-- ── notification_log ────────────────────────────────────────────────────────
-- A historical stamp of what was sent, so it is mapped by what the words MEANT
-- when they were written — the old _PRIORITY_RANK, one-to-one onto LEVEL — and
-- not by the alert_ mapping above. Those two differ for 'normal' (1 here, 2
-- there) and that is correct rather than sloppy: a row written last month
-- records the rung it was sent at, and rewriting history to match today's
-- ladder would be the one thing a log may never do.
ALTER TABLE notification_log ADD COLUMN level integer;
UPDATE notification_log SET level = CASE priority
    WHEN 'low'    THEN 0
    WHEN 'normal' THEN 1
    WHEN 'high'   THEN 2
    WHEN 'urgent' THEN 3
    ELSE NULL END;
ALTER TABLE notification_log DROP COLUMN priority;
