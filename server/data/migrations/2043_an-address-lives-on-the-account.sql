-- ============================================================================
-- 2043 — an address lives on the account   (schema v2.43)
-- Hand-written data/schema migration.
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- ⚠⚠ THIS IS THE FIX FOR "EVERYONE" MAILING ONE PERSON, and the bug was not in
-- the resolver — it was in there being two answers to "where does this person
-- get mail". `user_account.email` is set when an account is created and is what
-- login authenticates against, so every user has one. `notification_channel`
-- held a SECOND copy, written only by a settings row nobody but the first user
-- ever filled in: on the live database it carried exactly one row, hand-inserted
-- months ago, holding the same string as that user's account email.
--
-- The picker and the resolver then read different tables. pageRoutineEdit builds
-- "Who gets the email" from USER_GET_ALL (user_account), so it OFFERED every
-- person; _getAllEmailUsers iterated the channel map, so "Everyone" RESOLVED to
-- the one user with a row. Both halves were correct about their own table.
--
-- ⚠ IT FAILED SILENTLY IN BOTH DIRECTIONS, which is why it survived. Naming a
-- person with no channel row dropped them with no log line at all; Everyone sent
-- one email and logged an ordinary success. Nothing anywhere said "three people
-- were asked for and one was mailed".

-- ── 1. Rescue an address that exists ONLY on the channel ────────────────────
-- Belt and braces: on the live database no such row exists (the one channel
-- address equals its account email), but a box where somebody typed an address
-- into the notification settings of an account created without one would
-- otherwise lose it at step 2.
--
-- ⚠ ONLY WHERE THE ACCOUNT HAS NONE. The account email is a LOGIN IDENTITY, so a
-- notification address that merely disagrees with it must never overwrite it —
-- that would change who can sign in. Where the two differ and both exist, the
-- account wins and the channel copy is discarded, which is the whole point of
-- there being one address from here on.
--
-- ⚠ AND ONLY WHERE IT DOES NOT COLLIDE. user_account.email is UNIQUE; copying an
-- address already held by another account would fail the constraint and abort
-- the migration. Such a row is a duplicate of somebody else's mailbox, not a
-- rescue worth having.
UPDATE user_account
   SET email = (SELECT c.address
                  FROM notification_channel c
                 WHERE c.user_id = user_account.user_id
                   AND c.channel_type = 'email')
 WHERE email IS NULL
   AND EXISTS (SELECT 1
                 FROM notification_channel c
                WHERE c.user_id = user_account.user_id
                  AND c.channel_type = 'email'
                  AND NOT EXISTS (SELECT 1 FROM user_account u2
                                   WHERE u2.email = c.address));

-- ── 2. The second copy goes ─────────────────────────────────────────────────
-- ⚠ DROPPED, NOT BACKFILLED, and that is the decision this migration records.
-- Backfilling it would have fixed today's symptom and left two tables to keep in
-- agreement — a write-through on account creation, another on every email
-- change, and a silent recurrence the day one of them is missed. The table's own
-- component already said there was nothing left in it: "There is no per-channel
-- 'active' toggle: saving an address keeps the channel active (is_active = 1)."
-- An address plus an is_active nothing ever sets to 0 is not a channel.
--
-- ★ `notification_pref` STAYS AND IS A DIFFERENT THING. It answers "does this
-- person want THIS KIND of news by email", keyed (user_id, channel_type,
-- event_type), and it is opt-out — an absent row means subscribed, which is why
-- the three users this migration makes reachable are reachable rather than
-- newly-silent. What is going is the ADDRESS, never the preference.
DROP TABLE notification_channel;
