# Home Automation System — Claude Code Guide

## Project Overview

A protocol-agnostic home automation platform, designed to be scalable. Built on Node.js running on a Raspberry Pi 5 (native Raspberry Pi OS) but capable of running on any linux device.

The first protocols that are being implemented are Matter and YoLink, 

Other protocols will likely be added in the future.

********
### EXTREMELY IMPORTANT: All Protocol-specific code goes in it's own source file. e.g. `Matter.js`. Don't let it leak into any other code. DO NOT FORGET THIS!!
********
---

## Design Goals

- Platform neutral — works with any SQL database, and any automation protocol, starting with Matter.

- Solid core that gracefully handles all real-world situations.
- Secure.
- Future proof.
- Designed for unlimited expansion and flexibility.
- Send and receive messages to all types of devices.
- Client UI that is easy to understand for novices.

---

## Coding Principles

- Logical OOP design
- **PascalCase** for class objects and class instances.
- **camelCase** for functions.
- **snake_case** for data elements.
- **Pojo_Case** for POJO objects. If one word then add an underscore at end. **Pojo_**
- **UPPERCASE** for memory maps.
- **_** leading underscore added to all private functions, private variables and private constants in addition to the above rules.
- Simple, readable code — avoid obscure or hard-to-understand coding gymnastics.
- Use as few third-party packages as possible.
- Protocol agnotic code throughout, with a dedicated "AdapterType".js file for each protocol that handles differences.
- Database-driven configuration — no hardcoded values.
- Database neutral by using generic SQL commands throughout and thin database specific adapters to handle differences between sql servers.
- Each database adapter has its own `.js` file. 

## - Develop for YoLink & Matter to start with, and put all Matter-specific logic in our own `Matter.js` file - not to be confused with the matter.js server sdk.

---

## App Context Pattern

All classes that need it, receive a reference to the root `AutoServer` instance as `this.App`. Components access each other through `this.App`:

```js
this.App.Database
this.App.DeviceService
this.App.Matter
this.App.Watch
// etc.
```

This avoids complex parameter passing while keeping dependencies clear.

---

## Architecture

### Components (all on `App`)

| Property | Class | Role |
|---|---|---|
| `App.Database` | Database | SQLite abstraction layer |
| `App.Dictionaries` | Dictionaries | Loads/queries lookup tables |
| `App.Matter` | Matter | Matter protocol adapter (all Matter-specific logic) |
| `App.SyncService` | SyncService | Syncs protocol data to DB and memory indexes |
| `App.DeviceService` | DeviceService | Flat in-memory index; device commands and state |
| `App.Event` | Event | Protocol-agnostic event routing |
| `App.Watch` | Watch | Watch matching and modifier evaluation |
| `App.Routine` | Routine | Routine execution engine |
| `App.Client` | ClientConnector | WebSocket transport for remote clients |
| `App.Commands` | Commands | All command handlers and routing |
| `App.Group` | Group | Endpoint group management |
| `App.Mode` | Mode | Mode management |

### Domain Objects (in-memory, flat structure)

- `Fabric` — represents a protocol fabric
- `Node` — represents a physical device
- `Endpoint` — represents a single device capability (service)
- `Cluster` — represents a cluster on an endpoint, owns attributes

**Important:** The Protocol Domain Objects are flat and independent. No object hierarchy. Linking is done through composite IDs (cid).

### Storage Rules

