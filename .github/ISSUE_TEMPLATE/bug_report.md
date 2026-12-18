---
name: Bug report
about: Something didn't work as expected
labels: bug
---

<!--
A SECURITY problem? Please don't report it here: issues are public.
Use private reporting instead (see SECURITY.md).
-->

> **⚠ The debug log is the most useful thing you can send.** Most bugs cannot be
> traced from a description alone, and the server's normal log leaves out the
> detail that shows *why*. Before you file this, turn on debug logging, make the
> problem happen again, and paste the log under **Logs** below (the steps are there).

**Versions**
- SteadyFire server (System Maintenance → System card): v
- Schema (same card): v
- matter.js (System Settings → Protocol Adapters → Matter, under Versions; leave blank if Matter is off):

**Install**
- Hardware (e.g. Raspberry Pi 5, 4GB RAM):
- OS (e.g. Raspberry Pi OS 64-bit):
- A fresh install, or updated from an earlier version (which one)?

**Where you used the app** (if the problem was in the app)
- Phone or computer, and browser (e.g. Pixel 8, Chrome):
- The installed app, or a browser tab:
- Home address or remote address? (Just which one, please don't post the address itself):

**The device involved** (if any)
- Make and model:
- Matter or YoLink, and Thread or Wi-Fi if Matter:

**What happened**
A clear description of the problem.

**What you expected**

**Steps to reproduce**
1.
2.

**Logs (with debug logging on)**
Please don't skip this. A report with a debug log can usually be traced; one without it often cannot.

1. In the app: **System Settings → Advanced Tuning → Logging**, switch on **Debug logging**, and press **Save**. No restart is needed.
2. Make the problem happen again. Debug lines start only once the switch is on, so a log from before won't have them.
3. On the server, copy the log from just before you started until just after. Change the times to match:
   ```
   journalctl -u steadyfire-server --since "2026-01-31 08:00" --until "2026-01-31 08:30" -o cat
   ```
4. Paste it here, between the fences below, then switch **Debug logging** off again: it fills the log quickly.

```
(paste the log here)
```

If the problem can't be made to happen again, paste the normal log from around when it happened, and say debug logging was off.
⚠ **Read it before you paste it: this issue is public.** The log names your devices, rooms and people, and if your server has a remote address, the remote-access lines show it. Replace the `….home.steadyfire.net` part and any email addresses with `x`.
