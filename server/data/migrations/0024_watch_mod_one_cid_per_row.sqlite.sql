-- Normalize watch_mod: one referenced cid per row, in a column named for what
-- it holds.
--
-- watch_mod's primary key is (watch_cid, modifier, value) — the table was always
-- designed to hold many values per modifier type. Storing a JSON array in `value`
-- was a second multiplicity mechanism inside the first, and everything downstream
-- paid for it: the delete-impact probes could only ask LIKE '%cid%' (so they
-- reported "permanently suppressed" for a watch that merely listed the mode among
-- several), the cid reference registry could not see the column at all, and three
-- separate readers had to JSON.parse the same list.
--
-- After this, one row holds one bare cid. OR-within-a-modifier-type is what the
-- rows themselves say, "is this the watch's only mode?" is a COUNT, and the column
-- takes one ordinary CID_REFERENCES entry.
--
-- Three steps, in order:
--
--   1. Explode the 'mode' and 'schedule' arrays into one row per member.
--
--      Empty arrays are deliberately NOT touched. Today `[]` means "no mode can
--      ever match", i.e. the watch is blocked; exploding it to zero rows would
--      remove the modifier and let the watch fire in EVERY mode. Left in place,
--      the literal string `[]` is simply a value that matches no active mode —
--      the same block. (The writers never produce one, so this is belt-and-braces.)
--
--   2. Drop 'endpoint_state' rows. That modifier held a condition OBJECT rather
--      than a cid, and it is the reason this column had two payload shapes. It
--      was never reachable — no command handler and no UI could create one, and
--      none ever existed — so this deletes nothing anybody made. The engine
--      branch that evaluated it goes with it. When "state of another device"
--      is really built it gets storage shaped like a condition, which is three
--      fields, not a cid in a text column.
--
--   3. Rename `value` to `ref_cid`, now that a cid is all it can hold.
--      auditCidCoverage finds cid columns BY NAME (`cid` or `*_cid`, see
--      listCidColumns), so under the old name the boot check could never ask for
--      a CID_REFERENCES entry here — which is exactly how this column came to be
--      the one cid store nothing swept. The rename is what makes the audit
--      enforce it from now on, instead of the next person having to remember.

INSERT OR IGNORE INTO watch_mod (watch_cid, modifier, value, created_at)
SELECT m.watch_cid, m.modifier, j.value, m.created_at
  FROM watch_mod m, json_each(m.value) j
 WHERE m.modifier IN ('mode', 'schedule')
   AND json_valid(m.value)
   AND json_type(m.value) = 'array'
   AND json_array_length(m.value) > 0;

DELETE FROM watch_mod
 WHERE modifier IN ('mode', 'schedule')
   AND json_valid(value)
   AND json_type(value) = 'array'
   AND json_array_length(value) > 0;

DELETE FROM watch_mod WHERE modifier = 'endpoint_state';

ALTER TABLE watch_mod RENAME COLUMN value TO ref_cid;
