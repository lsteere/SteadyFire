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

## Epochs — why the numbers jump

The stream is **consolidated** at intervals: the accumulated files are replaced
by a fresh baseline + seed, so the file count resets instead of growing forever.
Each consolidation opens a new **epoch**, and the epoch is encoded in the version
integer (see [`shared/SchemaVersion.js`](../../../shared/SchemaVersion.js)):

```
version = epoch * 1000 + seq          2001 displays as "v2.1"
```

Epoch 1 is the historical bare range 1–999, so the old `v33` is `v1.33`. The
1000–1999 band is never minted — a one-time artifact of adopting the scheme
mid-stream, and cheaper than renumbering a live ledger.

The epoch rides *inside* the integer because `schema_migrations.version` is an
integer primary key and every guard in the runner is an integer comparison over
it. Encoding keeps all of them working untouched, and keeps a new epoch's file
numbers from colliding with already-applied rows — resetting files to `0001`
each epoch means version 1 is applied with one checksum and shipped with
another, which the immutability guard correctly rejects as tampering.

## Rules

- **Immutable once applied.** Never edit a migration that has shipped/applied —
  the runner stores a checksum and hard-fails on drift. Ship changes as a new
  higher-numbered migration.
- **Forward-only.** No down scripts. For SQLite the pre-migration file backup
  (`auto.db.bak-vN-<ts>`) is the rollback. The runner keeps the newest 3 backups
  and prunes older ones so they don't accumulate. A server restarting into the
  same failing migration does not back up an unchanged database again.
- **schema_migrations** (the ledger) is owned by the runner — do not define it
  in a migration.
- An existing pre-migration database is **adopted at head**: on first run every
  migration here is stamped as applied *without executing its SQL*.

## Consolidating (closing an epoch)

```
node server/tools/consolidate-migrations.mjs --check-live
```

Generates `<N>001_baseline` + `<N>002_seed` for the next epoch, verifies them,
and moves the epoch's own migrations to `closed/`.

**The source is the stream, not the live database.** The tool builds a scratch
database by applying the *current* stream to an empty file and reads the new
baseline and seed out of that. This matters: the scratch database is by
construction exactly what a fresh install receives, so it contains no user data
at all, and the Bucket 1/2/3 filtering that made the first squash delicate
cannot arise — every non-empty table in it is shipped data by definition.
Generating from the live DB would put that judgement call back, and with it the
risk of shipping somebody's house to every install. (`--check-live` diffs the
stream against the live DB and *reports* drift — the tell for a change made by
hand instead of by a migration. It never adopts it.)

Nothing lands in the repo until the output is proven to rebuild the scratch
database exactly: schema compared over `sqlite_master`, every table compared by
content hash, applied the way Migrator applies it (foreign keys ON, one
transaction per file). A fresh install cannot pass there and fail on a real box.

### What consolidation does to an existing database

The baseline carries a marker naming what it reproduces:

```sql
-- @supersedes 33
```

| Ledger state | Runner does |
|---|---|
| Empty (fresh install) | **Runs** it — that's what it's for |
| At or past v33 | **Records** it, executes nothing |
| Below v33, inside an epoch still carried | **Runs** the files it lacks from `closed/`, then records it |
| Below all of those | **Refuses to boot**, names the release to install first |

Adoption is *earned*. The first squash was made to work by hand-emptying
`schema_migrations` so the pre-migration adopt-at-head path would fire — which
accepts whatever schema happens to be there without checking. Requiring the
ledger to prove it reached the superseded version is the whole difference.

The rule is one function, `planMigrations()` in `Migrator.js`, asked by the
server at boot and by `deploy/SchemaCheck.js` before an update stops anything.

### closed/ — the epochs still carried

A server that skipped the last release before a consolidation still updates in
one step, because the release carries what it lacks:

- **Only the migrations after the epoch's seed.** Its baseline and seed rebuild
  what the epoch before ended with, so the first file kept follows on from there
  and the two big files are deleted.
