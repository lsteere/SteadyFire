-- ============================================================================
-- 2015 — everything that makes noise reads Sounding / Silent  (schema v2.15)
-- IMMUTABLE once applied — ship further changes as a NEW numbered migration.
-- Auto-applied at startup by Migrator.js; do NOT wrap in BEGIN/COMMIT (the
-- runner already applies each migration in a transaction). Restart to apply.
-- ============================================================================

-- Closes open question 5.7 of docs/annunciators-and-sirens.md.
--
-- Cluster 6 carries the state of a noisemaker, and that state means CURRENTLY
-- SOUNDING — that is the whole premise that lets a siren, a SpeakerHub and a Pi
-- speaker sit in one Group and answer one command. "On" is the word for a
-- light. An endpoint-type override row is the mechanism the valve and the
-- garage door already use to say Open/Closed on the same shared boolean.
--
-- ⚠ ALL THREE NOISEMAKERS AT ONCE, ON PURPOSE. Members of a mixed Group that
-- disagreed about the word for sounding would be worse than the generic word
-- both of them share.
--
-- 2014 deferred this because resolveCommandExpectedValue read the GENERIC rows
-- while ValueResolver read the override rows, and a write confirmation compares
-- one against the other. That gap has since been closed at its root —
-- Dictionaries.adapterValues() merges the two for a given endpoint type and
-- both sides read it — so a Play now expects 'Sounding', which is what the
-- device report resolves to. See test/DeviceService.test.js.
--
-- inbound_value is untouched, which matters more than it looks: is_active (the
-- logical on/off the entire client switches on) is derived from
-- inbound_value === 'true', never from the word, so renaming the word cannot
-- silence a speaker's own card. hot_value stays 1 on sounding — an annunciator
-- that is making noise is a thing worth showing hot.

INSERT INTO cluster_adapter_dict
    (protocol, cluster_id, attribute_id, internal_value, inbound_value,
     endpoint_type_id, endpoint_type_name, hot_value)
VALUES
    -- The Pi's own speakers (migration 2012).
    ('Local',  6, 0, 'Silent',   'false', 61009, 'Annunciator', 0),
    ('Local',  6, 0, 'Sounding', 'true',  61009, 'Annunciator', 1),

    -- The YoLink SpeakerHub (migration 2013). Its OnOff is INFERRED from what
    -- we last told it to play — the hub never reports it — so this is the word
    -- shown for an estimate. It reads correctly either way: the estimate can
    -- never stick on.
    ('YoLink', 6, 0, 'Silent',   'false', 61009, 'Annunciator', 0),
    ('YoLink', 6, 0, 'Sounding', 'true',  61009, 'Annunciator', 1),

    -- The YoLink Siren (migration 2010). §2.4 says the Siren is not an
    -- annunciator — it plays one noise, with no sound picker and no repeat —
    -- but that is a statement about its COMMANDS. Its state is the same state,
    -- and a group holding it beside a speaker must read one word for it.
    ('YoLink', 6, 0, 'Silent',   'false', 61008, 'Siren', 0),
    ('YoLink', 6, 0, 'Sounding', 'true',  61008, 'Siren', 1);
