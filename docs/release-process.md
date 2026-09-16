# How to cut a release

A plain-English walkthrough. Follow it top to bottom. Every step exists because
skipping it cost us something once.

**What this produces:** three files in `releases/<version>/` —

| Asset | What it is |
|---|---|
| `auto-<version>.tar.gz` | the release itself: server, shared, **pre-built** client, deploy scripts |
| `install.sh` | standalone installer (`deploy/_lib.sh` inlined) — testers download this one file |
| `CHANGELOG-<version>.md` | one bullet per commit since the last tag |

`releases/` is gitignored. The assets are **not** in git; they live only on
GitHub as release attachments. That matters — see Step 10.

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

---

## Step 1 — Start clean

```bash
cd ~/auto
git switch main
git status            # must be empty; commit or stash anything in progress
npm test              # must be green
```

A dirty tree is not fatal (the archive ignores it), but it makes the release
hard to reason about afterwards: you can no longer tell what you tested.

---

## Step 2 — Pick the version number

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

## Step 3 — Bump the version in both packages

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
we make them ourselves, in Step 4, with our own message.

---

## Step 4 — Commit the bump, on `main`

```bash
git add server/package.json server/package-lock.json \
        client/package.json client/package-lock.json
git commit -m "Release v0.2.0-alpha"
```

Keep this commit to the version bump alone. `changelog.sh` filters out subjects
starting with `Release v`, so anything else you smuggle in here vanishes from
the changelog.

---

## Step 5 — Tag it

```bash
git tag -a v0.2.0-alpha -m "SteadyFire v0.2.0-alpha"
git describe --tags     # should print the tag exactly
```

Annotated (`-a`), not lightweight: `changelog.sh` finds the previous release
with `git describe --tags`, and the tag date is part of the record.

---

## Step 6 — Build the assets

```bash
deploy/make-release.sh v0.2.0-alpha
```

It stages the archive, **runs the test suite against the staged copy**, builds
the client with `npm ci && npm run build`, strips the client source down to
`dist/`, runs the manifest checks, then writes the three assets. Two or three
minutes, mostly the client build.

### If the test gate fails here and `npm test` was green

The suite runs against the *archive*, so a test may only import files the
archive contains. A test whose subject is `export-ignore`d in `.gitattributes`
fails on the import — that is what `test/migrationLib.test.js` did the day
0.2.0-alpha was cut, because `server/tools/` does not ship. The fix is to
exclude the test alongside its subject, not to weaken the gate.

Anything you fix here has to go **in front of the tag**:

```bash
git tag -d v0.2.0-alpha
git reset HEAD~1                     # un-commit the bump, keep the edits
# ... fix, and commit the fix on its own ...
# ... then redo Step 4 and Step 5 ...
rm -rf releases/0.2.0-alpha          # never publish a half-built directory
deploy/make-release.sh v0.2.0-alpha
```

Nothing is pushed yet, so rewriting costs nothing.

---

## Step 7 — Read the changelog

```bash
less releases/0.2.0-alpha/CHANGELOG-0.2.0-alpha.md
```

It is generated from commit subjects, oldest first, one bullet each. Edit it
freely — it is a build artifact, not tracked, and nothing regenerates it behind
you. Worth doing: drop pure-noise bullets, and check the top line spans the
range you expect (previous tag → this tag).

Sanity-check the tarball while you're here:

```bash
tar -tzf releases/0.2.0-alpha/auto-0.2.0-alpha.tar.gz \
    | grep -E 'client/dist/index.html|migrations/.*baseline'
```

Both must be present. No `dist` means testers get a blank page; no baseline
means a fresh install boots an empty database.

---

## Step 8 — Verify the artifact actually installs

Do not skip this. It is the only step that tests what a stranger receives, and
it comes **before** the push: once the release is published it is `latest`, and
the README install command hands it to anyone who asks. Nothing here needs the
release published — it installs from the local tarball.

Install to a scratch prefix with the ports moved, so it cannot collide with the
running dev server:

```bash
sudo env "PATH=$PATH" bash releases/0.2.0-alpha/install.sh \
     --tarball releases/0.2.0-alpha/auto-0.2.0-alpha.tar.gz \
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

That last one is the real proof — it is the fresh-user experience, and nothing
else exercises it.

### If this release closes a schema epoch — also test the upgrade

A fresh install is the half of a consolidation that is *not* in doubt. The risk
is an existing box crossing into the new epoch. Install the **previous** release
(the old epoch's last) into a second scratch prefix, boot it once so its
database reaches the old head, then update it to this one with the **installed**
copy's `update.sh` — that is the script a real box would run:

```bash
sudo env "PATH=$PATH" bash /tmp/rf-upgrade/current/deploy/update.sh \
     --tarball releases/<new>/auto-<new>.tar.gz --prefix /tmp/rf-upgrade --no-restart
```

Boot it and read the log. You want `Adopted v<N>.1 … no SQL executed` and the
new head. **`Applied v<N>.1` means stop** — a baseline ran against a populated
database.

Anything that fails in this step is fixed **in front of the tag** — same
recovery as Step 6.

---

## Step 9 — Push

```bash
git push origin main v0.2.0-alpha
```

This works from the Pi. Everything up to here was local and reversible; this is
the point of no return.

---

## Step 10 — Publish the GitHub release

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
  releases/0.2.0-alpha/auto-0.2.0-alpha.tar.gz \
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

## Step 11 — If history gets rewritten afterwards

**★ Release assets are not touched by a `git filter-repo` or a force-push.**
They are blobs on GitHub, attached to a tag that may no longer point where it
did. Rewrite history and the tarball keeps shipping the *old* code — which once
meant shipping a tarball that predated the AGPL §13 source link, a compliance
gap rather than a cosmetic one.

After any rewrite: move the tag, re-run Step 6, and **replace the uploaded
assets**. Force-pushing looks like it finished the job. It did not.

---

## Quick reference

```bash
git switch main && git status && npm test           # 1
(cd server && npm version --no-git-tag-version X)   # 3
(cd client && npm version --no-git-tag-version X)
git commit -am "Release vX"                         # 4
git tag -a vX -m "SteadyFire vX"                     # 5
deploy/make-release.sh vX                           # 6
# install the tarball to a scratch prefix           # 8  BEFORE the push
git push origin main vX                             # 9
gh release create vX ... (works on the Pi)          # 10
```
