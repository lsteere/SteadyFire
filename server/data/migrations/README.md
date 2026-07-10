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

- **Bucket 1 — product catalog** (`*_dict`, yolink `*_map`, `node_quirk`):
  developer-curated lookup data loaded into memory at startup. Ships as product
  data (seeded here in `0002_catalog`). Future catalog edits ship as new
  numbered migrations.
- **Bucket 2 — user/runtime data** (nodes, routines, triggers, groups, users,
  …): starts empty on a fresh install; migrations never seed or mutate it.
- **Bucket 3 — system-default rows in shared tables** (alerts, retention,
  sounds, notification channels): seeded with an `INSERT OR IGNORE` conflict
  policy on fixed IDs, so a box that already carries a row keeps its own edits.
  System alerts + their default actions ship in `0009_seed-system-alerts`
  (`alert_.system_key` is a code contract for `Notification.triggerSystem()`).
  Retention policy, sound library, and notification channels are still pending.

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
node server/tools/dump-and-reload-migration.mjs yolink-leak-support \
     yolink_type_dict yolink_attribute_dict yolink_function_dict
# → creates 0003_yolink-leak-support.sqlite.sql; restart (no-op on this DB), commit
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
| 0001 | `0001_baseline.sqlite.sql` | Full schema as of adoption (SQLite). |
| 0002 | `0002_catalog.sqlite.sql`  | Developer-curated product catalog (Bucket 1). |
| 0003 | `0003_drop-endpoint-type-dead-columns.sqlite.sql` | Remove unused columns from endpoint_type_dict. |
| 0004 | `0004_service-image-overrides.sqlite/postgresql.sql` | Add service_image columns for three-level image override. |

## ⚠️ Dict table customization

Dict tables (`*_dict`, `*_map`) are product-owned lookup data. The `dump-and-reload-migration` tool snapshots them with full `DELETE`+`INSERT`, which will **overwrite any local customizations** on upgrade. 

If you (or downstream users) want to customize dict tables, do NOT edit them directly—instead:
- Create parallel override/extension tables
- Load product defaults, then merge in your local customizations at runtime
- Keep your changes in a separate, user-owned layer

This pattern lets users upgrade without losing their customizations. TBD: implement this layer.

## TODO — PostgreSQL variants

`0001`/`0002` currently ship **SQLite only** — SQLite is the alpha-default,
turnkey path. A fresh PostgreSQL install is **not yet supported** (the runner
will find no `postgres`/generic variant for these versions and skip them).
Before PG fresh-installs are supported, add:

- `0001_baseline.postgres.sql` — regenerated from the *current* PG schema
  (`server/data/sql/pg_schema.sql` is stale as of the SQLite migration).
- `0002_catalog.postgres.sql` — same catalog, with SQLite integer booleans
  (`0`/`1`) converted to PG `false`/`true` for boolean-typed columns.

Existing PostgreSQL deployments are unaffected — they adopt at head like any
other pre-migration database.
