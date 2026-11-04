# Commissionable Device Discovery — Design

Status: **BUILT** — network scan (Phase 1) and targeted PIN (1b). Bluetooth discovery is
**not built**: see §8 for what was tried and why it was removed. Sections 2–7 are the
original spec.
Roadmap item: CLAUDE.md → Upcoming → "Commission via device broadcast"

---

## 1. Goal

Today adding a Matter device is a cold start: the user opens the commission modal
and must produce a setup code before the system shows any sign of the device.
This project makes the server **watch for devices that are advertising themselves
as commissionable** and surface them as "waiting to be added", with the device
already identified by brand and type.

**Non-goal: this does not remove the setup code.** The setup passcode is the
shared secret for the SPAKE2+/PASE handshake and is never present in the
advertisement. No controller — ours, Apple, Google, Alexa — can commission
without it. What discovery removes is the *hunting*: the system finds and names
the device, and the user confirms rather than searches.

The genuine wins:

- **Multi-admin sharing.** A device already commissioned elsewhere with an open
  commissioning window advertises with `CM=2` and shows up reliably. This is the
  most tedious flow to do by hand today.
- **Devices already on the LAN** (Ethernet, and WiFi devices that are already
  networked).
- **Identification before pairing** — brand + product + type, instead of a blank
  code box.
- **Pre-flight validation** — "that code doesn't match anything we can see"
  beats a 60-second commissioning timeout.

### 1.1 Prior art / validation — this is the universal hub behavior

mDNS commissionable discovery is not novel; it is what every hub-based ecosystem
already does. SmartThings, Apple Home hubs, Google, and Alexa all continuously
browse mDNS and proactively surface already-networked commissionable devices —
that "it found the device by itself" experience is mDNS on an always-on hub, **not
BLE**. Phase 1 simply gives SteadyFire the same table-stakes behavior.

