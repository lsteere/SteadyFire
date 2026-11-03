# How to cut a release

A plain-English walkthrough. Follow it top to bottom. Every step exists because
skipping it cost us something once.

**What this produces:** three files in `releases/<version>/` —

| Asset | What it is |
|---|---|
| `steadyfire-<version>.tar.gz` | the release itself: server, shared, **pre-built** client, deploy scripts |
| `install.sh` | standalone installer (`deploy/_lib.sh` inlined) — testers download this one file |
| `CHANGELOG-<version>.md` | one bullet per commit since the last tag |

`releases/` is gitignored. The assets are **not** in git; they live only on
GitHub as release attachments. That matters — see Step 11.

---

## Step 0 — Know the two rules

**Rule 1: the tag is what ships.** `make-release.sh` packages a `git archive`
of the ref you name, not your working tree. An uncommitted fix cannot make a
release pass, and a fix committed *after* the tag is not in the tarball.

**Rule 2: don't consolidate the schema in the same release.** Closing a schema
epoch (`docs/schema-consolidation.md`) rewrites the whole migration stream and
changes which old installs can upgrade. Do it in its own release, not this one.

**The release comes first, then the consolidation.** A box partway through the
old epoch can only cross into the new one through a release that still ships
the *whole* old stream — and `update.sh` always jumps to `latest`. So: cut and
publish the final release of the old epoch, get any existing installs onto it,
*then* consolidate and ship the new epoch as the next minor (epoch N ⇔ `0.N.x`).
Consolidate first and there is no stepping stone to point anyone at.

**Rule 3: a step that sets up the machine goes in `converge_host`** (`deploy/_lib.sh`),
never inline in `update.sh`. The updater that installs a release is the one
already installed, so a step added to `update.sh` never runs on the update that
ships it, and an old updater writes its own, older version of the rest (0.5.5's
put back its own sudoers rule). `converge_host` is also run by the new release's
`Verify.js` whenever the list that ran came from another release, which on an
ordinary update it did. So a new step reaches a box only at the END of the update
that ships it, after the server has restarted.

---

## Step 1 — Start clean

```bash
cd ~/auto
git switch main
git status            # must be empty; commit or stash anything in progress
npm test              # must be green
(cd server && npm audit --omit=dev --audit-level=high)   # must be clean
(cd client && npm audit --omit=dev --audit-level=high)   # must be clean
```

The audit runs again in Step 7 and refuses the release, but by then the tag
exists — a fix found here costs a commit, a fix found there costs a re-tag.
An install never updates a package on its own (it installs exactly the
shipped lockfile), so a vulnerable version stays on every house until a
release moves it.

A dirty tree is not fatal (the archive ignores it), but it makes the release
hard to reason about afterwards: you can no longer tell what you tested.

---

## Step 2 — Capture catalog edits made on the live box

**This is the step that shipped 0.2.3-alpha without 142 curated catalog rows.**
It was intended as a pre-tag guard from the day the Device Catalog editor was
built, but was only ever written into the consolidation runbook.

The catalog editor writes to the **live database only**. A release installs
whatever the **migration files** build — so every icon, suppress flag and
mapping you set in the editor is missing from a fresh install until it has been
written down as a migration. Nothing else notices: the live box looks right,
and every test passes.

Build what a fresh install would get, then compare the live box against it:

```bash
S=$(mktemp -d)
node --input-type=module -e "
import fs from 'node:fs'; import {DatabaseSync} from 'node:sqlite';
import {resolveMigrationFiles} from './server/classes/storage/Migrator.js';
const D='server/data/migrations/', d=new DatabaseSync('$S/fresh.db');
d.exec('PRAGMA foreign_keys = ON');
for (const {file} of resolveMigrationFiles(D, 'sqlite')) {
  d.exec('BEGIN'); d.exec(fs.readFileSync(D+file, 'utf8')); d.exec('COMMIT');
} d.close();"

node server/tools/diff-migration.mjs --check --db server/data/auto.db --backup $S/fresh.db
```

(`resolveMigrationFiles` is the Migrator's own file selection. Running every
`*.sql` in the directory instead hands the `.postgres.sql` variants to SQLite.)

- **"No changes found."** → go on.
- **A list of statements** → drop `--check`, add a name, and it writes the
  migration:

  ```bash
  node server/tools/diff-migration.mjs --db server/data/auto.db \
       --backup $S/fresh.db capture-curated-catalog
  ```

  Read it, commit it on its own, restart the server (it is a no-op on the live
  box, which already has the values), and repeat the check until it is clean.