- **Memory (DeviceService indexes) and Database:** fabric and node only, with a limited set of values that need a database to remain persistent.
- **Memory only (DeviceService indexes):** endpoint, cluster, attribute, state. (An endpoint's type — endpoint_type_id/revision — is persisted on `device_service` as a last-known cache so an offline node keeps its service names; there is no `endpoint` table.)
- Lookup/dictionary tables are loaded into memory at startup via Dictonaries.js

---

## Composite IDs (cid)

Hierarchical composite string IDs link everything together:

Format: `Protocol.fabric_id.node_id.endpoint_id.cluster_id.attribute_id.state`

```
fabric_cid:    "Matter.12870094331232977000"
node_cid:      "Matter.12870094331232977000.12345"
endpoint_cid:  "Matter.12870094331232977000.12345.1"
cluster_cid:   "Matter.12870094331232977000.12345.1.6"
attribute_cid: "Matter.12870094331232977000.12345.1.6.1"

```
These are self-documenting and enable traversal of the device hierarchy without object references.

---

## Naming Conventions — User vs Developer

| Context | Node | Endpoint |
| User-facing UI / mobile app | "Device" | "Service" |
| Code, database, developer environments | "Node" | "Endpoint" |

The word "device" is NOT used in code or database contexts wherever it can be avoided.

---

## Key Decisions

- For the domain, only fabric, node, and endpoint data that needs to persist is stored in database tables
- Clusters and attributes are stored in memory only
- No domain object hierarchy — flat structure linked by cid
- Clusters of like kind can be grouped; groups can be assigned to watches
- Multiple watches can fire per service event
- Multiple routines can be executed by a watch
- Routines can execute other Routines (via a "Run Routine" Action)
- Echo suppression must be maintained to prevent cascade loops

### Watch Modifiers
- Mode
- Time of day (range)
- Day(s) of week
- Sunrise/sunset with offset
- State of another device
- More to be added in the future

### Modes
- **Modes** are mutually exclusive; watches can be tied to modes. Modes can execute routines on select and deselect

---

## Protocol Adapter Pattern

Matter and YoLink are the only protocols currently implemented. Future protocols (Zigbee, Z-Wave) will snap in through the same adapter pattern:

```js
// Current
this.matter = new Matter(this, { url: ... });

// Future (pattern already established)
// this.zigbee = new Zigbee(this, { ... });
// this.zwave  = new ZWave(this, { ... });
```

---

## File Structure

```
server/
  Server.js                          — Application orchestrator
  Utils.js                           — Logging and utility functions
  classes/
    protocol/
      Matter.js                      — ALL Matter-specific logic
      ProtocolAdapter.js             — Base class for protocol adapters
    domain/
      SyncService.js                 — Sync orchestration
      DeviceService.js               — Flat index + device control
      ValueResolver.js               — Attribute value resolution and conversion
      Fabric.js                      — Fabric domain object
      Node.js                        — Node domain object
      Endpoint.js                    — Endpoint domain object
      Cluster.js                     — Cluster domain object
    routine/
      Event.js                       — Event routing
      Watch.js                        — Watch matching
      Routine.js                     — Routine execution
    client/
      ClientConnector.js             — WebSocket server (Console.js)
      Commands.js                    — All command handlers
      PwaServer.js                   — HTTPS/WSS server for PWA
    storage/
      Postgresql.js                  — PostgreSQL database adapter
      SQLite.js                      — SQLite database adapter
      Migrator.js                    — Versioned schema migration runner (auto-applied at startup)
      Dictionaries.js                — Lookup table loading
    managers/
      Group.js                       — Group management
      Mode.js                        — Mode management
      Scene.js                       — Scene management
      Location.js                    — Location management

shared/
  Shared.js                          — Commands, events, errors, and message builders (server + client)

client/
  Console.js                         — Terminal console client
  pwa/
    index.html                       — PWA shell
    app.js                           — PWA application logic
    style.css                        — PWA dark theme styles
    sw.js                            — Service worker (offline caching)
    manifest.json                    — PWA manifest

test/
  <Module>.test.js                   — one file per module under test
```

---

## Environment

- **Hardware:** Raspberry Pi 5
- **OS:** Native Raspberry Pi OS / Linux
- **Runtime:** Node.js
- **WebSocket:** socket.io
- **Default Database:** SQLite
- **Process management:** systemd
- **Matter middleware:** matterjs-server (node.js, runs as systemd service)

---

## Development Status

### Completed
- Matter protocol adapter
- SQLite database with custom abstraction layer
- Postgresql database with custom abstraction layer
- Fabric/Node/Endpoint sync from Matter devices
- Incremental node add/update/remove (not just full syncs)
- DeviceService flat index for fast lookups
- Live device state queries
- Real-time event handling
- WebSocket client/server communication
- Echo suppression
- Architectural refactoring: cleaner separation between data storage and service operations
- Database-driven cluster/attribute/command dictionaries
- Versioned schema migrations, auto-applied at startup (Migrator.js) — replaces hand-run SQL
- Mode management
- Routine execution engine (was "Automation execution engine" — renamed)
- Mode changes create an event which can be used to trip a watch. Or maybe they just fire Routines directly?
- Progressive Web App client using javascript and react.
- Watch matching using modifiers (mode, time, day, device state)
- Group management
- Sunrise/sunset calculations with location data
- **Re-Commissioning — Re-pair.** One operation, one `RemapService`
  (`App.Remap`). The same physical unit came back after a factory reset under a
  new node id, matched **automatically on identity** and never chosen from a
  list; the old node row is absorbed, its history moves with it, and the old
  entry is unpaired from the fabric. Spec: `design/Recommissioning_Design.md`.
  ★★★ **Replace is REMOVED** (2026-09-03, migration 2085) — moving a
  configuration onto DIFFERENT hardware, with its device-type/`superset`
  picklist gate, its candidate command and its picker. Do not reintroduce it on
  the grounds that the cid rewrite is the same rewrite: a re-pair KNOWS the
  endpoint layout comes back identical because it is the same unit on the same
  firmware, and everything the remap skips rests on that. It was built three
  times (endpoint addresses, then reachable cluster states, then device type)
  and removed by decision, not by defect.
  ★★ What the user has attached to the incoming node — the freshly-paired
  stranger, not the old row carrying the config — splits three ways, declared
  per column as `on_remap` in `CidReferences.js` and audited at boot:
  **block** (routine, watch, time-curve, group, kit, timer, interlock — each
  decides when or whether something happens, or is read by something that does),
  **clear** (its own settings, favourites, a typed name, its job as another
  service's override indicator — removed first, by each column's own `policy`,
  and NAMED in a confirm dialog before anything goes), and **structural**.
  ⚠ Clearing is correctness, not tidying: three of those columns key on the cid,
  so an incoming row left in place makes the rewrite COLLIDE and rolls the
  re-pair back — and unconstrained ones survive silently pointing at the OLD
  role.
  ★ Taken *instead of* Remove, which destroys the config it preserves.
- Cluster events end to end: protocol cluster events resolved to named fields and
  named enum values from the catalog, written to `event_log` when
  `cluster_event_dict.log_changes = 1`, and selectable as watch sources in the UI
  (a lock's unlock METHOD is not reachable any other way)
- Controls chosen by CAPABILITY rather than device type — the artwork registry
  and the control set are separate slots, so a stitched kit (which has no type)
  still gets every control its members earn. Toggle, level, colour and mode
  controls; `attribute_dict.earns_control` says which attributes earn one, and
  `DeviceService.allowedAttrValues` is the single rule for which values a given
  device can be set to, shared by the service page and the routine editor
- Home-screen TILES, one widget for both rows (`client/src/parts/tileBar.jsx`): a
  favourited routine is drawn exactly like a mode — icon over name, HOLD to fire,
  pencil to edit, drag to reorder, ⊖ to unfavourite (it does NOT delete). Routines
  carry their own `icon` (migration 2071), chosen from the same curated set a mode
  picks from through the same IconPicker. Two rows of identical-looking buttons
  cannot answer to two different gestures, which is why the favourites' old
  double-tap-to-run is gone

- **Device firmware updates (Matter OTA).** The manufacturer's firmware on the
  device, not our own release path. ★★ We never had to become the Provider:
  matterjs-server already hosts one — BDX, DCL image resolution and provider
  announcements included — and it is ON by default. Our whole surface is two of
  its websocket commands behind three protocol-agnostic ones
  (`node.getFirmware` / `checkFirmware` / `updateFirmware`, migration 2076),
  split that way because they cost three different amounts: a local index read,
  an internet round-trip to the DCL, and a transfer that reboots the device.
  ★ `update: null` from a check means "nothing newer" and is a SUCCESS; failing
  to ask throws, so a broken lookup never reads as an up-to-date device.
  ★★ **CENTRAL, never per-device.** `App.Firmware` sweeps every updatable node
  daily (memory-only, nothing stored) and the answer surfaces in the System
  Monitor's Firmware card and on Home. There is deliberately no firmware card on
  a device page: nobody opens a working lock's page, so a surface that waits to
  be visited never reports. ★ We SWEEP rather than listen to matter.js's
  `updateAvailable` because that event never crosses the websocket AND is
  Matter's alone — the adapter contract serves every protocol.
  ★ One notice per sweep, app notification only, and only for what is NEWLY
  found (migration 2077's system routine). Checking is house-wide
  (`system.firmwareSweep`, the same pass the timer runs) — the per-device check
  was built, orphaned by centralisation, and retired in migration 2078. The card
  names the protocols it cannot speak for, because silence about a
  vendor-managed device reads exactly like saying it is fine.

- **An Allow schedule can gate a ROUTINE, not just a watch** (migration 2079).
  An Allow on a watch gates one WAY OF ASKING; a routine is reachable from six
  places and five had no Allow available. The gate is one call in
  `Routine.executeRoutine`, the point every path arrives at.
  ★★ A HAND-RUN IGNORES IT, and the whole chain counts as hand-run — pressing
  Run is the override, which is why `routine_mod` needs no per-row "parked"
  switch. It is its own `by_hand` context flag, never `user_initiated`, which
  answers a different question.
  ★★ NEVER on a system routine: an Allow narrow enough is a system routine
  switched off, which the system-routine protection exists to prevent.
  ★ `routine_mod` is a SIBLING of `watch_mod`, not a widening of it — the cid and
  disable registries each carry one owner kind per table, and the routine side
  takes the opposite dangling policy (`keep`: a deleted Allow closes the gate,
  because `isActive` answers false for a schedule with no segments).
  ★ The window is read ONCE, at the start. "Turn it off at 9pm" is a **Do**.

- **An Allow gate can be HELD rather than deleted, at two levels that point
  OPPOSITE ways** (migration 2086). ★★ Holding an ATTACHMENT
  (`watch_mod.enabled`, `routine_mod.enabled`) SUSPENDS the constraint — that
  record fires more. Holding a DAY-GROUP (`schedule_allow_segment.enabled`)
  NARROWS the schedule, and holding every one closes the gate for every watch and
  routine pointing at it. Two rows a slide apart, opposite results — which is why
  a schedule-level `enabled` was REJECTED (it would have to mean both) and must
  not be re-proposed. ★★ The predicate and the editor MUST NOT share a loader:
  `ScheduleAllow._loadSegments` is in-force-only for `isActive`/`nextEdge`/
  `status`, `_loadAllSegments` is everything for `getAll`/`getById`, because
  segments are replaced wholesale on save and a held row the editor cannot see is
  a held row the next save deletes. ★ 2079's "no `enabled` on `routine_mod`" is
  reversed by user decision: its argument was that nothing could ever throw the
  switch, and now something does.

- **Timezone is a SERVER setting, not a user one** (migration 2087).
  `config.location.timezone`, on the Home Location card beside the coordinates,
  applied to the process at boot by `applyTimezone` in `Config.js`.
  ★★ The scheduler ALWAYS ran on the process zone — `ScheduleDoEngine`,
  `CurveFollower` and `ScheduleAllow` read `getHours()`/`getDay()` — so the old
  per-user key never decided when anything happened. It reached DISPLAY only,
  and only the half that formats an INSTANT (`formatClock` renders a schedule's
  wall-clock string untouched, deliberately). A Do therefore said "8:00 PM"
  beside its own event-log entry saying 11:00 PM. One house, one clock.
  ★ `time_format` and `date_format` STAY per-user: 12h-vs-24h is how a person
  reads a clock; the zone is which clock the house is on — the same class of
  fact as latitude, which was already a server setting on the same card.
  ★ Sunset and 8:00 PM are ONE clock, which is why the zone sits in `location`
  rather than in a section of its own.
  ★★ The zone reaches a client ALONGSIDE the user row (`USER_AUTH` /
  `USER_LOGIN`, the way `ai_agent` does) and is merged into `userValue.settings`
  in `App.jsx`, so `display.js` and every other reader keep one signature.
  It cannot come from `SYSTEM_CONFIG_GET` — that is gated on `system.admin` and
  every client formats timestamps. Changing it still is admin-only.
  ★ A zone change RESTARTS (coordinates do not): the engines have already
  computed their next instants, so a restart re-enters `applyTimezone` at boot
  with everything downstream computed fresh. An unparseable zone is refused at
  save time, because Node silently falls back to UTC and a scheduler running
  hours out reports no fault at all.
  ★★ **The zone can be DERIVED from the coordinates** (`system.timezoneAt`,
  migration 2088) — on picking a geocoded place, or from hand-typed lat/lon.
  It only ever fills the DRAFT: deriving on every coordinate change would
  re-time every Do, curve and Allow window in the house *and* restart, so it
  answers the question and never acts on the answer. A failed lookup leaves the
  zone alone — the house may have no internet, and blanking it would turn "could
  not reach the service" into "no stated clock".
  ★ Open-Meteo (no key, no package, 4th external host), chosen by MEASUREMENT:
  nearest-neighbour over tzdata's own `zone1970.tab` needs neither network nor
  package and scores **7/15** — those points are cities, not centroids, so it
  crosses borders (Miami→Havana, Austin→Matamoros) and got this house wrong by
  two states; `tz-lookup` (152KB, offline) was last published **2019**, before
  `America/Ciudad_Juarez` existed and before Mexico dropped DST. Open-Meteo
  resolves the county-level Indiana split and tells the Navajo Nation
  (`America/Denver`) from Phoenix. Do not re-litigate with the offline options.

- **Server duplication + dead-code audit** (2026-09-09, commits `17acb6a`..`203c0ec`).
  A systematic pass over `server/` and `shared/` for the pattern this codebase
  keeps producing: one truth written in N places. −202 lines of code across 30
  files; net line count is roughly neutral because what the duplication is
  replaced with is the reasoning for each call.
  ★★ **READ THIS BEFORE PROPOSING A CONSOLIDATION.** Seven things that LOOK like
  duplication were measured and are correct as they stand. Each is documented at
  its own code site; they are listed here so the audit is not re-run:
  `Inventory.js` must NOT read `App.Curve.getAll()` (the map DROPS malformed
  curves, so the inventory would stop reporting a curve at the moment it broke —
  `Sun.js` was safe only because it already skipped them); routine
  `schedule_allow_modifier` stays detail-only (no list reader, and one query per
  routine to supply); `CurveFollower` and `ScheduleDoEngine` share an armer
  lifecycle but not an index shape; the `Group`/`Kit` alias veneers over
  `MemberContainer` earn their keep; nine exported-but-module-private symbols are
  each module's stated vocabulary; the credential recorders' missing
  `parent_event_id` is CORRECT (those writes are reachable only from the
  access-codes card, so a person is always the whole cause); and the record-
  deletion `DELETE FROM *_mod` statements are a different operation from
  `replaceMods` — one function for both would be a writer that can erase the lot.
  ★ **Two real bugs fell out of it**, both from asking whether two projections
  should be symmetric rather than from hunting for bugs. Duplicating an
  Allow-gated routine produced an UNGATED copy — persisted, and an Allow is a
  restriction, so the copy ran at times the original never would. And a
  sun-anchored watch created before the home location is set graded itself
  HEALTHY, because `needs_home_location` was list-only while a NEW record is
  upserted from the DETAIL response; ⚠ the self-healing refetch was suppressed by
  the same cause, since it rides on `SCHEDULE_DO_ARMED` and `_armSource` only
  broadcasts that when the edge RESOLVES.
  ★ Two wire commands were retired as unreachable rather than refactored:
  `timer.delete` (a second name for `timer.cancel`; migration 2092 drops its
  authz row, without which `auditPolicy()` reports stale policy every boot) and
  `EVENTS.ADAPTER_DISCONNECTED` (emitted by both adapters, subscribed by
  nothing). Wiring a listener to the latter would have been the WRONG fix: a
  transport close fires on every reconnect attempt, and HealthMonitor already
  announces only CONFIRMED transitions. It was the adapters' only client
  coupling, so no protocol adapter calls `broadcastEvent` at all now.

- **Bottom nav bar** (2026-09-10, commit `b0db6da`). Locations, Devices,
  Routines, Watches, Schedules — icons only, pinned to the viewport bottom,
  switched off per user by `show_nav_bar`.
  ★★ **The destinations are ONE table** (`client/src/utils/navDestinations.js`),
  which the hamburger renders its middle block from as well. A second nav
  surface is not allowed to be a second list of where it goes: the drift that
  invites — one page reached from two places wearing different glyphs, or
  offered to different users — is invisible at both edit sites.
  ★★ **That table has NO `command` field, and adding one would be a third copy.**
  Whether a user may open a page is answered once, by `PAGE_COMMAND` in
  `pageAccess.js`, which is what the route guard enforces on push; the
  hamburger's old per-row `<Gate>` duplicated those five commands and agreed
  with the guard by hand only. Both surfaces now call `visibleDestinations`.
  ★★ **NO HOME BUTTON, AND IT STILL SHOWS ON HOME** — two separate decisions,
  both the user's, and neither is an oversight. Home is not a peer of the five:
  it is the floor of the stack rather than a push, it has no gate, and every
  sub-page header already carries a Home button, so a sixth icon would be a
  second way to do something that is not missing. Showing the bar ON Home is
  what makes the FIRST hop free — without it the bar only ever helps somebody
  already inside one of the five.
  ★ It retires when you push into a record (those pages own their bottom edge
  with `editorFooter`, and a tab tap out of a dirty editor would have to route
  through `navGuardRef`), and it does not render at all below three permitted
  destinations — only Devices is ungated, and a one-icon bar reads as broken
  furniture rather than as a short list.
  ★ Back walks the TRAIL, not always-home. True sibling tabs would need
  collapse-then-push, which races `history.go`'s async popstate against a
  synchronous `pushState`; `pushPage`'s collapse-on-revisit bounds depth at five.
  ★ `show_nav_bar` reads ABSENT as ON, because `defaultSettings()` stamps new
  accounts only — same trap as the fresh-install defaults.
  ⚠ Its active fill was the SECOND instance of the `.btn*:hover` source-order
  trap; `buttonHoverOrder.test.js` gained a second scan for state fills, which
  it had never been able to see. Read `.nav-bar-btn[aria-current]`'s note before
  moving that CSS block.

### In Progress

- **Client duplication sweep** (started 2026-09-10). The client-side sibling of
  the server audit above, same diagnosis: one truth written in N places. Two
  passes over `client/src` — code, then CSS. **17 findings; 3 done, 14 open.**
  ★★ Three carry a LIVE DEFECT rather than mere repetition, and in each case one
  copy was fixed and its siblings were not — read the finding before touching the
  code it names.
  ✅ **F1, the probe-then-confirm delete, six copies → one** (`961e4e0`).
  `useDeleteConfirm` in `parts/editorFooter.jsx` owns the state machine, the
  error policy and the dialog; `EditorFooter` is now the BUTTON form of it.
  ★★ The rule the six disagreed about: **a refused probe must never open the
  confirm, and a refused delete must say so.** Five of them opened an ordinary
  "Delete this?" dialog with an empty impact list and then swallowed the refusal,
  so a system routine could be swiped, confirmed and left exactly where it was —
  the gesture looked like it worked. `test/systemRoutine.test.js` now pins this
  tree-wide; ⚠ `force` alone is NOT the delete signature there (`NODE_REMAP` and
  `NOTIFICATION_TEST` take one too). ⚠ Follow-up `54ce51b`: the hook built its
  dialog every render and called a caller's `title`/`question` with a NULL
  record, so Schedules crashed on open. It now calls them only with a record —
  callers need not null-check, and the modal must stay mounted while closed.
  ✅ **F2, the second device list, retired** (`8b2c0e7`, migration 2094). `App.jsx` kept
  `endpoints` beside `devices` over the same services — two fetches, two caches,
  hand-synced in seven places — fed by `ENDPOINT_GET_ALL`, a third hand-built
  projection beside `buildServicePojo`. Every field anything read is now on the
  service POJO. ★★ It carried the live bug: `Device.hasCommands` was asked of the
  NODE and stamped on every endpoint, so the routine editor offered all of a
  device's services as action targets once one of them was commandable. It is
  per-service now, and its command half is `eligibleCommands` — the set the
  action picker (`ROUTINE_GET_ENDPOINT_ACTIONS`) actually lists. ★ The
  Properties page's `primary_attrs` merge was dead (nothing there renders them)
  and was the only reason App deferred restoring a stack holding Properties.
  `CACHE_VERSION` went to 2, because nothing else deletes a retired cache key.
  ✅ **F14, tab styles, three vocabularies → one** (`c5e3042`). `pageNotes` and
  `modalCommission` each redeclared `.tab` in their module; both now use the
  global `.tab`/`.tab-active`, and Notes' strip is the shared sticky `.tab-bar`.
  The modal keeps a local STRIP only (`.tab-bar` paints `--bg` over the modal's
  `--surface`). ★★ `.tab-active.tab-active` STAYS DOUBLED — it ties
  `.tab:hover` (class + pseudo-class), which is what keeps the current tab
  accented under a tap's sticky hover. Its old comment blamed pageNotes' copy.
  ▶ **PICK UP HERE: F16** — the Notes feature's own CSS vocabulary (its four
  module sheets are ~27% of all module CSS). Present a REVIEW first — findings,
  plan, numbered decisions each with a recommendation — and edit nothing until
  the user answers. Also awaiting the user: F3's last 3 lines (the WiFi-RSSI
  case in `applyClusterStateToNodes` looks dead — `pageDeviceProperties` never
  reads `wifi_rssi`). Server leftovers found during F2, NOT acted on:
  `cluster.getCommands` / `cluster.getEndpointCommands` have no sender (the
  2089/2092 pattern); `Catalog.js`'s `suppress_routine` meaning names the wrong
  picker handler (it is `ROUTINE_GET_ENDPOINT_ACTIONS`); `hasCommands`'
  writable-attribute half was never compared with the picker's
  `_resolveEndpointAttrRows`. The full queue (F4–F13, F15, F17) and the verified
  non-findings live in the `project_client_duplication_audit` memory.
  ★ Verified NON-findings, so they are not re-swept: the CSS token layer is
  intact (zero raw colours outside `:root` in all 18 stylesheets — the leak is
  201 inline `style={{…}}` in JSX instead); a dead-CSS-class scan cannot work
  here, because four families are built by interpolation (`icon--${tone}`,
  `thread-badge--repeater-${role}`, `drawer-panel--${align}`,
  `nav-pane--${phase}`); and `EditableCard` already centralizes card mechanics.

### Upcoming
- **Group-source exclusions ("the group, minus these") — PARKED (backburner).**
  A watch When that fires on a group EXCEPT one or two named services. Scoped, not
  started. Today's answer is to list the members individually, which is a snapshot
  and silently misses members added later. When side only — the Then/Do sides were
  deliberately deferred. Do not start without asking.
- **Device Data Path ("is this device phoning home") — PARKED (backburner).**
  Per-device visibility into what leaves the house. ★★ Deliberately NOT a score: a
  number is most confident exactly where we know least — a wifi Matter camera would
  read "local, private" while we can see zero of its packets. A facts panel that
  names what is invisible, on the Firmware card's precedent. ★★ Attribution is
  already solved — `node.hardware_id` holds real MACs and resolves against
  `ip neigh` today; MAC length is the free wifi/Thread discriminator. ★★ Router
  polling is dead twice over (the gateway exposes no NetFlow/SNMP/SSH, and polling
  ephemeral conntrack is structurally wrong on any router). Phase 1 is a `data_path`
  getter on `ProtocolAdapter` beside `can_update_firmware`, no new table.
  ★★ Phase 2 direction is DECIDED: the Pi carries the Matter-WiFi devices on **its
  own segment** (an AP on the free `eth0`; Pi does DHCP/DNS/NAT for that segment
  only) rather than becoming the house resolver — being in the path gives full
  destinations instead of just lookups, and the single-point-of-failure objection
  does not survive the scoping, since Matter control is mDNS on the LAN and needs
  no recursive DNS. The device move should ride along with the WiFi password
  rotation; it is the same migration. Do not start without asking.
- Commission via device broadcast.
- Routine and watch conflict detection logic
- Zigbee/Z-Wave protocol adapters

---

## Testing

`npm test` from the repo root — `node --test` (stdlib, no dependency). One test
file per module under test, in `test/`.

**Do NOT write a test after a bug fix or a change.** This reverses the earlier
rule, deliberately: ~650 tests were written that way over several weeks and not
one is known to have caught a regression. This is a single-developer codebase, so
nobody else is re-breaking fixed things, and the tokens were buying protection
against bugs already dead instead of finding the many still alive. Fix the bug and
move on.

**Only a SCANNER earns a test.** One test that reads the whole source tree and
catches a whole CLASS of silent breakage — including instances nobody has written
yet. `imports.test.js` (module graph consistency) and `cssSyntax.test.js` (a stray
`*/` silently deleting rules) are the model: both exist because the failure builds
clean and green, with no other detector. Roughly 17 of the current files are this
kind; the rest are the pinning tests this rule is retiring.

The bar, all three: the failure is **silent** (green build, no error), there is
**no other detector** (no type system here, and the bundler reports success), and
one test covers the **whole tree** rather than one function. Expect to clear it
rarely — a few times a year, not per change.

**Keep test comments short.** A few lines saying what the property is and why it
can't be caught otherwise. Not the multi-paragraph ★ incident essays — those blocks
were the bulk of the token cost. Only a genuinely non-obvious mechanism earns more.

**Check that a new test can actually fail** — break the property deliberately and
watch it go red. If two tests go red for one break, one of them is redundant:
delete it. A green suite can contain assertions doing no work; two of the first
seventy-two did.

Scope is what loads under plain node: `shared/` and `client/src/utils/`. A `.jsx`
file cannot be imported, so pure logic that needs testing belongs in a `.js`
sibling rather than above a component.

`deploy/make-release.sh` refuses to package a ref whose tests fail.

---

## Things to Never Do

- Do not use the word "automation" anywhere — in code, database, UI, or comments. Use Routine (series of Actions) and Watch (what fires the Routine).
- Do not put Matter-specific logic outside of `Matter.js`
- Do not hardcode values — use database tables or config files to store data that needs to persist.
- Do not create duplicate logic. Each function should have a unique purpose. 
- Do not query *_dict tables after initialization. They are loaded into memory at start-up, and they should never be queried directly again until the next start-up. 
- Do not create object hierarchies between Fabric/Node/Endpoint/Cluster — keep them flat.
- Do not use Docker.
- Do not assume Ubuntu only — this should run on any mainstream Linux OS including the Raspberry Pi OS.