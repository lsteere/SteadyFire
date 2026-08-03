# Privileged accounts

Two roles cannot be reached through the app, on purpose. This is the record of
why, and the escape hatch for each.

## The ladder

`authz_role.tier` — 1 is most privileged.

| role    | tier | assignable | what it is |
|---------|------|-----------|------------|
| `dev`   | 1    | yes       | developer tooling: catalogs, policy editor, notes AI surface |
| `admin` | 2    | yes       | owns the box: users, devices, routines, server config |
| `user`  | 3    | yes       | lives in the house |
| `ai`    | 99   | **no**    | machine identity for `mcp-bridge` |

## Why the first account is `admin`, not `dev`

The first-run bootstrap (`USER_LOGIN` in `server/classes/client/command/User.js`)
used to hand the very first account `dev`, on the reasoning that the box's first
user is its owner. The owner needs every *operational* power, and `admin` carries
all of them — what it does not carry is `dev.tools`, and that turned out to be
the whole difference. A brand-new alpha user was landing in a developer's console:
an AI chat window on the Notes page, per-note AI flags, catalog editors.

`dev` is not a higher grade of owner. It is a different job.

## Why an admin cannot promote themselves

`USER_UPDATE_ROLE` and `USER_CREATE` both check `Authz.roleAtLeast(actor, target)`:
**nobody grants a role above their own.** Before that guard, holding `user.admin`
meant "may assign any assignable role", so every admin was one click from `dev`
and the ladder enforced nothing.

`USER_GET_ALL` returns `Authz.grantableRoles(actor)` rather than the full list, so
the picker offers exactly what the guard will accept. Both read one rule —
`test/Authz.test.js` asserts they can never disagree.

> ⚠ **Do not implement this by clearing `authz_role.is_assignable` on `dev`.**
> `Authz._onLadder` is built from that same flag, so `dev` would drop off the tier
> ladder and `roleAtLeast('dev', 'admin')` would go **false** — stripping every
> real dev account of every "admin or above" gate in the system. The flag means
> "offered in the picker". The tier guard is the lever for "may be granted".

### Minting the first dev on a fresh box

A consequence, and an intended one: a genuinely fresh install has no dev account
and no in-app way to make one. On a box that needs one, promote an existing
account directly, then restart (`Authz` caches the policy, not the accounts, but
open sessions hold resolved capabilities):

```bash
sqlite3 /opt/rapidfyer/data/auto.db \
  "UPDATE user_account SET role = 'dev' WHERE email = 'you@example.com';"
sudo systemctl restart rapidfyer-server
```

From then on that account can grant `dev` through the UI like any other role.

## The `ai` account

`mcp-bridge` authenticates as an `ai`-role account using a session token
(`AUTO_MCP_TOKEN`). `ai` is off the ladder and `is_assignable = 0`, so no human
account can ever take it and `USER_UPDATE_ROLE` refuses the role outright.

`2002_seed` shipped one of these — display name "Claude Code" — captured from the
development box, so every fresh install came up with a user nobody created.
Migration `2006` removes it, **but only where no session token has ever existed
for it**: on a box with a real agent wired up, deleting the row would silently
break it and there is no supported way to recreate one.

Creating an AI agent account today means SQL: insert the `user_account` row with
`role = 'ai'`, then mint a session token for it. There is no UI, deliberately —
the AI interface is not part of the alpha surface.

**The notes AI surface** (chat window, flag icons, "Flagged for AI only" filter)
renders only when `dev.tools` **and** `UserService.hasActiveAiAgent()` are both
true. Permission alone was never the right question: flagging a note *for* an
agent is meaningless without the agent, and that is as true on a developer's box
as anywhere else.
