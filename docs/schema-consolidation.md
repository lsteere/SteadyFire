# How to consolidate the schema (close an epoch)

A plain-English walkthrough. Follow it top to bottom; every step exists because
skipping it cost us something.

**What this does:** replaces the pile of migration files with a fresh baseline +
seed, so the count resets to two or three instead of growing forever. The last
one took 33 files down to 2.

**What "epoch" means:** each consolidation opens a new generation. The version
number carries it — `2001` displays as **v2.1** ("epoch 2, migration 1"). The old
bare numbers 1–999 are epoch 1, so the old v33 reads as v1.33.

**When to do it:** when the file count gets annoying, or at a minor release
boundary. There is no wrong time — it is safe and repeatable now. It is *not*
something to do mid-feature, because it rewrites the whole stream.

---

## Step 0 — Understand the one rule

After consolidation, a database can only move forward if it had already reached
the last version of the previous epoch.

- Your live box, fully migrated → fine, it adopts the new files instantly.
- A fresh install → fine, it runs them.
- A box stuck partway through the old epoch → **refused at boot**, told to
  install an older release first.

That's normal and it's what every project does (GitLab, Django, Flyway). Just
know it before you start.

---

## Step 1 — Start clean

```bash
cd ~/auto
git status                 # commit or stash anything in progress
npm test                   # must be green before you touch anything
```

Note where the schema is now — you'll compare against it later:

```bash
node -e "const{DatabaseSync}=require('node:sqlite');
const d=new DatabaseSync('server/data/auto.db',{readOnly:true});
console.log('head:',d.prepare('SELECT MAX(version) v FROM schema_migrations').get().v);"
```

---

## Step 2 — ⚠ Capture curated edits FIRST (the step that gets missed)

**Read this even if you're in a hurry. This is the one that bit us.**

Consolidation regenerates everything from **the migration stream**, not from your
live database. That's deliberate — it's what keeps your personal data out of the
shipped seed. But it has one consequence:

> Anything you changed by hand in the live database, and never wrote as a
> migration, **does not survive consolidation.** It vanishes from what ships.

The last consolidation lost 19 curated catalog rows this way — door-lock
settings, sensor icons, a temperature precision, several suppress flags — plus a
security capability change. They had to be recovered afterwards as v2.3 and v2.4.

### 2a. Build what a fresh install would actually get

```bash
mkdir -p /tmp/consolidate && rm -f /tmp/consolidate/fresh.db
node --input-type=module -e "
import fs from 'node:fs'; import {DatabaseSync} from 'node:sqlite';
import {resolveMigrationFiles} from './server/classes/storage/Migrator.js';
const D='server/data/migrations/', d=new DatabaseSync('/tmp/consolidate/fresh.db');
d.exec('PRAGMA foreign_keys = ON');
for (const {file} of resolveMigrationFiles(D, 'sqlite')) {
  d.exec('BEGIN'); d.exec(fs.readFileSync(D+file, 'utf8')); d.exec('COMMIT');
} d.close(); console.log('built');"
```

`resolveMigrationFiles` is the Migrator's own file selection. Running every
`*.sql` in the directory instead hands the `.postgres.sql` variants to SQLite.

### 2b. Ask what your live box has that it doesn't

```bash
node server/tools/diff-migration.mjs --check \
     --db server/data/auto.db --backup /tmp/consolidate/fresh.db
```

- **"No changes found."** → good, go to Step 3.
- **A list of UPDATE/INSERT/DELETE statements** → those are your uncaptured
  edits. Write them into a migration by dropping `--check` and naming it:

  ```bash
  node server/tools/diff-migration.mjs \
       --db server/data/auto.db --backup /tmp/consolidate/fresh.db \
       capture-curated-catalog
  ```

  Then **repeat 2a and 2b** until it says "No changes found."

### 2c. Check the system tables too

`diff-migration` only covers the product catalog. These tables also ship rows,
and they need eyeballing because *you* also write to some of them:

`alert_`, `alert_action`, `authz_command`, `authz_role`, `authz_role_grant`,
`mode`, `retention_policy`, `user_account`

```bash
node -e "
const {DatabaseSync}=require('node:sqlite');
const live=new DatabaseSync('server/data/auto.db',{readOnly:true});
const ship=new DatabaseSync('/tmp/consolidate/fresh.db',{readOnly:true});
for(const t of ['alert_','alert_action','authz_command','authz_role','authz_role_grant','mode','retention_policy','user_account']){
  const pk=live.prepare('PRAGMA table_info('+JSON.stringify(t)+')').all().filter(c=>c.pk).map(c=>c.name);
  const key=r=>pk.map(c=>r[c]).join('|');
  const L=new Map(live.prepare('SELECT * FROM '+JSON.stringify(t)).all().map(r=>[key(r),r]));
  const S=new Map(ship.prepare('SELECT * FROM '+JSON.stringify(t)).all().map(r=>[key(r),r]));
  const d=[...S.keys()].filter(k=>L.has(k)&&JSON.stringify(L.get(k))!==JSON.stringify(S.get(k)));
  if(!d.length){console.log(t.padEnd(17),'clean');continue;}
  console.log(t.padEnd(17),d.length+' differ:');
  for(const k of d){const a=S.get(k),b=L.get(k);
    console.log('   ',k,'→',Object.keys(a).filter(c=>String(a[c])!==String(b[c]))
      .map(c=>c+': '+JSON.stringify(a[c])+' -> '+JSON.stringify(b[c])).join(', '));}
}"
```