`diff-migration` covers the catalog tables only — Step 2c covers the rest.

It is **not** part of `make-release.sh`, deliberately: that packages a committed
ref, and a migration generated mid-build would not be in it.

---

## Step 2c — Check the system tables against a fresh install

Authz, retention policy, modes and the system routines ship as seed rows too,
and none of them are catalog tables, so Step 2 never looks at them. Same
`fresh.db`:

```bash
node server/tools/diff-system.mjs --fresh $S/fresh.db
```

Every table a fresh install seeds outside the catalog is checked, in both
directions:

- **`FAIL`** — stop and fix before tagging:
  - a difference in a product-owned table (`authz_*`, `retention_policy`) — a
    product change never written down. Capture it:
    `node server/tools/new-migration.mjs capture-<what> --generic`, write the
    statements, commit it on its own.
  - a **system routine** (or one of its steps) on the live box that no migration
    ships, or one a migration ships that the live box lacks.
  - a seeded table the tool does not know — classify it in `_TABLES` in the
    tool first.
- **`REVIEW`** — a changed value in a row the system seeds and you edit (a
  system routine's channels, volume or wording; a mode). Usually your own
  preference, which every other install should not inherit. Capture only what
  you decide should be the default everywhere. Never capture a real device cid
  (e.g. `annunciator_cid: "Local.host…"`) — installs ship `@speaker`.

Your own routines, auto-derived descriptions (leading `·`) and `created_at`-style
stamps are skipped by rule and never appear.

---

## Step 2b — Pin matterjs-server to what the dev Pi runs

**Rule: a release pins the matterjs-server version running on the dev Pi.**
That version is the only one that has actually been tested against this
code. `"matterjsServer"` in `server/package.json` is what `install.sh` clones and
what `update.sh` rebuilds every existing install to. Nothing checks that it
matches the dev Pi's version, so the pin can stay behind an upgrade tested here
and ship an old middleware. It can also get ahead and ship one nobody has run.

```bash
D=$(systemctl show -p WorkingDirectory --value matterjs-server)
git -C "$D" describe --tags --exact-match                   # running
node -p "require('./server/package.json').matterjsServer"   # pinned
git -C "$D" status --porcelain | grep -v package-lock.json  # must print nothing
```

- **The two versions match** → go on.
- **They differ** → set `"matterjsServer"` in `server/package.json` to the running
  tag and commit it **on its own**, before Step 4. Don't include it in the
  release commit: `changelog.sh` drops `Release v` subjects, and a middleware
  upgrade is exactly what a tester needs to read about.
- **`describe --exact-match` fails** → the dev Pi runs a branch or commit, not a
  tag. Stop. `converge_matterjs` fetches `refs/tags/<pin>`, so only a tag can
  be pinned. Check out a released tag and test on it first.
- **`status` shows changes** → the dev Pi runs local edits that no install will
  get. Stop until they are gone. (`package-lock.json` changes are just
  `npm install` rewriting the lockfile, and `converge_matterjs` discards them.)

---

## Step 3 — Pick the version number

We ship prereleases: `0.2.0-alpha`, `0.2.1-alpha`, `0.3.0-alpha`, …

Any of those is fine. `isNewerVersion()` in
`server/classes/client/command/_shared.js` implements semver §11 precedence in
full — prerelease identifiers, numeric-before-alphanumeric, and
`1.0.0-alpha < 1.0.0` — so the "update available" badge tracks whatever you pick.

**⚠ The comparator that matters runs on the box being upgraded, not here.**
It is the *installed* server that asks GitHub for the latest tag and decides
whether to light the badge, so a box only ever gets the comparator that shipped
with the version it is running. That version of `isNewerVersion()` parsed
`X.Y.Z` and stopped, reading the `0-alpha` patch field as `NaN`:

```
0.1.0-alpha → 0.2.0-alpha   detected      (minor differs)
0.1.0-alpha → 0.1.1-alpha   NOT detected  (patch is NaN on both sides)
```

The fix shipped in **0.2.0-alpha**. So: a box on `0.1.0-alpha` is only offered
an update when the MINOR changes, and a box on `0.2.0-alpha` or later sees
everything. Nothing to do about it now except know that upgrades *out of*
`0.1.0-alpha` are the one case still bound by the old rule.

---

## Step 4 — Bump the version in both packages

The version lives in **`server/package.json`** — that is the app version the
server logs at boot and reports to the client. The client carries a matching
number by hand. Both lockfiles record it too, and a stale lockfile version does
*not* break `npm ci`, which is exactly why it once drifted unnoticed for months.

Use `npm version` so package and lockfile move together:

```bash
(cd server && npm version --no-git-tag-version 0.2.0-alpha)
(cd client && npm version --no-git-tag-version 0.2.0-alpha)

git diff --stat        # expect exactly 4 files, 1-2 lines each
```

`--no-git-tag-version` is what stops npm from making its own commit and tag —
we make them ourselves, in Step 5, with our own message.

---

## Step 5 — Commit the bump, on `main`

```bash
git add server/package.json server/package-lock.json \
        client/package.json client/package-lock.json
git commit -m "Release v0.2.0-alpha"
```

Keep this commit to the version bump alone. `changelog.sh` filters out subjects
starting with `Release v`, so anything else you smuggle in here vanishes from
the changelog.

---

## Step 6 — Tag it

```bash
git tag -a v0.2.0-alpha -m "SteadyFire v0.2.0-alpha"
git describe --tags     # should print the tag exactly
```

Annotated (`-a`), not lightweight: `changelog.sh` finds the previous release
with `git describe --tags`, and the tag date is part of the record.

---

## Step 7 — Build the assets

```bash
deploy/make-release.sh v0.2.0-alpha
```

It stages the archive, audits the server's and client's production
dependencies (`npm audit --omit=dev --audit-level=high`, against the TAGGED
lockfiles), builds the client with `npm ci && npm run build`, strips the client
source down to `dist/`, runs the manifest checks, then writes the three assets.
Two or three minutes, mostly the client build.

A high or critical advisory — or no answer from the registry — refuses the
release. `--allow-audit` packages anyway; use it only when no fixed version
exists yet, and say so in the release notes.

It does **not** run the tests. They check source, and Step 1 already ran them
on this exact commit; packaging changes no code. `test/` is `export-ignore` and
never ships. (A test gate used to run here against the staged archive. All three
times it refused a release, the cause was a test that could not load inside a
package with no `node_modules` — never a bug in the code.)

### If the build or a manifest check fails

Anything you fix here has to go **in front of the tag**:

```bash
git tag -d v0.2.0-alpha
git reset HEAD~1                     # un-commit the bump, keep the edits
# ... fix, and commit the fix on its own ...
# ... then redo Step 5 and Step 6 ...
rm -rf releases/0.2.0-alpha          # never publish a half-built directory
deploy/make-release.sh v0.2.0-alpha
```

Nothing is pushed yet, so rewriting costs nothing.

---

## Step 8 — Read the changelog

```bash
less releases/0.2.0-alpha/CHANGELOG-0.2.0-alpha.md
```

It is generated from commit subjects, oldest first, one bullet each. Edit it
freely — it is a build artifact, not tracked, and nothing regenerates it behind
you. Worth doing: drop pure-noise bullets, and check the top line spans the
range you expect (previous tag → this tag).

Sanity-check the tarball while you're here:

```bash
tar -tzf releases/0.2.0-alpha/steadyfire-0.2.0-alpha.tar.gz \
    | grep -E 'client/dist/index.html|migrations/.*baseline'
```

Both must be present. No `dist` means testers get a blank page; no baseline
means a fresh install boots an empty database.

---

## Step 9 — Verify the artifact actually installs

Do not skip this. It is the only step that tests what a stranger receives, and
it comes **before** the push: once the release is published it is `latest`, and
the README install command hands it to anyone who asks. Nothing here needs the
release published — it installs from the local tarball.

Install to a scratch prefix with the ports moved, so it cannot collide with the
running dev server:

```bash
sudo env "PATH=$PATH" bash releases/0.2.0-alpha/install.sh \
     --tarball releases/0.2.0-alpha/steadyfire-0.2.0-alpha.tar.gz \
     --prefix /tmp/rf-test --no-systemd --no-matter
```

(`env "PATH=$PATH"` because on the dev box `node` comes from nvm, which is not
on root's PATH. A tester's apt `node` does not need it.)

Then start it by hand against a genuinely empty database and read the boot log
for:

- `server v0.2.0-alpha · schema vN` — both numbers as expected
- the Migrator applying the baseline **for real** (not adopting)
- zero `ERROR` / `FATAL`
- an empty Bucket-2: 0 nodes, 0 routines, 0 services
- `No account yet — first sign-in needs setup code XXXX-XXXX (also in /tmp/rf-test/setup-code)`,
  and `sudo stat -c %a /tmp/rf-test/setup-code` prints `600`

That empty Bucket-2 is the real proof — it is the fresh-user experience, and
nothing else exercises it.

**Then claim the box, after reading Bucket-2** (claiming creates the first
user). Open the scratch server's PWA port in a browser; the sign-in page must
ask for a **setup code**, not a password. Enter a wrong code first — it must be
refused with the setup-code message — then the right one, and set a password.
Expect `First account claimed — setup code retired` in the log and the
`setup-code` file gone. A box nobody can claim is a release nobody can use, and
no test covers this path.

(With `--no-systemd` the installer never starts the server, so its summary
cannot print the code — that is expected here. A real install prints it at the
end; the next tester install is where that is seen.)

### If this release closes a schema epoch — also test the upgrade

A fresh install is the half of a consolidation that is *not* in doubt. The risk
is an existing box crossing into the new epoch. Install the **previous** release
(the old epoch's last) into a second scratch prefix, boot it once so its
database reaches the old head, then update it to this one. Use **this
release's** `deploy/update.sh` (the checkout at the tag), not the installed
copy — only from v0.3.0-alpha does it have `--no-systemd`, and an older copy
exits on the unknown option:

```bash
sudo env "PATH=$PATH" bash deploy/update.sh \
     --tarball releases/<new>/steadyfire-<new>.tar.gz --prefix /tmp/rf-upgrade --no-systemd
```

**⚠ `--no-systemd` is not optional here.** `--prefix` does not confine
`update.sh`: it re-renders the units in `/etc/systemd/system`, rewrites sudoers,
and stops and starts services, all of which belong to the install that owns this
machine. The first run of this step, without the flag, pointed the live
`piper-tts.service` into `/tmp/rf-upgrade` and restarted it.

Boot it and read the log. You want `Adopted v<N>.1 … no SQL executed` and the
new head. **`Applied v<N>.1` means stop** — a baseline ran against a populated
database.

Anything that fails in this step is fixed **in front of the tag** — same
recovery as Step 7.

---

## Step 10 — Push

```bash
git push origin main v0.2.0-alpha
```

This works from the Pi. Everything up to here was local and reversible; this is
the point of no return.

---

## Step 11 — Publish the GitHub release

`gh` runs on the Pi. It is in Debian trixie's own repo — no third-party apt
source — and needs authenticating once:

```bash
sudo apt install gh
gh auth login          # GitHub.com → HTTPS → browser; do the browser half anywhere
gh auth status         # scopes must include `repo`
```

(Installed 2026-08-03. Before that this step said to go find another machine,
which is why the first two releases were published from the web UI.)

```bash
gh release create v0.2.0-alpha \
  releases/0.2.0-alpha/steadyfire-0.2.0-alpha.tar.gz \
  releases/0.2.0-alpha/install.sh \
  --title v0.2.0-alpha \
  --notes-file releases/0.2.0-alpha/CHANGELOG-0.2.0-alpha.md
```

**⚠ Do NOT tick "Set as a pre-release."** GitHub's `releases/latest` means *the
most recent non-prerelease*, and two things read exactly that URL:

- the install command in `README.md` —
  `https://github.com/lsteere/SteadyFire/releases/latest/download/install.sh`
- the update badge, via `getLatestRelease()` in `_shared.js`

Flag the release as a prerelease and both go quiet, with no error anywhere. The
`-alpha` in the version number is how we say "alpha"; the checkbox is not.

Attach the tarball and `install.sh`. The changelog goes in the release *body*
(`--notes-file`), not as an attachment.

---

## Step 12 — If history gets rewritten afterwards

**★ Release assets are not touched by a `git filter-repo` or a force-push.**
They are blobs on GitHub, attached to a tag that may no longer point where it
did. Rewrite history and the tarball keeps shipping the *old* code — which once
meant shipping a tarball that predated the AGPL §13 source link, a compliance
gap rather than a cosmetic one.

After any rewrite: move the tag, re-run Step 7, and **replace the uploaded
assets**. Force-pushing looks like it finished the job. It did not.

---

## Quick reference

```bash
git switch main && git status && npm test           # 1
node server/tools/diff-migration.mjs --check ...    # 2  build fresh.db first
node server/tools/diff-system.mjs --fresh $S/fresh.db  # 2c no FAIL lines
git -C ~/matterjs-server describe --tags --exact-match  # 2b pin == running tag
(cd server && npm version --no-git-tag-version X)   # 4
(cd client && npm version --no-git-tag-version X)
git commit -am "Release vX"                         # 5
git tag -a vX -m "SteadyFire vX"                     # 6
deploy/make-release.sh vX                           # 7
# install the tarball to a scratch prefix           # 9  BEFORE the push; then claim it with the setup code
git push origin main vX                             # 10
gh release create vX ... (works on the Pi)          # 11
```
