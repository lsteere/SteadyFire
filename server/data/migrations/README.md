# Schema migrations

Ordered, versioned, auto-applied at server startup by
[`Migrator.js`](../../classes/storage/Migrator.js) (runs in
`Server.initializeDatabase()` right after the DB connects, before anything
touches a table). This directory replaces the old ritual of hand-running SQL.

## File naming

```
NNNN_description.sql            generic — runs on every dialect
NNNN_description.sqlite.sql     SQLite-only variant for that version
NNNN_description.postgres.sql   PostgreSQL-only variant for that version
```

For a given version the runner prefers the file matching the active adapter's
`dialect` and falls back to the generic file. `NNNN` is a zero-padded integer;
files apply in ascending numeric order.

## Rules

- **Immutable once applied.** Never edit a migration that has shipped/applied —
  the runner stores a checksum and hard-fails on drift. Ship changes as a new
  higher-numbered migration.
- **Forward-only.** No down scripts. For SQLite the pre-migration file backup
  (`auto.db.bak-vN-<ts>`) is the rollback. The runner keeps the newest 3 backups
  and prunes older ones so they don't accumulate.
- **schema_migrations** (the ledger) is owned by the runner — do not define it
  in a migration.
- An existing pre-migration database is **adopted at head**: on first run every
  migration here is stamped as applied *without executing its SQL* (the live
  schema is already current by construction).

## What's seeded (three buckets)

- **Bucket 1 — product catalog** (`*_dict`, `node_quirk`): developer-curated
  lookup data loaded into memory at startup. Ships as product data (seeded in
  `0002_seed`). Future catalog edits ship as new numbered migrations.
  *Not* in this bucket: YoLink's device definitions, which are adapter-private
  and version-locked to `YoLink.js`, so they ship as a committed JSON file
  (`server/data/yolink/definitions.json`) instead of catalog tables.
- **Bucket 2 — user/runtime data** (nodes, routines, watches, groups, human
  users, …): starts empty on a fresh install; migrations never seed or mutate it.
- **Bucket 3 — system-default rows in shared tables**: seeded with an
  `INSERT OR IGNORE` conflict policy on fixed IDs, so a box that already carries
  a row keeps its own edits. All of it ships in `0002_seed`:
  - System alerts + their default actions (`alert_.system_key` is a code
    contract for `Notification.triggerSystem()`). Scoped by
    `system_key IS NOT NULL` — user-authored alerts have a NULL `system_key`
    and are Bucket 2.
  - The three default modes (Home / Away / Sleep), scoped by fixed `mode_cid`.
    Modes a user adds later are Bucket 2.
  - The authz policy tables (`authz_role`, `authz_role_grant`, `authz_command`)
    — wholly system-owned, seeded in full.
  - The `ai-agent` service account (a fixed-ID `user_account` row the MCP bridge
    authenticates as — a system identity, not a human user). Its session token
    is a per-install secret, minted per box and never seeded here; runtime
    columns (`last_seen_at`, `last_login_at`) are omitted so their column
    defaults stamp at install time.

  Still **not** seeded: retention policy, sound library, notification channels.
  See the retention-policy note under "Known gaps" below.

## Changing catalog/table data (authoring workflow)

Going forward, catalog/reference data changes **only** through migrations — never
by editing the live DB and hoping it ships. Two tools in `server/tools/` scaffold
the next-numbered file for you:

**Targeted edit** (toggle a `suppress_` flag, fix one value):
```
node server/tools/new-migration.mjs hide-foo-attribute
# → creates 0003_hide-foo-attribute.sqlite.sql; write the UPDATE/INSERT, restart, commit
```

**Bulk snapshot** of curated tables (after adding a device type + curating its
rows in the DB) — dumps the tables as a full `DELETE`+`INSERT` reload with **all
columns**, so curated columns (`suppress_*`, precision, `system_name`, `_map`
rows) are preserved:
```
node server/tools/dump-and-reload-migration.mjs new-device-types \
     endpoint_type_dict endpoint_type_cluster_dict
# → creates 0004_new-device-types.sqlite.sql; restart (no-op on this DB), commit
```
Only dump **Bucket-1** tables (product-owned, no user rows). Applying a
dump-and-reload migration reproduces the dumped contents exactly on every
deployment; re-applying it on the DB it came from is a no-op. This is the
brute-force option — for a change to a handful of rows, prefer `diff-migration`
(surgical) or `new-migration` (hand-written) instead.