Observed in the field (2026-07): removing a node from SteadyFire's fabric caused
SmartThings to surface it for commissioning **within seconds**. The mechanism
confirms the design: a WiFi/Ethernet device removed from its last fabric keeps its
network link, re-opens a `CM=1` basic commissioning window, and immediately
advertises commissionable over mDNS on the LAN; SmartThings' hub, continuously
browsing mDNS, saw it at once. The proactive, instant notification is the
fingerprint of mDNS-on-a-hub (a foreground phone BLE scan cannot pop up
unprompted). This is exactly the event Phase 1 catches — and it means the BLE gap
(§2.1 #1, §6 Decision 4) bites **only** for devices genuinely off the network
(factory-fresh, or reset with network creds wiped), never for a device that was
already networked.

---

## 2. What the middleware gives us

matterjs-server already exposes `discover_commissionable_nodes`. Per device it
returns:

| Field | Use |
|---|---|
| `vendor_id`, `product_id` | brand + product identity |
| `device_name` (`DN`) | device's own advertised name, often empty |
| `device_type` (`DT`) | Matter device type id → resolvable to a friendly name |
| `long_discriminator` (`D`) | needed to commission this specific device |
| `commissioning_mode` (`CM`) | 1 = standard, 2 = open commissioning window |
| `pairing_hint` / `pairing_instruction` | "press the button 3 times" |
| `addresses`, `port` | reachability |
| `instance_name` | stable-ish identity for de-duplication |

`get_vendor_names` maps vendor ids to brand names. Matter device types resolve
through the dictionary we already load — `Dictionaries.getEndpointTypeName('Matter', device_type)`
([Dictionaries.js:86](../server/classes/storage/Dictionaries.js#L86)). **No new
naming logic is needed** — reuse both.

**Two wire gotchas (verified live, 2026-07-24 — ground on the WIRE, not the
handler source):**
- The WS response is **snake_case** (`instance_name`, `vendor_id`, `product_id`,
  `commissioning_mode`, `device_type`, `device_name`, `long_discriminator`,
  `pairing_hint`, `pairing_instruction`, `addresses`, `port`) even though the
  matterjs-server `handleDiscovery` handler builds a camelCase object — the WS
  layer re-serialises to snake_case (python-matter-server compatibility). There is
  **no** `short_discriminator` on the wire; derive it as `(long_discriminator >> 8) & 0x0f`.
- `get_vendor_names` **must** be called with `{ filter_vendors: [] }`, not `{}`:
  the adapter's `sendCommand` omits an empty args object, but the middleware
  handler destructures `args` and throws on `undefined`. `[]` means "all".

### 2.1 Three upstream constraints (verified in matterjs-server source)

1. **mDNS only — *by a single flag*, not by inability.** The discovery call
   passes `{ onIpNetwork: true }`, so a factory-fresh WiFi/Thread device
   advertising over BLE will **not** appear. But this is a one-line choice in
   the wrapper, not a stack limitation: the BLE scanner is already registered
   at startup under `--bluetooth-adapter 0`, and enabling it for discovery is
   a single flag (§6 Decision 4). That covers devices **in range of the Pi's
   own radio** — the same range you already accept when commissioning by code
   today. *Out-of-range* coverage is the separate BLE-proxy road
   (`packages/ble-proxy` / `ProxyBleScanner`), tied to the Android BLE proxy
   project, and is out of scope here.

2. **One device per scan.** The handler does `result[result.length - 1]` and
   returns that single entry wrapped in an array, with a comment blaming stale
   discovery results not being cleared upstream. A true "here are all 3 waiting
   devices" list needs a patch to matterjs-server. We peg a tested version
   already, so this is within our control — but it is a separate decision, and
   this design works around it (§4.3).

3. **One-shot 3-second scan**, not a live subscription. "Always looking" means
   we poll.

---

## 3. Architecture

Discovery is **not** a Matter concept — YoLink and future protocols have their
own notion of an unpaired device in range. So the polling, accumulation and
client surface are protocol-agnostic, and only the scan itself lives in the
adapter.

```
Discovery (manager, App.Discovery)      ← poll loop, seen-set, broadcast
   └── adapter.discoverCommissionable()  ← optional capability
         ├── Matter.js   → discover_commissionable_nodes   (this project)
         └── YoLink.js   → not implemented, returns []      (future)
```

### 3.1 `ProtocolAdapter.discoverCommissionable()`

New **optional** capability on the base class
([ProtocolAdapter.js](../server/classes/protocol/ProtocolAdapter.js)).

Unlike the sync/runtime methods, this one **returns `[]` rather than throwing**.
The base-class convention of throwing exists so integration gaps surface at
startup, but discovery is genuinely optional per protocol — a protocol with no
concept of "unpaired device in range" is complete without it. Document that
distinction in the header comment so the exception is deliberate, not an
oversight.

```js
/**
 * OPTIONAL capability — protocols that can see devices which are not yet
 * paired override this. Returning [] means "this protocol cannot see
 * unpaired devices", which is a valid, complete implementation.
 * @returns {Promise<Array<Discovered_Device>>}
 */
async discoverCommissionable() { return []; }
```

### 3.2 `Matter.discoverCommissionable()`

Lives in [MatterAdapter.js](../server/classes/protocol/MatterAdapter.js), next to
`commissionWithCode()` (~L1285). Calls
`this.sendCommand('discover_commissionable_nodes', {})` and maps the wire
payload to the agnostic POJO below. **Raw wire objects never leave the adapter**
(CLAUDE.md invariant).

Vendor names come from a lazily-built cache of `get_vendor_names`, refreshed at
most once per server run — vendor ids are static.

**Guards — skip the scan and return `[]` when:**
- `isConnected()` is false (no point, and it would block on the 60s timeout);
- a commissioning operation is in flight (`_commissioning` flag set by
  `commissionWithCode`) — do not run an mDNS browse across an active PASE.

### 3.3 `Discovered_Device` (protocol-agnostic POJO)

```js
{
    discovery_id:        'Matter:<instance_name>',  // stable key for dedupe
    protocol:            'Matter',
    display_name:        'Eve Motion Sensor',       // resolved, never null
    vendor_name:         'Eve Systems',             // via get_vendor_names
    product_id:          8194,
    type_name:           'Occupancy Sensor',        // via getEndpointTypeName
    is_open_window:      false,                     // CM === 2
    pairing_instruction: 'Press the button 3 times',
    pairing_hint:        4,
    first_seen:          1753200000000,
    last_seen:           1753200060000,
    protocol_ref:        { /* opaque — adapter round-trips this */ }
}
```

`protocol_ref` carries the Matter-specific bits the adapter needs to commission
this device later (long discriminator, addresses, port). Nothing outside
`Matter.js` may read it. This keeps `long_discriminator` — a Matter concept —
from leaking into the manager, the commands, or the client.

`display_name` is resolved server-side with a deterministic fallback chain:
`device_name` → `"<vendor_name> <type_name>"` → `type_name` → `"Unknown device"`.
Note this names a *discovered candidate*, not a service; it does not conflict
with the "server never auto-names services" rule — nothing is persisted.

### 3.4 `Discovery` manager — `server/classes/managers/Discovery.js`

Modelled directly on [HealthMonitor.js](../server/classes/monitor/HealthMonitor.js),
which is the established polling-manager pattern: `start()` / `stop()` /
`reload()`, an immediate first run so the UI is truthful within seconds of boot,
config-driven interval, and `setInterval` with a swallowed rejection.

```js
export class Discovery {
    static DEFAULT_POLL_SECONDS = 60;
    static STALE_SCANS          = 3;   // misses before a device is dropped

    constructor(app) { this.App = app; this._SEEN = new Map(); ... }

    start()   // immediate scan, then setInterval
    stop()
    reload()  // re-read config, re-arm  → wire into Config._reloadLiveSettings
    getSeen() // array, newest first, dismissed entries filtered out
    dismiss(discovery_id)
}
```

**Scan cycle** — for every adapter that is enabled and connected, call
`discoverCommissionable()`, then merge results into `this._SEEN`.

### 3.5 Accumulation — the workaround for constraint #2

Because a scan returns at most one device, the seen-set is **accumulated across
scans** rather than replaced:

- A returned device is upserted by `discovery_id`; `last_seen` is stamped, and
  `misses` resets to 0.
- Every entry **not** returned this cycle increments `misses`.
- An entry is dropped at `misses >= STALE_SCANS` (3 misses ≈ 3 minutes at the
  default interval).

This surfaces multiple waiting devices over successive scans instead of
flip-flopping between them. It is explicitly a workaround; if the upstream patch
lands, the merge simplifies to a full replace and `STALE_SCANS` goes away.

**Consequence to accept:** with two devices waiting, both appear within ~2
scans, but a device that has genuinely gone away lingers for up to 3 minutes.
That is the right trade — a stale "waiting" card is harmless, a flickering one
is not.

### 3.6 Suppressing our own devices

`CM=2` means an open commissioning window — which includes windows **we opened
ourselves** when sharing one of our devices to another ecosystem. Those must not
appear as "waiting to be added".

Phase 1 rule: `Matter.js` records the discriminator of any window it opens via
`open_commissioning_window` and filters matching discoveries for the window's
lifetime. Devices already in our fabric that were re-opened by *another*
controller are not reliably identifiable from the advertisement alone — see
Open Question 3. Every card is dismissible, which bounds the damage.

**A node we just removed correctly reappears — do not suppress it.** When
SteadyFire removes a node from its last fabric, the device self-opens its own
`CM=1` basic window and re-advertises commissionable over mDNS (see §1.1). Our own
Discovery will then surface the device we just removed as "waiting to be added" —
which is **correct**: it genuinely is addable again. This is distinct from the
`CM=2` self-opened-window case above (a window *we* opened via
`open_commissioning_window`); a removed node's window is the *device's* own, has no
discriminator we recorded, and must not be filtered. The only caveat is cosmetic:
after a removal, expect the freed device to appear in New Devices within a scan or
two — and note two controllers can race to offer the same freed device (both
SteadyFire and, as observed, SmartThings).

### 3.7 Commands, events, authz

New commands in [Shared.js](../shared/Shared.js) alongside `MATTER_COMMISSION`:

| Command | Capability | Purpose |
|---|---|---|
| `discovery.list` | `device.manage` | current waiting set |
| `discovery.dismiss` | `device.manage` | hide one until it reappears |

Handlers go in a new `server/classes/client/command/Discovery.js` (protocol-agnostic,
so **not** in `command/Matter.js`).

`discovery.list` is gated at `device.manage` rather than a read capability
deliberately — a pairable device in the house is not something to advertise to
every account tier.

New event: `DISCOVERY_CHANGED: 'discovery.changed'`, broadcast via
`app.broadcastEvent()` **only when the seen-set actually changes** (an add or a
drop — not on every scan, and not on `last_seen` refresh). The client re-fetches
on receipt; the payload carries no device data.

**Migration `0007_seed_discovery_commands.sqlite.sql`** adds the two
`authz_command` rows. Migrations already applied are immutable — do not edit
`0002_seed`.

### 3.8 Config

```json
"discovery": {
    "enabled": true,
    "poll_seconds": 60
}
```

Added to `config.example.json` next to the `health` block. Default **on** —
an mDNS browse once a minute on a home LAN is cheap, and a feature that only
works after you find the setting is a feature most users never see.

Wire `this.App.Discovery?.reload()` into `Config._reloadLiveSettings()`
([Config.js:116](../server/classes/Config.js#L116)) so interval changes apply
without a restart, matching `health` and `telemetry`. Surface the toggle and
interval in the Server Config → Advanced card.

---

## 4. Client

### 4.1 Where it appears

A **"New Devices"** section on **both**
[pageHome.jsx](../client/src/pages/pageHome.jsx) and
[pageDevices.jsx](../client/src/pages/pageDevices.jsx) (decided
2026-07-22), rendered only when the set is non-empty so it costs nothing in the
normal case.

Home carries it because the whole point of passive discovery is that the system
tells you — a notification you must navigate to in order to receive is not a
notification, and Home is where the user lands. Devices carries it because that
is where someone goes once they have *decided* to add something, and will look
for it there.

To keep that from becoming two implementations, the section is **one reusable
component** — `cardDiscovery.jsx` wrapping `cardDiscovered.jsx` — consumed by
both pages with no page-specific logic. Both render the same seen-set from the
same `discovery.list` fetch held in App.jsx; neither page fetches its own.

It is its **own section**, not a member of Current Issues. Current Issues means
"something you own is broken"; a device waiting to be paired is neither owned
nor broken, and folding them together dilutes both. Order on Home: Current
Issues first (breakage outranks opportunity), then New Devices, then the
favourited routines and devices. On Devices it sits at the top of the list.

### 4.2 `cardDiscovered.jsx`

Follows the `cardXXX.jsx` convention (`cardDevice`, `cardAlert`, …).

Each card shows `display_name`, a `vendor_name · type_name` subline,
`pairing_instruction` when present, and a primary **Add** action. A secondary
dismiss action removes it from the set until it disappears and returns.

**Status colour:** these cards are informational, not a fault. Use the neutral
card with no `data-status` tint, and carry the meaning in an icon plus the
section header. Do not introduce a new status value, and do not signal state by
red-vs-green — if a tint is wanted later, `warning` (amber) is the only
appropriate existing value; `error` (red) is reserved for real faults.

Grep for an existing class before adding any CSS — `.card`, `.drawer-item`,
`.drawer-item--spread`, `.grid-section-header`, `.font-lg`/`.font-md` cover this
layout as-is, per the Current Issues section it mirrors.

### 4.3 Add flow (Phase 1 + 1b — BUILT)

**Add** opens the existing commission modal
([modalCommission.jsx](../client/src/parts/modalCommission.jsx)), now
passed the discovered device as `target = { discovery_id, display_name }` so it
shows *which* device is being added ("Adding &lt;name&gt;").

In this targeted mode the modal offers the **8-digit setup PIN** path (Phase 1b)
plus a QR scan; the imprecise 11-digit manual entry is dropped so a targeted add
can't silently pair the wrong same-model unit. The PIN path calls the new
protocol-agnostic **`discovery.commission`** command with
`{ discovery_id, setup_pin_code }`. The client never sees `protocol_ref`: the
server resolves it from `App.Discovery`, and `Matter.commissionDiscovered()`
supplies the 12-bit **long discriminator** to `commission_on_network`
(`filter_type: 2`) for exact targeting. A QR scan still routes through the
unchanged `MATTER_COMMISSION` (a QR already carries the long discriminator, so it
is precise on its own).

`MATTER_COMMISSION` and `commissionWithCode()` are **unchanged**; the targeted
path is additive. `discovery.commission` is gated at `device.manage`
(migration 0009), the same capability as the other discovery commands. On a
successful pair, `App.Discovery` drops the entry so the "waiting" card clears
immediately rather than waiting for IP-suppression on the next scan.

### 4.4 Live updates

`DISCOVERY_CHANGED` joins the event switch in
[App.jsx](../client/src/App.jsx) (~L518) and re-fetches `discovery.list`. New
i18n keys go in `en.json` **only** — `es.json` is machine-generated.

---

## 5. Phasing

| Phase | Scope | Depends on |
|---|---|---|
| **1** | Everything above: adapter capability, Discovery manager, commands, card, config knob | nothing — ships on stock matterjs-server |
| **1b** | **BUILT** — targeted `commission_on_network`: enter the 8-digit PIN, paired by long discriminator; `discovery.commission` command; "which device" hint in the modal; Advanced-card config toggle | Phase 1 |
| **1c** | Pi-side BLE discovery: one-line `handleDiscovery` patch surfaces factory-fresh devices **in range of the Pi's radio**, no proxy (§6 Decision 4) | Phase 1 + a pegged matterjs-server patch |
| **2** | Patch matterjs-server to return all discovered nodes; simplify the merge | fork/upstream decision |
| **3** | BLE discovery for devices **out of range** of the Pi (via phone/ESP proxy) | BLE proxy project |

---

## 6. Decisions to confirm

1. **Commissioning path** — DECIDED: stay on `commission_with_code` for Phase 1.

   Correcting an earlier framing: `commission_on_network` is **not** a keystroke
   saving. Consumer labels print the QR plus the 11-digit manual pairing code; a
   bare 8-digit passcode is rarely printed separately, because the manual code
   already encodes it. "Type 8 digits instead of 11" is mostly not an option the
   user has.

   The real argument for `commission_on_network` is **targeting precision**.
   `commission_with_code` carries the full 12-bit discriminator when the user
   scans a QR, but only the **4-bit short discriminator** when they type the
   11-digit manual code — 16 possible values, so two units of the same model in
   pairing mode at once can collide. `commission_on_network` lets us supply the
   12-bit long discriminator we already have from the advertisement, regardless
   of how the user supplied the secret. Worth doing in 1b for that reason, not
   for typing.

2. **Upstream patch** — STILL OPEN; re-check after the 1.3.0 upgrade.

   Constraint #2 caps this at roughly one newly-surfaced device per minute.
   Acceptable for a home, and §3.5's accumulation hides it.

   **Second symptom of the same stale cache (observed 2026-07-24):** a device you
   just *commissioned* keeps being returned as `CM=1` commissionable, because the
   chip cache is never cleared. Rather than patch the middleware (a fork burden
   `converge_matterjs()` would revert), this is handled entirely in **our** code, two
   layers deep:
   - **IP suppression (proactive).** `Matter.discoverCommissionable` drops any advert
     whose IP matches a fabric node's IP. `get_nodes` carries no IP, but
     `get_node_ip_addresses` does; the fabric-IP set is built from
     `DeviceService.getAllNodes()` + one capped `get_node_ip_addresses` per node, and
     cached on a 5-minute TTL. Zone suffixes (`%wlan0`) are stripped so link-local
     addresses compare too. Matter-specific, so it lives in `Matter.js`, not the
     agnostic manager.
   - **Sticky dismiss (backstop).** For the rare case where the device's IP changed
     (DHCP) after commissioning so the advert no longer matches, a dismissal is
     sticky — it survives continuous re-returns and clears only on a true
     disappear→return (Discovery.js `_scan`).

   Patching the middleware to clear stale discoveries stays an OPTION but is no longer
   needed for this symptom.

   Before deciding to patch: the installed middleware is **1.2.6**, upstream
   stable is **1.3.0**. Re-read `ControllerCommandHandler.handleDiscovery()`
   after upgrading — the `result[result.length - 1]` truncation may already be
   fixed there, which would moot this decision and let the accumulation logic
   collapse to a plain replace.

3. **Foreign open windows** — DECIDED: show them, labelled "Shared from another
   system".

   Correcting §3.6's original wording: these are **not** indistinguishable from
   a virgin device. The `CM` TXT record separates them cleanly —
   `CM=1` is the device's own basic commissioning window (factory-fresh or
   freshly reset), `CM=2` is an Enhanced Commissioning Method window opened by an
   administrator, which means the device is **already commissioned to someone
   else**. So the label is reliable, not a guess.

   The card branches on `is_open_window` (§3.3): `CM=1` reads as a new device,
   `CM=2` reads as shared from another system, with its action worded to match
   ("Add" vs "Accept share" — final wording at build time). The one case still
   needing suppression is a `CM=2` window **we** opened ourselves, which §3.6
   already handles.

4. **Pi-side BLE discovery — a one-line patch, distinct from the proxy.**
   OPEN (recommend for Phase 1c). Verified end-to-end in the matterjs-server and
   matter.js source, not inferred:

   **Why upstream leaves it off (so this isn't re-litigated as "it's broken").**
   It is *not* unimplemented and it was *not* deliberately disabled:
   - **Browse-all is a first-class, intentional path in matter.js.** An empty
     `findBy` maps to a `"*"` wildcard in `#buildCommissionableQueryIdentifier`,
     which drives a real `startScanning()` and returns every `CM 1||2` device,
     woken by a dedicated `"*"` record-waiter. The capability is fully built.
   - **It was never turned on, not turned off.** The `{ onIpNetwork: true }` in
     `handleDiscovery` traces to the initial import; no commit ever removed BLE.
     It simply mirrors matter.js's own library-wide default —
     `collectScanners(discoveryCapabilities = { onIpNetwork: true })`.
   - **IP-only is the correct default for the feature.** Discovery's real jobs —
     already-networked devices and `CM=2` shares — are inherently mDNS events; a
     BLE-only device is by definition not-yet-networked and always `CM=1`.
   - **The design reason is radio contention.** A BLE browse does
     `startScanning()`/`stopScanning()` on the single HCI adapter that
     commissioning also needs; an mDNS browse is cheap and non-exclusive. For a
     long-running middleware that commissions on demand, IP-only avoids ever
     tying up the radio when a commission arrives.
   - **Honest caveat:** BLE discovery is *untested in this fork* (only proxy GATT
     plumbing is tested, not commissionable browse), and `instanceId`/`deviceType`
     identifiers are explicitly unsupported over BLE. So the library path is real
     and deliberate, but enabling it here still needs hardware validation.

   Discovery is IP-only *purely* because `handleDiscovery()`
   ([ControllerCommandHandler.ts](../../matterjs-server/packages/ws-controller/src/controller/ControllerCommandHandler.ts))
   passes `{ onIpNetwork: true }` to `discoverCommissionableDevices()`. The
   underlying `collectScanners(discoveryCapabilities)` includes the BLE scanner
   **iff `discoveryCapabilities.ble` is true**, and that scanner is already in
   the `ScannerSet` at startup whenever `--bluetooth-adapter 0` is set (the
   `@matter/nodejs-ble` import in `loadBleSupport`). The commissioning path
   already passes `ble: this.bleEnabled` and works — proof the scanner is live.

   **The change is one line:** `{ onIpNetwork: true, ble: this.bleEnabled }`.
   No BLE init, no new command, no scanner code, no change to the response type.
   The existing result-mapping is already crash-safe for BLE results — a BLE
   `deviceData` always carries a non-empty `addresses: [{ type: "ble", … }]`,
   `ServerAddress.isIp()` returns false so `.port` is never read, and the absent
   `DT`/`DN`/`T` fields are all `??`/`?.`-guarded.

   This is **not** the proxy. It surfaces factory-fresh devices **only within
   Bluetooth range of the Pi** — which is exactly the range already accepted for
   code commissioning today, so it adds **no new constraint**. The phone proxy
   (Phase 3) remains the answer for *out-of-range* devices.

   Caveats, all read from the BLE scanner source
   ([@matter/protocol/src/common/BleScanner.ts](../../matterjs-server/node_modules/@matter/protocol/src/common/BleScanner.ts)),
   to reflect on the card:
   - **Thinner metadata.** A BLE `deviceData` carries `D` (discriminator), `SD`,
     `VP` (vendor+product) and a BLE address — but **not** `DT` (device type),
     `DN` (name), or `PH`/`PI` (pairing hint). So a BLE card resolves brand +
     product via `get_vendor_names`, but `type_name` takes the fallback and there
     is no pairing instruction. `display_name`'s fallback chain (§3.3) already
     covers this.
   - **`CM` is hardcoded to `1`** over BLE by construction, so BLE discovery only
     ever shows uncommissioned devices — never the `CM=2` "shared" case, which is
     inherently an mDNS (already-networked) event. The two transports are
     complementary, not overlapping.
   - **`deviceIdentifier` is the BLE MAC**, which can rotate; a rotating device
     may briefly appear under two `discovery_id`s despite the scanner's own
     stale-entry de-dup.
   - **Radio contention.** Do not run a BLE discovery scan during an active
     commission (shared adapter) — the manager's existing "skip while
     `_commissioning`" guard (§3.2) covers it.
   - **In `--ble-proxy` mode** this same flag routes discovery through the phone
     scanner, so it needs the phone connected (same as commissioning).
   - The `result[result.length - 1]` truncation (Decision 2) still applies and
     now picks from a *mixed* mDNS+BLE list — raising the value of that patch if
     reliable multi-device surfacing is wanted.

---

## 7. Verification

Server-side, without hardware:

- `discovery.list` returns `[]` with Matter disabled, and does not throw.
- With `matter.enabled=false`, `Discovery.start()` is a no-op — no timer, no log
  spam.
- Killing matterjs-server mid-poll must not produce an unhandled rejection or
  block the interval (the `isConnected()` guard should short-circuit first).
- `Config` patch of `discovery.poll_seconds` re-arms the timer without restart.
- Migration 0007 applies cleanly and `Commands.auditPolicy()` reports no drift
  (every new handler has a policy row).

With hardware — a factory-reset Matter device on Ethernet or an open
commissioning window from another ecosystem is the cheapest real test; a
Thread/WiFi virgin device will **not** appear and that is expected, not a bug.

---

## 8. Bluetooth discovery: tried and removed (2026-11-03)

**The gap.** The network scan cannot find a new device: a sealed Thread or Wi-Fi device
announces only over Bluetooth until commissioning puts it on a network. Over 5 days of
logs: 6,336 scans, 6,325 empty, and the rest were devices already commissioned.

**What was tried.** Our own BlueZ scan of the radio matterjs-server pairs with, reading
service `fff6` (`bluetoothctl scan le` held open, then one `GetManagedObjects` call).
Reading the announcement worked: 8 bytes of service data, little-endian: opcode 0,
discriminator in the low 12 bits, vendor id, product id, flags.

**★★ Why it was removed: it breaks pairing.** matterjs-server's Bluetooth library reads
the radio through a raw socket, so it hears every announcement, including during our
scan. Its scanner keeps each address, and those records age only by its OWN listening
time, which does not pass while it is not scanning. A device re-entering pairing can come
back under a new address (the test button used four in one evening). A commission tries
every matching record and the library connects one at a time, so an old address blocks
the current one until the attempt times out. Seen on a retry, with the button announcing
and heard. After restarting matterjs-server, the same button paired in 18 seconds. There
is no websocket command to clear the records.

**Facts worth keeping.**
- Identify a device by vendor + product + discriminator, never by Bluetooth address.
- Do not use a BlueZ UUID filter: `fff6` is service data, and only unfiltered was proven.
- A Bluetooth `RSSI` is what says a device was heard during the current scan.
- Ending a BlueZ scan may also end another scan on the same radio.
- matterjs-server 1.5.5 returns every device found, so §2.1 #2 is out of date.
- `commission_on_network` is network-only, so a Bluetooth-found device cannot pair by PIN.

**Where this goes.** Replacing matterjs-server with `@matter/main` called directly makes
this `discoveryCapabilities: { ble: true }` on its own scan, which ages records properly.
