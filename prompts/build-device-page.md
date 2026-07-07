# Build: Device Detail Page

## Project Overview

This is a protocol-agnostic home automation platform built on Node.js. The client is a React PWA. Communication between client and server is over WebSocket using a request/response pattern defined in `shared/Shared.js`.

**Key naming rule — strictly enforced:**
- In user-facing UI: "Device" = physical hardware, "Service" = what it does
- In code/database: "Node" = physical hardware, "Endpoint" = a capability
- Never use "node" or "endpoint" in UI-facing strings

---

## What To Build

### Overview

Currently, tapping the left side of a device card opens the Device Control page directly. We are inserting a new **Device Detail Page** between the device list and the control page. The left-side tap now opens the Device Detail Page. The Device Detail Page has a button linking to the Device Control page.

---

## Files To Read First (required context)

Read all of these before writing any code:

```
shared/Shared.js                              — all commands, events, message builders
server/classes/client/Commands.js             — all server-side command handlers
client/src/App.jsx                            — page stack navigation, all state
client/src/components/formatDevice.jsx        — device card patterns, EndpointIcon, ProtoBadge, getEndpointIcon
client/src/components/_bottomSheet.jsx        — bottom sheet component (use for location picker)
client/src/components/pageDeviceControl.jsx   — existing control page (the page we link TO)
client/src/components/pageDevices.jsx         — device list, onControl / onProperties callbacks
client/src/utils/helpers.js                   — UTILITY_CLUSTERS, formatAttributeValue, getEndpointIcon, applyClusterStateToDevices
schema.sql                                    — device, device_service, event_log table definitions
```

---

## Server-Side Changes

### 1. Add to `shared/Shared.js` — COMMANDS

```js
DEVICE_GET:             'device.get',
DEVICE_UPDATE:          'device.update',
DEVICE_IDENTIFY:        'device.identify',
DEVICE_GET_EVENTS:      'device.getEvents',
```

### 2. Add to `server/classes/client/Commands.js`

**`DEVICE_GET`** — fetch a single device and its services (with primary_attrs), matching the shape returned by `DEVICE_GET_ALL` but for one device.
- Params: `{ device_cid }`
- Returns: `{ device }` — same shape as one entry from `DEVICE_GET_ALL`

**`DEVICE_UPDATE`** — update `user_name` and/or `location_id` on the `device` table.
- Params: `{ device_cid, user_name?, location_id? }`
- Patch the `device` table row.
- Returns: `{ device }` — the updated device record.
- After saving, broadcast `EVENTS.DEVICE_UPDATED` with the updated device so the device list card refreshes.

**`DEVICE_IDENTIFY`** — trigger the Matter Identify command on a node.
- Params: `{ node_cid, duration? }` (duration defaults to 10 seconds)
- Find the node's first user-facing endpoint that has the Identify cluster (cluster_id = 3).
- Send the Identify command via the protocol adapter: `app.Matter.sendCommand(node_id, endpoint_id, 3, 0, { identify_time: duration })`.
- If no Identify cluster is found, throw `ERRORS.COMMAND_FAILED`.
- Returns: `{ duration }` — the duration that was sent (so the client can start its countdown).

**`DEVICE_GET_EVENTS`** — query the `event_log` table for events related to a device.
- Params: `{ node_cid, limit?: 50, offset?: 0 }`
- Query: `SELECT * FROM event_log WHERE target_cid LIKE ? ORDER BY timestamp DESC LIMIT ? OFFSET ?` using `node_cid + '.%'` as the pattern (also match the node_cid itself with an OR).
- Returns: `{ events: [...], total: N }`

---

## Client-Side Changes

### 3. New file: `client/src/components/pageDevice.jsx`

This is the Device Detail Page. It is a full-screen slide-in (same pattern as `pageDeviceControl.jsx` and `pageDeviceProperties.jsx`).

**Props:**
```js
{ open, device_cid, send, locations, onClose, onOpenControl, onClusterStateChange }
```

**On open:** call `DEVICE_GET` to load the device. Attach WebSocket listener for live `CLUSTER_STATE_CHANGE` events scoped to this device (patch using `applyClusterStateToDevices` from helpers.js). Also call `DEVICE_GET_EVENTS` to load initial event history.

**Layout — top to bottom:**

#### Header
Use the existing `<Header>` component with title = device name (or "Device"). Include a close button (calls `onClose`).

#### Name Row
- Display `device.user_name` or the first service's `endpoint_type_name` as fallback (same logic as `deviceLabel()` in formatDevice.jsx).
- Inline edit: a pencil/edit icon next to the name. Tapping switches to an `<input>` field. Confirm with a checkmark (or Enter key) calls `DEVICE_UPDATE` with the new name, then patches local state. Cancel with Escape or an X icon.

#### Location Row
- Display the current location path (build it the same way as `locationName` in `formatDevice.jsx` — walk parent chain, join with ` › `).
- Tapping opens a `<BottomSheet>` with all available locations as options (plus a "— No location —" option).
- On select: call `DEVICE_UPDATE` with the new `location_id`, close the sheet, patch local state.
- The BottomSheet options shape: `[{ value: null, label: '— No location —' }, ...locations.map(l => ({ value: l.location_id, label: fullPath }))]`
- Pass `searchable={true}` to the BottomSheet since location lists can get long.

