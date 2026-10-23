# Timer System — Design Decisions

**Date:** 2026-05-22  
**Status:** BUILT (`server/classes/routine/Timer.js`, present since the v0.1.0 initial commit). This is the pre-implementation spec; where it and the code differ, the code is the reference.

---

## Overview

Timers are a standalone entity, separate from the Trigger/Routine system. They give users a simple, direct way to schedule actions on individual devices or groups — either on the fly or as a standing rule permanently attached to a device. The existing `trigger_type = 'duration'` code in `Trigger.js` will be removed entirely and replaced by this system.

---

## Two Timer Types

### 1. Ad-hoc Timer ("Timer")
A one-shot timer set by the user in the moment. It fires once and is then gone.

- **Initiated from:** the device page or group page
- **Context-aware:** if the device is currently ON, the UI offers "Turn OFF in…"; if OFF, it offers "Turn ON in…"
- **Time options:** quick picks (30 min / 1 hr / 2 hr) plus a custom duration and a specific absolute time (e.g., "at 9:00 PM")
- **One-shot only:** recurring behavior is out of scope for timers (see Schedules, future feature)
- **Ephemeral:** exists only until it fires or is cancelled

### 2. Permanent Conditional Timer ("Watch")
A standing rule attached to a device that is always active. It monitors a condition and fires after that condition has been sustained for a configured duration.

- **Example:** "If this door stays open for 10 minutes, send an alert"
- **Configured from:** a dedicated "Watches" section on the device page (treated as a device setting, not a quick action)
- **Recurring option:** the user can configure the watch to repeat at an interval while the condition holds (e.g., alert every 10 minutes until the door closes)
- **Persistent:** always-on, survives server restarts

---

## Shared Behavior

### Auto-cancel on falling edge
If the condition that started a timer is no longer true, the timer cancels automatically.
- Ad-hoc: if the user manually turns a light off before the timer fires, the "turn off" timer cancels. (The condition — light is on — is gone.)
- Watch: if the door closes before the duration elapses, the countdown resets.

### One timer per device service
A device service (endpoint) may have at most one active ad-hoc timer at a time. It may additionally have one Watch. They are separate lanes and do not compete for the same slot.

### Server restart persistence
Both timer types must survive a server restart. All active timer state is stored in the database, including the `fire_at` timestamp (computed at creation time from now + duration). On startup, `Timer.js` reloads all active timers from the DB and reconstructs in-memory state.

---

## Conflict Handling (Watch + Ad-hoc on same device)

Watches and ad-hoc timers live in separate lanes and can coexist. Most apparent conflicts resolve naturally:
- If both fire the same action (e.g., both turn the light off), the first one to fire wins; the second auto-cancels because the condition is already gone.
- A genuine conflict (opposing actions — watch turns off, timer turns on) is possible but uncommon.

**V1 approach:** When a user tries to set an ad-hoc timer on a device that already has a Watch, show an inline warning in the timer panel:
> *"This device has a standing rule: [description]. If this conflicts with your timer, the first to fire will take effect."*

No blocking, no complex conflict detection — just transparent information. The user decides whether to proceed.

---

## User Interface

### Device / Group Page

**Ad-hoc timer:**
- A **"Set Timer"** button is always visible (unless a timer is already active, in which case it shows the active timer with a cancel option)
- Tapping opens a bottom sheet / inline panel with context-aware label ("Turn OFF in…" or "Turn ON in…")
- Quick-pick options: 30 min · 1 hr · 2 hr · Custom duration · Specific time
- If a Watch exists on this device, an inline note appears in the panel (see Conflict Handling above)

**Permanent Watches:**
- A **"Watches"** section lower on the device page, styled as a settings area
- User configures: condition, duration, action, and optionally a repeat interval
- Existing watches are listed with edit and delete options

### Home Page — Active Timer Dashboard
- A card at the top of the home page, visible only when at least one timer is active
- Shows all in-flight timers and any Watches that are currently counting down
- Each entry displays: device/group name · action · time remaining (live countdown)
- One-tap cancel per entry
- One-tap to open the device page for that entry

---

## What Gets Removed

- `trigger_type = 'duration'` column and all related logic in `Trigger.js`
- `duration_minutes` column on the trigger table
- `DURATION_WATCH` in-memory map and `_pollDurationWatches()` polling loop
- `_handleDurationTrigger()` handler

These are fully replaced by the new `Timer.js` class and its associated DB table.

---

## Out of Scope (Future)

- **Recurring schedules** (e.g., "turn off every night at 9pm") — this belongs in a future Schedule feature, not in Timers
- **Multiple ad-hoc timers per device** — not supported in V1
- **Routine-based timer actions** — V1 timers fire direct commands (on/off); linking to a full Routine is a future enhancement
