-- ============================================================================
-- 2083 — a curve's points are its description              (schema v2.83)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- 2082 gave a curve a description and AutoName a deriver to fill it in. The
-- deriver is gone; this clears what it wrote.
--
-- ★★ A CURVE IS NOTHING BUT ITS POINTS, AND ITS CARD ALREADY DRAWS THEM.
-- cardCurve renders every point through specLabel — in the reader's own
-- 12/24-hour setting, live from the rows — so the derived sentence was the same
-- three facts a second time, in English, going stale between saves. The two
-- lines sat one above the other on the card, which is how this was caught.
--
-- ★ THE TEST A RECORD MUST PASS TO EARN A DERIVER is whether its own surfaces
-- already state what the deriver would. An Allow schedule passes: its card
-- summarises a COUNT ("2 time frames · 1 special date"), which is not what its
-- description says, so it keeps its deriver. A curve fails it.
--
-- The column STAYS. It now holds what the points cannot say — "Kitchen counters
-- — bright for cooking" — typed by the user, with no Auto toggle beside it.
--
-- ⚠ ONLY THE MARKED ONES. A leading "·" (AUTO_NAME_PREFIX, shared/Utils.js) is
-- what says the server owns a string, so this clears exactly the rows the
-- deriver wrote and cannot touch a sentence a person typed. NULL, not '', to
-- match the manager: "never written" and "cleared" are one absence.

UPDATE "curve"
   SET "description" = NULL
 WHERE "description" LIKE '·%';