**Judgement call, and it is yours:**

- `authz_*` and `retention_policy` are wholly product-owned. Any difference is a
  product change that never got written down → **capture it** in a migration.
- `alert_`, `mode`, `user_account` are shared — the system seeds some rows, you
  edit and add others. A difference here might be *your personal preference*, not
  a product change. **Ask yourself whether every future install should get it.**
  If yes, write a migration; if no, leave it alone.
- Differences in `created_at` / `last_seen_at` are **normal and expected** — those
  stamp themselves at install time. Ignore them.

**Known intentional divergences** — these will show up every time. They are
*not* drift, and capturing them would be wrong:

| Table | Difference | Why it's intentional |
|---|---|---|
| `alert_` | `Critical Device Offline` and `Border Router Unreachable` are urgent + emergency in the seed, normal + non-emergency on the live box | Decided 2026-08-02: new installs should get the loud defaults; the live box is one person's preference. `INSERT OR IGNORE` means the live box keeps its own. |
| any | `created_at`, `last_seen_at` differ | They stamp at install by design. |

Anything you decide to keep gets its own migration:

```bash
node server/tools/new-migration.mjs capture-curated-authz --generic
# edit the file, write the UPDATE statements, save
```

---

## Step 3 — Run the consolidation

```bash
node server/tools/consolidate-migrations.mjs --check-live
```

It will:
1. Build a fresh install from the current stream (in a temp folder).
2. Compare that against your live database's *schema* and report any drift.
3. Generate the new baseline + seed.
4. **Verify** they rebuild the stream exactly — schema and every table's contents.
5. Write them, and delete the superseded files.

Nothing is written until step 4 passes. If it fails, nothing changed; read the
error and fix the cause.

`--check-live` is optional but always worth it: it catches schema changes made by
hand instead of by a migration.

---

## Step 4 — Prove the live box will survive

Do not skip this. It runs the real migration code against a **copy**, so it
cannot hurt anything:

```bash
cp server/data/auto.db /tmp/consolidate/live-copy.db
node -e "
const {Database}=await import('./server/classes/storage/SQLite.js');
const {Migrator}=await import('./server/classes/storage/Migrator.js');
const App={log:()=>{}};
const db=new Database(App,{path:'/tmp/consolidate/live-copy.db'}); await db.connect();
const m=new Migrator(App,db,{appVersion:'dry-run'}); await m.migrate();
console.log('head now:', m.schemaVersionLabel);
console.log('ledger:', (await db.all('SELECT version FROM schema_migrations WHERE version>=2000')).map(r=>r.version).join(','));
" --input-type=module
```

**What you want to see:** log lines saying `Adopted v2.1 … no SQL executed`, and
the head at the new version. "Adopted" means it recognised the work was already
done. If you instead see `Applied v2.1`, stop — something is wrong, because
running a baseline against a populated database is not safe.

---

## Step 5 — Restart and confirm

```bash
npm test                                  # still green
sudo systemctl restart steadyfire-server   # or restart however you run it
journalctl -u steadyfire-server -n 30 -o cat | grep -i -E "migrat|schema"
```

You should see the adopt lines once, then `schema v2.2` (or wherever you landed)
in the startup banner. The Server Config page shows the same number.

---

## Step 6 — Commit

```bash
git add -A server/data/migrations docs
git commit
```

Commit the deletions and the new files **together**, in one commit. Half-applied
in git is the one state nothing knows how to recover from.

---

## Things that will trip you up

**"Cannot upgrade directly … only at v1.20."**
Working as designed. That database is stranded mid-epoch and the files that would
carry it forward are gone. Install an older release, let it migrate to the end of
the old epoch, then upgrade. For a dev box it's usually faster to start fresh.

**"Migration vN was modified after it was applied."**
Someone edited a migration that already ran. Migrations are frozen once applied —
never edit, always add a new one.

**Something references a migration by filename.**
Anything naming `0001_baseline.sqlite.sql` breaks at every consolidation.
`make-release.sh` did exactly this; it now matches `*_baseline.sqlite.sql`. If
you add a check, match the shape, never the number.

**Timestamps look wrong on a fresh install.**
Columns like `created_at` must be *omitted* from the seed so they stamp at
install. The tool works this out from the schema. If you ever hand-edit a seed,
don't add them back — and don't set them to NULL either, which silently drops the
whole row.

**Don't hand-edit the live database.**
Every hand edit is something Step 2 has to rescue later. Use
`new-migration.mjs` / `diff-migration.mjs` and it never becomes a problem.

---

## Quick reference

| Command | What it's for |
|---|---|
| `new-migration.mjs <slug>` | Blank migration to hand-write |
| `diff-migration.mjs --check --db … --backup …` | What's on live that isn't in the stream |
| `dump-and-reload-migration.mjs <slug> <tables>` | Snapshot whole catalog tables |
| `consolidate-migrations.mjs --check-live` | Close the epoch |

Details and the reasoning behind the design:
[`server/data/migrations/README.md`](../server/data/migrations/README.md).
