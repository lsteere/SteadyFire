-- Normalize watch_mod: one referenced cid per row, in a column named for what
-- it holds. PostgreSQL variant of 0024 — see the SQLite file for the full
-- rationale on all three steps.

INSERT INTO watch_mod (watch_cid, modifier, value, created_at)
SELECT m.watch_cid, m.modifier, j.elem, m.created_at
  FROM watch_mod m
  CROSS JOIN LATERAL json_array_elements_text(m.value::json) AS j(elem)
 WHERE m.modifier IN ('mode', 'schedule')
   AND left(btrim(m.value), 1) = '['
   AND json_array_length(m.value::json) > 0
ON CONFLICT DO NOTHING;

DELETE FROM watch_mod
 WHERE modifier IN ('mode', 'schedule')
   AND left(btrim(value), 1) = '['
   AND json_array_length(value::json) > 0;

DELETE FROM watch_mod WHERE modifier = 'endpoint_state';

ALTER TABLE watch_mod RENAME COLUMN value TO ref_cid;
