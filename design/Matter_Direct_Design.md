# Replacing matterjs-server with @matter/main — Design

Status: **DECIDED 2026-11-03, proof not started.** The renames are done (`1607253`).
Nothing below is built. The next step is the proof in §5, which needs a go before each
live step.

---

## 1. The decision

Remove matterjs-server. `MatterAdapter.js` calls the `@matter/main` library directly, in
the same process.

The user's reasons:
- Its data model is an extra layer we do not need, and they have wanted it gone for a long
  time.
- It is bloated: it takes about 10 times longer to install than SteadyFire.
- Re-pairing devices is acceptable to them.

What brought it to a head: Bluetooth discovery of new devices is one setting inside
matterjs-server, and we do not patch it, so a dependency we cannot change was blocking a
feature (`Discovery_Design.md` §8).

**Naming.** The library is always written `@matter/main`, never "matter.js". Our file is
`MatterAdapter.js`.

**Not on the table.**
- Writing the Matter protocol ourselves. The library is about 370,000 lines, much of it
  apparently generated definitions.
- The C++ SDK or python-matter-server, which were tried and rejected.
- A separate process speaking the same websocket commands. It would keep the model the
  user wants gone.

---

## 2. What goes away and what does not

A device value today:

```
device → @matter/main → matterjs-server's cache → its converter
       → websocket JSON → MatterAdapter parses it → our flat model
```

| Model | Outcome |
|---|---|
| matterjs-server's (`"1/6/0"` path strings, JSON format, cache, python-matter-server compatibility) | Gone |
| The library's internal node and behavior model | Stays inside the library. Its read paths and change events appear to use plain numbers, so we should not need its names. Confirm in the proof |
| Matter's endpoint / cluster / attribute numbers | Stays. It is the protocol, and our cids already use it |

Deleted with it: `converge_matterjs`, `set_matterjs_env`, `ensure_matterjs_loopback`,
`ensure_matterjs_time_sync`, `restart_running_matterjs`, the systemd unit and template, the
`matterjsServer` peg, `matterjs.env`, port 5580 (no authentication today), and about 150
references across `deploy/` and the code. Each needs reading, not a blind delete: the
backup's stop and start of Matter, `BluetoothChoice`'s restart, HealthMonitor's Matter
checks, `Verify.js` and the sudoers rule all depend on the service.

**Stays:** `setcap` on the node binary, because the library's Bluetooth client uses a raw
HCI socket. `host/ThreadBorderRouter.js` talks to the border router directly, so this work
does not touch it. `@matter/thread-br-client` exists (about 10,700 lines), but do not swap
it in: ours holds fixes for real devices.

---

## 3. What we use today

18 websocket commands, which is what has to be replaced:

| Job | Commands | Difficulty |
|---|---|---|
| Start, load the fabric | `server_info`, `start_listening` | Small, riskiest |
| Device list and structure | `get_nodes`, `get_node` | Medium |
| Read, write, command | `read_attribute`, `write_attribute`, `device_command` | Small to medium |
| Commissioning | `commission_with_code`, `commission_on_network`, `set_wifi_credentials`, `set_thread_dataset`, `get_all_credentials` | Medium |
| Firmware | `check_node_update`, `update_node` | Medium |
| Other | `remove_node`, `get_node_ip_addresses`, `get_vendor_names`, `discover_commissionable_nodes` | Small |

Events to replace: `attribute_updated`, `node_added`, `node_removed`, `node_updated`,
`endpoint_added`, `endpoint_removed`, `node_event`, `server_info_updated`. **Live updates,
reconnecting and sleepy devices are the hard part.**

Also needed, with no command of its own: time sync (`ENABLE_TIME_SYNC=true` today), the OTA
provider, and polling for legacy Eve devices if any are owned.

Where to read how it is done: `~/matterjs-server/packages/ws-controller/src/controller/`,
mainly `ControllerCommandHandler.ts` and `MatterController.ts`. Its camera code, dashboard
and Bluetooth proxy are not needed.

