-- ============================================================================
-- 3024 — image states   (schema v3.24)
-- Which image variant a service wears, decided by an ORDERED list of rules per
-- device type: the first row whose condition holds names the variant, and a
-- row with no attribute is the default that always holds (kept last).
--
-- Hot/cold alone could not say three things a real device needs: a variant
-- keyed on a NUMBER (a Matter generic switch reports CurrentPosition 0/1/2, so
-- the two-valued Hot state picker never appeared for it), "always cold" (a
-- YoLink fob has no state at all), and — later, for kits — more than two
-- pictures. The rule the rows encode: hot = the service is ACTIVE right now.
--
-- `image_state` is a variant SUFFIX of whatever image the service wears
-- (`hot` → <image>-hot.svg), never a whole image name, so a per-service image
-- override keeps working. The condition columns are the shape
-- shared/Severity.js matchesCondition reads, compared against the attribute's
-- stored value exactly as a watch would.
--
-- Evaluated on the CLIENT (shared/ImageStates.js): live changes patch
-- primary_attrs in place and the service object is not rebuilt, so a variant
-- decided on the server would go stale at the first state change.
--
-- No rows for a type = today's behaviour, untouched.
--
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT.
-- ============================================================================

CREATE TABLE endpoint_type_image_dict (
    protocol            text    NOT NULL,
    endpoint_type_id    integer NOT NULL,
    sort                integer NOT NULL,
    image_state         text    NOT NULL,
    -- NULL on the default row; both set on a condition row.
    cluster_id          integer,
    attribute_id        integer,
    comparison_operator text    NOT NULL DEFAULT 'eq',
    internal_value      text,
    threshold_value     text,
    CONSTRAINT endpoint_type_image_dict_pkey PRIMARY KEY (protocol, endpoint_type_id, sort),
    CONSTRAINT endpoint_type_image_dict_comparison_operator_check
        CHECK (comparison_operator IN ('eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'outside'))
);

-- Matter generic switch: a momentary button rests at position 0 and reports
-- the pressed position while held; a latching switch sits at the position it
-- was moved to. "Not at rest" is active for both.
INSERT INTO endpoint_type_image_dict
    (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id,
     comparison_operator, internal_value, threshold_value)
VALUES ('Matter', 15, 1, 'hot',  59,   1,    'ne', '0',  NULL),
       ('Matter', 15, 2, 'cold', NULL, NULL, 'eq', NULL, NULL);

-- YoLink fob: its presses arrive as cluster EVENTS with no state left behind,
-- so nothing about it is ever "active". Its identity attribute is the battery.
INSERT INTO endpoint_type_image_dict
    (protocol, endpoint_type_id, sort, image_state, cluster_id, attribute_id,
     comparison_operator, internal_value, threshold_value)
VALUES ('YoLink', 15, 1, 'cold', NULL, NULL, 'eq', NULL, NULL);