- **A folder of their own**, never beside the live files: a fresh install would
  replay them and then run the new baseline against the tables it just built.
  Everything that lists this directory matches file names, so nothing sees them.
- **Run by "above the database's head"**, never "missing from its ledger": a
  database first installed in a later epoch lacks every one of them and must not
  run any.
- `epochs.json` lists each epoch's files with their sha256. A missing or changed
  file stops a database that needs it, `make-release.sh` and the next
  consolidation; one that is up to date still starts.

The tool writes nothing until a database from **every** version of the epoch has
come out of the real `Migrator` identical to a fresh install.

Every epoch from 5 on is carried. Dropping one brings back a required stop, which
the app's **Update now** cannot take: name its last release in
`EPOCH_FINAL_RELEASE` (`shared/SchemaVersion.js`) in the same change. The epochs
before 5 are gone, so anything older than v0.7.0-alpha goes through that release.

★ **Code that puts old data right at boot stays as long as its epoch is carried.**
A server can go from the oldest carried version straight to this one, without ever
starting a release in between. Better: put the data right in a migration.

## What's seeded (three buckets)

- **Bucket 1 — product catalog** (`*_dict`): developer-curated
  lookup data loaded into memory at startup. Ships as product data.
  *Not* in this bucket: YoLink's device definitions, which are adapter-private
  and version-locked to `YoLinkCatalog.js`, so they ship as committed JSON
  (`server/data/yolink/types/<Type>.json`) instead of catalog tables.
- **Bucket 2 — user/runtime data** (nodes, routines, watches, groups, human
  users, …): starts empty on a fresh install; migrations never seed or mutate it.
- **Bucket 3 — system-default rows in shared tables**: seeded `INSERT OR IGNORE`
  on fixed IDs, so a box that already carries a row keeps its own edits. System
  alerts and their actions (`alert_.system_key` is a code contract for
  `Notification.triggerSystem()`), the three default modes, the authz policy
  tables, the `ai-agent` service account, and the retention policy rows.

The bucket names still describe the data, but consolidation no longer needs you
to classify anything — see above.

**Install-stamped columns are omitted, never dumped.** A non-key column whose
DEFAULT is an expression (`created_at`, `last_seen_at`) exists so the value
stamps when the row is created. Dumping it hard-codes the moment the generator
ran, so every install claims its rows were created then; NULLing it is worse,
because those columns are NOT NULL and `INSERT OR IGNORE` then drops the row with
no error. `stampedColumns()` in `migrationLib.mjs` decides this from the schema
rather than a maintained list — note that SQLite reports
`DEFAULT (strftime(…))` with the parens stripped, which is how a paren-based
check misses it.

## Authoring a migration

**Schema changes (DDL)** — the everyday case:
```
node server/tools/new-migration.mjs add-node-battery-column
#   ALTER TABLE node ADD COLUMN battery integer;
# restart → applied in a transaction, recorded, shipped
```
DDL + a backfill may share one migration (it's atomic).

**Targeted data edit** (toggle a `suppress_` flag, fix one value): same tool.
For surgical row-level deltas use `diff-migration.mjs`.

**Bulk snapshot** of curated Bucket-1 tables, after adding a device type and
curating its rows:
```
node server/tools/dump-and-reload-migration.mjs new-device-types \
     endpoint_type_dict endpoint_type_cluster_dict
```
Full `DELETE`+`INSERT` with all columns, so curated columns (`suppress_*`,
precision, `system_name`) survive. Brute force — prefer `diff-migration` for a
handful of rows.

Caveats:
- **Never edit the baseline** to reflect a schema change — it's frozen (the
  checksum guard rejects edits). New schema = a new numbered migration.
- **SQLite `ALTER TABLE` is limited** to `ADD COLUMN` / `RENAME COLUMN` /
  `RENAME TABLE` / `DROP COLUMN`. To change a column type or constraint, do the
  table-rebuild dance (create new → `INSERT … SELECT` → drop old → rename).
- Keep dialect-specific DDL in `.sqlite.sql`; `--generic` only for genuinely
  neutral statements.