Rough estimate, not measured: 3,000 to 5,000 lines of ours, a few weeks of focused work,
then a longer period of running it to find what upstream had already solved.

---

## 4. Measured

| | matterjs-server | `@matter/main` + `@matter/nodejs-ble` |
|---|---|---|
| Packages | About 700 | 103 |
| Disk | 644 MB | About 157 MB |
| Build step | Compiles the repo, bundles the dashboard | None |
| Install | The user's 10× | 19 s in one test |

The 19 s is flattering: it ran on a RAM disk with install scripts skipped, possibly with
cached downloads. Do not quote a `du` figure taken in a tmpfs scratch folder: tiny files
inflate it (486 MB there). Most of the 644 MB is dashboard and build tooling.

matterjs-server uses about 230 MB of memory, and much of that is probably the library, so
do not expect a large saving. After a matterjs-server restart, 4 devices reconnected within
about 10 seconds (one measurement, no sleepy devices checked).

---

## 5. The proof (next step)

Run from a scratch folder with no changes to the app. **Stop and ask before steps 2 and 3:
both affect live devices.**

1. Write a small program using `@matter/main` directly.
2. Remove the spare Ikea button from SteadyFire (node 66 on the dev box). Pair it with the
   program, then read it, send it a command and watch live updates. Pairing needs
   matterjs-server off the Bluetooth radio, so that may mean stopping it for a few minutes.
3. Back up `matter_data`, stop matterjs-server, and check whether the existing fabric loads
   and devices connect without re-pairing. Matter devices are offline during this step.
   matterjs-server is restored afterwards either way.

**What the proof must answer.**
- Can we stay on numeric paths and never touch the library's named behaviors?
- What do values look like straight from the library?
- Does the existing storage load? It lives in `matter_data/` (`server-1-fff1`, `config`,
  `certificates`, `ota`, `vendors`), and the server id has the form
  `server-<hex fabric>-<hex vendor>`.

---

## 6. Known risks

- **Upstream's fixes.** The biggest loss. `ControllerCommandHandler.ts` changed by about
  1,580 lines added and 570 removed between v1.4.0 and v1.5.5, in under 3 months, and that
  layer's fixes become ours to find. Home Assistant's move to a matter.js-based server means
  many other homes test the code we are leaving.
- **Library churn.** It is version 0.18, so updates can break us.
- **Value handling is the likeliest source of bugs.** `MatterAdapter` is built around how
  values look on the websocket: octet strings as Base64 (lock PINs among them) and struct
  field shapes. They will look different straight from the library.
- **A new fabric changes every Matter cid.** `RemapService` works within one fabric, so
  watches and routines would need re-pointing. Keeping the fabric avoids this, and is
  probably cheap because the library owns most of the stored data. Try it first. Re-pairing
  is the fallback.
- **A factory reset wipes lock access codes.**
- **One process.** A crash in the library, including its native Bluetooth code, takes the
  whole app down, and a `steadyfire-server` restart drops every device connection. Move it
  to a worker later if this becomes a problem. Do not build that up front.
- **The Android BLE proxy** (parked) relies on matterjs-server's `--ble-proxy` mode, so that
  plan needs rethinking.
- **Other servers.** The alpha installs and the remote Pi would need the same migration. The
  remote Pi stays read-only until a release reaches it.
- **Native install.** The Bluetooth client has native code. Whether it installs cleanly on
  every supported Linux is untested.

---

## 7. What it unlocks

**Bluetooth discovery.** `discoveryCapabilities: { ble: true }` on the library's own scan,
so it ages old addresses properly (`Discovery_Design.md` §8). The library still connects one
device at a time, so a stale address could still hold up a pairing, but it should be much
rarer. Check how that behaves when building it.

---

## 8. Small items still open

Neither depends on this project:
- **One code field on every discovered card.** Cards found on the network still offer only
  the 8-digit PIN or a QR scan, and over plain HTTP only the PIN, which is rarely printed.
  They should take the 11-digit code too.
- **Setup code in the logs.** `MatterAdapter.commissionWithCode` writes the full code at INFO.
  Mask it.
