# Git Workflow Reference

A practical guide for a safe, deliberate commit routine — especially for code
that hasn't been fully tested yet.

## The key reframe

A **commit is already safe**. It's a local, private snapshot — nothing leaves
your machine, and anything committed can be recovered. The real risks are:

1. Putting untested commits **on `main`** (your "known-good" line of history), and
2. **Pushing** untested code to a remote (where others — or future-you — treat it as real).

So the safety tools aren't alternatives to `git add` / `git commit` — they're
about **isolation** (branches) and **deliberateness** (what you stage, when you push).

---

## Tool 1: Branches — the big one

The real answer to "code that hasn't been completely tested." Do the work on a
branch; only merge into `main` once it's tested.

```bash
git switch -c feature/notification-suppression   # create + switch to a branch
# ... edit, commit freely, as messily as you like ...
git switch main                                  # main is untouched & clean
git merge feature/notification-suppression       # bring it in once it's verified
```

`main` stays a clean, tested history. Half-baked work lives on the branch, where
breaking things costs nothing. If the experiment fails, delete the branch
(`git branch -D feature/...`) and `main` never saw it.

---

## Tool 2: Stage deliberately instead of `git add -A`

`git add -A` stages **everything** — including files you didn't mean to commit
(debug scratch files, secrets, unrelated edits). Safer options:

```bash
git add path/to/file.js          # stage specific files you actually reviewed
git add -p                        # interactively pick hunks ("patch mode")
git status                        # see what's staged vs not before committing
git diff --staged                # review exactly what you're about to commit
```

`git add -p` is the habit-changer: it walks you through each change chunk and
asks `Stage this hunk? [y/n/...]`. You end up reviewing your own diff every
commit, which catches mistakes.

---

## Tool 3: Commit often locally, clean up later

Commits are cheap and private, so commit frequently as checkpoints — even messy
"WIP" commits. Tidy before merging/pushing:

```bash
git commit -m "WIP: half-done suppression gate"   # checkpoint
git commit --amend                                # fold new changes into the last commit / fix its message
```

Small frequent commits give you lots of restore points, and `main` never has to
see the mess.

---

## Tool 4: `git stash` — shelve work without committing

When you need a clean tree right now (e.g. to switch branches or pull) but aren't
ready to commit:

```bash
git stash            # set aside all uncommitted changes, tree goes clean
git stash pop        # bring them back
git stash list       # see what you've stashed
```

---

## Tool 5: Mark untested commits in the message

A convention, not a command, but useful: prefix in-progress commits so you (and
tooling) can tell them apart.

```bash
git commit -m "WIP: ..."        # work-in-progress, not verified
git commit -m "feat: ..."       # done & tested
```

---

## The recovery net (so you stop fearing mistakes)

```bash
git restore <file>           # discard unstaged changes to a file
git restore --staged <file>  # unstage (keep the edits)
git reset --soft HEAD~1      # undo last commit, KEEP changes staged
git reflog                   # history of where HEAD has been — recover "lost" commits
```

`git reflog` is the ultimate safety net: even a bad `reset` is usually undoable
because Git remembers every position HEAD held for ~90 days.

---

## A concrete routine (solo dev)

1. **Never work directly on `main`.** `git switch -c feature/<thing>` at the start
   of each piece of work.
2. While building, **commit often** with `git add -p` (review) →
   `git commit -m "WIP: ..."`. Cheap checkpoints.
3. When the feature is **tested and working**, optionally tidy (`--amend` or
   squash), then:
   ```bash
   git switch main
   git merge feature/<thing>
   ```
4. Push `main` only when you actually want it backed up/shared.
5. Tag known-good points so you can always get back to a solid state:
   ```bash
   git tag -a v0.3 -m "Working: watches + alerts"
   ```

A `.gitignore` keeps `git add -A` from accidentally pulling in runtime junk
(PID files, build output, secrets). Keep it current.

---

## Quick reference

| Goal | Command |
|---|---|
| Start isolated work | `git switch -c feature/<thing>` |
| Review before staging | `git add -p` / `git diff --staged` |
| Checkpoint progress | `git commit -m "WIP: ..."` |
| Fix the last commit | `git commit --amend` |
| Shelve changes | `git stash` / `git stash pop` |
| Undo last commit (keep work) | `git reset --soft HEAD~1` |
| Discard file edits | `git restore <file>` |
| Recover "lost" commits | `git reflog` |
| Merge tested work | `git switch main && git merge feature/<thing>` |
| Mark a good release | `git tag -a v0.3 -m "..."` |