## Schema changes (DDL)

Schema changes are migrations too — the everyday case. Scaffold one and write the
DDL:
```
node server/tools/new-migration.mjs add-node-battery-column
#   ALTER TABLE node ADD COLUMN battery integer;
# restart → applied in a transaction, recorded, shipped
```
You may combine DDL + a backfill in one migration (it's atomic). Use
`new-migration` (never `dump-and-reload-migration`, which is data-only).

Caveats:
- **Never edit `0001_baseline`** to reflect a schema change — it's frozen (the
  checksum guard rejects edits). New schema = a new numbered migration; the
  baseline stays a point-in-time snapshot and deltas accumulate after it.
- **SQLite `ALTER TABLE` is limited** to `ADD COLUMN` / `RENAME COLUMN` /
  `RENAME TABLE` / `DROP COLUMN`. To change a column type or a constraint, do the
  table-rebuild dance (create new table → `INSERT … SELECT` → drop old → rename).
- Keep dialect-specific DDL (`boolean`, `serial`, autoincrement) in `.sqlite.sql`;
  `--generic` only for genuinely neutral statements.

## Current migrations

| Version | File | Purpose |
|---|---|---|
| 0001 | `0001_baseline.sqlite.sql` | Full schema for a fresh SQLite install. |
| 0002 | `0002_seed.sqlite.sql`     | Shipped product catalog (Bucket 1) + system defaults (Bucket 3). |

### Squash history

These two files replace an earlier 33-migration stream (old `0001`–`0033`),
squashed once the alpha schema settled. That stream had stopped being honest: a
fresh install built a months-old schema and then mutated it 31 times — dropping
a whole table (`endpoint`) and a dozen columns along the way. Both files here
were regenerated **from the live database**, which is the source of truth for
schema and curated catalog data, and verified by applying them to an empty
scratch DB and diffing schema + seed contents against live.

The old migrations remain in git history. Existing boxes were carried across by
Migrator's adopt-at-head path (empty `schema_migrations` + an existing `node`
table ⇒ stamp the new stream as applied without executing it).

## ⚠️ Dict table customization

Dict tables (`*_dict`, `*_map`) are product-owned lookup data. The `dump-and-reload-migration` tool snapshots them with full `DELETE`+`INSERT`, which will **overwrite any local customizations** on upgrade. 

If you (or downstream users) want to customize dict tables, do NOT edit them directly—instead:
- Create parallel override/extension tables
- Load product defaults, then merge in your local customizations at runtime
- Keep your changes in a separate, user-owned layer

This pattern lets users upgrade without losing their customizations. TBD: implement this layer.

## Known gaps

### PostgreSQL is not supported during alpha

The whole stream ships **SQLite only**, and that is a deliberate alpha decision,
not an oversight. Every initial install is SQLite; anyone wanting a different
backend gets a migration path later, once that path has been simplified.

A fresh PostgreSQL install does **not** work today: the runner finds no
`postgres` or generic variant for `0001`/`0002`, logs a DEBUG skip for each, and
leaves an empty database. If PG support is revived, the squash made it cheap —
it now needs one translated `0001_baseline.postgres.sql`, not a 33-file
dialect-parallel stream.

### `retention_policy` ships empty — FIXED in `0003`

`Maintenance.js` purges log tables according to `retention_policy` rows, but
`0001`/`0002` never seeded them — the defaults on existing boxes came from a
hand-run `add_retention_policy.sql` in the pre-migration era that never made it
into the stream. A fresh install therefore started with an empty
`retention_policy`, so `Maintenance._runSweep()` early-returned on zero rules and
`system_log`, `event_log`, `notification_log`, and `telemetry` grew without bound.

This predated the squash and was deliberately **not** fixed there (a squash
reproduces shipped behaviour, not change it). It is now closed by
`0003_seed_retention_policy.sqlite.sql`, a Bucket-3 addition that seeds the five
default policy rows with `INSERT OR IGNORE` (a no-op on boxes that already carry
them).

