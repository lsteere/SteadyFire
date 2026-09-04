-- ============================================================================
-- 2086 — a time gate can be held rather than deleted       (schema v2.86)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Two park switches, at the two levels a time gate is actually met.
--
-- ★★ THEY POINT IN OPPOSITE DIRECTIONS, AND THAT IS THE WHOLE REASON THEY ARE
-- TWO COLUMNS RATHER THAN ONE. Holding an ATTACHMENT (watch_mod / routine_mod)
-- suspends the constraint: the record stops being gated and fires MORE. Holding
-- a SEGMENT narrows the schedule itself, and holding every one of them leaves
-- isActive() with nothing to match, so the gate CLOSES for every record pointing
-- at it. Same gesture, one level apart, opposite results — which is exactly why
-- neither can be derived from the other and why a single schedule-level
-- "enabled" was rejected: it would have had to mean both at once.

-- ── schedule_allow_segment.enabled ──────────────────────────────────────────
-- One "Active times" row in the editor is N segments — the day-group is split
-- one-per-time-frame on save — so the switch lives on the segment and the
-- editor writes it uniformly across the group it belongs to. Grouping on read
-- keys on the flag alongside days and holidays, so a half-held group cannot
-- silently collapse into a whole one.
--
-- ⚠ THE PREDICATE AND THE EDITOR MUST NOT READ THE SAME LOADER. isActive(),
-- nextEdge() and status() ask for the segments IN FORCE; the editor has to see
-- a held one to show it held. Hand the editor the filtered list and its next
-- save writes the user's held row out of existence — the identical trap already
-- documented on watch_mod's write path.
ALTER TABLE "schedule_allow_segment" ADD COLUMN "enabled" integer NOT NULL DEFAULT 1;

-- ── routine_mod.enabled ─────────────────────────────────────────────────────
-- ★ THIS REVERSES 2079, DELIBERATELY AND ON THE USER'S CALL. That migration
-- argued a routine needs no park switch because a hand-run already ignores the
-- Allow. Two of its three reasons have since expired: the boot disable-coverage
-- audit would have demanded a registry entry "for a switch nothing can ever
-- throw", and there is now a switch to throw it — the same slide-to-hold the
-- watch side just gained — while the flag-resurrection trap it warned about is
-- the reason the read projection carries the flag rather than a bare cid list.
--
-- What remains true is that a hand-run is still the answer to "let it run
-- tonight". This column answers a different question: "stop asking the clock
-- about this routine until I say otherwise", which a hand-run cannot express
-- because it only ever covers the one run you are standing there for.
ALTER TABLE "routine_mod" ADD COLUMN "enabled" integer NOT NULL DEFAULT 1;