#### Info Row
- Protocol badge (reuse `ProtoBadge` from `formatDevice.jsx` or copy the pattern — Matter logo image, raw text for others).
- RSSI icon (reuse `<WifiIcon>` component) — only show if `device.wifi_rssi != null`.
- Identify button — only show if the device is online AND has any service with cluster 3 in its cluster list. Label: "Identify". On click: call `DEVICE_IDENTIFY`, then start a 10-second countdown shown next to the button (e.g. "Identifying… 9s"). Use `setInterval` for the countdown, clear it when it hits 0. Disable the button while identifying.

#### Device Image / Service Icons
- Reuse exactly the same `EndpointIcon` component and `getEndpointIcon` logic from `formatDevice.jsx`.
- For each service on the device, render its icon.
- OnOff services (cluster 6 present in primary_attrs): make the icon tappable as a toggle, same as the device card. Call `CLUSTER_TOGGLE`.
- Show the thermostat overlay temperature if applicable (same logic as the device card).
- Primary attribute value(s): render below the icons using `formatAttributeValue` — same display logic as the device card's `valueServices`.

#### Controls Link
- A tappable row / button: "Controls →" (or similar).
- On tap: calls `onOpenControl()` which is wired in App.jsx to push the control page.
- Only show if device is online.

#### Event Log
- A scrollable container at the bottom of the page (fixed max-height, overflow-y: auto, e.g. `max-height: 40vh`).
- Section header: "Event Log"
- Events grouped by date. Each date group has a header (e.g. "Today", "Yesterday", or formatted date for older).
- Within each group, events are listed newest-first.
- Each event row shows: time (HH:MM:SS), event_type badge, target_cid (shortened — just the last 2-3 segments), new_value if present.
- Initial load from `DEVICE_GET_EVENTS` (limit 50). "Load more" button at the bottom fetches the next page (offset += 50) and appends.
- Live events: as `CLUSTER_STATE_CHANGE` events arrive for this device, prepend them to the top of today's group. Deduplicate by event_id.
- Show a "No events yet" empty state if the list is empty.

---

### 4. New file: `client/src/components/pageDevice.module.css`

Add styles for the device detail page. Follow the existing CSS variable conventions (`--bg`, `--surface`, `--text`, `--text-muted`, `--border`, `--primary-value`, etc.) used throughout the app. Do not hardcode colors.

---

### 5. Modify `client/src/App.jsx`

**Add imports:**
```js
import DeviceDetailPage from './components/pageDevice.jsx';
```

**Add page stack entry:**
```js
const deviceOpen = currentPage.page === 'device';
```

**Change `onControl` callback in `<DevicePage>`:**
```js
// BEFORE:
onControl={(node_cid, endpoint_cid) =>
    pushPage({ page: 'control', node_cid, endpoint_cid: endpoint_cid ?? null })
}

// AFTER:
onControl={(node_cid, ep_filter) =>
    pushPage({ page: 'device', node_cid, ep_filter: ep_filter ?? null })
}
```

**Add ref for device page live patch:**
```js
const devicePatchRef = useRef(null);
```

**Wire `CLUSTER_STATE_CHANGE` to patch the device page** (alongside existing propsPatchRef and controlPatchRef):
```js
devicePatchRef.current?.(data, parsed);
```

**Add `<DeviceDetailPage>` to the render**, wired to open the control page when "Controls →" is tapped:
```jsx
<DeviceDetailPage
    open={deviceOpen}
    device_cid={currentPage.device_cid ?? null}
    send={send}
    locations={locations}
    onClose={popPage}
    onOpenControl={() => pushPage({
        page:         'control',
        node_cid:     currentPage.node_cid,
        endpoint_cid: currentPage.ep_filter ?? null,
    })}
    onClusterStateChange={devicePatchRef}
/>
```

**Note:** The `device_cid` needs to be resolved from `node_cid` when pushing the device page. Either pass both `node_cid` and `ep_filter` in the page descriptor and let `pageDevice.jsx` use `node_cid` to fetch (via `DEVICE_GET`), or look up `device_cid` from the devices list at push time. The simpler path is to include `node_cid` in the page descriptor and have `DEVICE_GET` accept either `device_cid` or `node_cid` as a lookup key.

---

### 6. Modify `client/src/components/pageDevices.jsx`

The `onControl` callback is already passed from App.jsx — no change needed here. The navigation change is entirely in App.jsx.

---

## Patterns To Follow

- **No hardcoded colors** — always use CSS variables.
- **PascalCase** for React components, **camelCase** for functions, **snake_case** for data.
- **BottomSheet** for any picker/selector (location, etc.) — see `_bottomSheet.jsx`.
- **useBodyScrollLock(open)** at the top of every full-screen page.
- **`if (!open) return null`** guard on every overlay/page component.
- **Inline editing pattern** — tap to edit, confirm to save, cancel to restore. Do not use form-level Save buttons for individual fields.
- **Error/loading states** — always handle loading and error the same way as existing pages (e.g. `pageDeviceControl.jsx`).
- **Live state patches** — exposed via ref (same pattern as `controlPatchRef` / `propsPatchRef` in App.jsx).
- **Don't duplicate** — reuse `EndpointIcon`, `ProtoBadge`, `WifiIcon`, `deviceLabel`, `getEndpointIcon`, `formatAttributeValue`, `UTILITY_CLUSTERS` from existing files.

---

## Things To NOT Do

- Do not put Matter-specific logic outside `Matter.js`.
- Do not hardcode values — use what the server sends.
- Do not use the word "node" or "endpoint" in any user-visible string.
- Do not add a page-level Save button — save each field inline on confirm.
- Do not use `localStorage` or `sessionStorage` in components.
- Do not create a separate page per device type — this page is fully generic.