- `new-migration` mints within the **current** epoch and refuses at seq 999.
  Opening an epoch is `consolidate-migrations`' job, never a side effect of
  scaffolding.

## Current migrations

| Version | File | Purpose |
|---|---|---|
| v6.1 | `6001_baseline.sqlite.sql` | Full schema for a fresh SQLite install (74 tables). |
| v6.2 | `6002_seed.sqlite.sql` | Shipped catalog + system defaults (32 tables, 9,233 rows). |

⚠ v2.3/v2.4 and v3.3 are the same lesson twice: the live box can hold curated
catalog rows that no migration carries, and a fresh install silently goes
without them. `docs/release-process.md` Step 2 now runs `diff-migration.mjs
--check` before every release, and it ran clean before this consolidation, so
epoch 6 needed no capture.

### Epoch history

- **Epoch 1** — `0001`–`0033`. Began as a hand-built stream, itself squashed once
  from an earlier 33-file stream (commit `bb78f9c`) by a manual, scripted
  procedure. Closed at v1.33.
- **Epoch 2** — opened by `consolidate-migrations.mjs`, the first consolidation
  the runner performs rather than a human. Existing box adopted at head, no SQL
  executed, data verified untouched. Closed at v2.96; **v0.2.3-alpha** is the
  last release carrying it, and the stepping stone for any older epoch-2 box.
- **Epoch 3** — opened 2026-09-16 (104 files → 2). Verified on a copy of the
  live DB and on a simulated 0.2.3-alpha install: both adopt v3.1/v3.2 with no
  SQL executed, then apply v3.3. Closed at v3.83; **v0.6.0-alpha** is the last
  release carrying it, and the stepping stone for any older epoch-3 box.
- **Epoch 4** — opened 2026-10-26 (93 files → 2, `.postgres.sql` variants
  included). A copy of the live DB adopts v4.1/v4.2 with no SQL executed and
  every row count unchanged. First ships in **v0.6.1-alpha**. Closed at v4.14;
  **v0.7.0-alpha** is the last release carrying it, and the only required stop
  left: nothing else moves a server off matterjs-server.
- **Epoch 5** — opened 2026-11-08, first in **v0.7.1-alpha**. Closed at v5.57.
  The first epoch whose migrations are carried in `closed/`, so a database from
  v4.14 on crosses it in one update.
- **Epoch 6** — opened 2026-12-27 (59 files → 2, `.postgres.sql` variants
  included). A database from each of v4.14 … v5.57 came out identical to a fresh
  install, and a copy of the live DB adopted v6.1/v6.2 with no SQL executed and
  every row unchanged. First ships in **v0.21.1**.

Every squash fixed the same rot: a fresh install building a months-old schema
and then mutating it dozens of times to catch up. Epoch 1 ended with the stream
creating 62 tables and then dropping 6 of them; the epoch-2 baseline just builds
the 56 that survive.

## ⚠️ Dict table customization

Dict tables (`*_dict`, `*_map`) are product-owned lookup data. The
`dump-and-reload-migration` tool snapshots them with full `DELETE`+`INSERT`,
which will **overwrite any local customizations** on upgrade.

If you (or downstream users) want to customize dict tables, do NOT edit them
directly — instead create parallel override/extension tables, load product
defaults and merge local customizations at runtime, keeping changes in a
separate user-owned layer. TBD: implement this layer.

## Known gaps

### PostgreSQL is not supported during alpha

The whole stream ships **SQLite only** — a deliberate alpha decision. Every
initial install is SQLite; anyone wanting a different backend gets a migration
path later.

A PostgreSQL server does **not** start today: the runner finds no `postgres` or
generic variant for the baseline and refuses to boot, naming the file it does
ship (`Migrator._refuseWithoutBaseline`). Consolidation keeps reviving PG cheap
— it needs one translated `<N>001_baseline.postgres.sql` per epoch, not a
dialect-parallel stream. The runtime SQL is kept portable, and the PostgreSQL
adapter returns int8/numeric as numbers so code written against SQLite reads
the same values.
