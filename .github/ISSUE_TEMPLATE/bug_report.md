---
name: Bug report
about: Something didn't work as expected
labels: bug
---

<!--
A SECURITY problem? Please don't report it here: issues are public.
Use private reporting instead (see SECURITY.md).
-->

**Versions**
- SteadyFire server (System Monitor → System card): v
- Schema (same card): v
- @matter/main (Server Config → Matter Protocol; leave blank if Matter is off):

**Install**
- Hardware (e.g. Raspberry Pi 5, 4GB RAM):
- OS (e.g. Raspberry Pi OS 64-bit):
- A fresh install, or updated from an earlier version (which one)?

**Where you used the app** (if the problem was in the app)
- Phone or computer, and browser (e.g. Pixel 8, Chrome):
- The installed app, or a browser tab:
- The home address (e.g. `http://192.168.1.20:8443`) or the remote address (`https://….home.steadyfire.net`):

**The device involved** (if any)
- Make and model:
- Matter or YoLink, and Thread or Wi-Fi if Matter:

**What happened**
A clear description of the problem.

**What you expected**

**Steps to reproduce**
1.
2.

**Logs**
If relevant, paste the server's log from around when it happened. Change the time to just before the problem:
```
journalctl -u steadyfire-server --since "2026-01-31 08:00" --until "2026-01-31 08:30" -o cat
```
⚠ **Read it before you paste it: this issue is public.** The log names your devices, rooms and people, and the remote-access lines name your house's remote address. Replace your house name (the `….home.steadyfire.net` part) and any email addresses with `x`.
