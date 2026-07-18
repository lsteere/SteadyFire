# Troubleshooting

## Slow or delayed device reports (firewall)

**Symptom:** battery-powered or "sleepy" devices (motion/presence sensors,
buttons, door sensors — especially Thread devices) take **30 seconds to
several minutes** to report changes, while "plugged-in" devices respond
instantly. No errors appear in any log. Commands *to* the slow device work
fine; it's only the device's own reports that lag.

Troubleshooting these symptoms may point convincingly at the Thread network,
the device, or the Matter stack, and every one of them may be innocent.

**Cause:** the Matter controller listens on a **random UDP port** that changes
every restart, so a firewall in its default configuration (e.g. `ufw` with
"deny incoming") has no rule that admits device messages. Devices only get
through while the firewall's connection tracking still remembers recent
outbound traffic to them — a window of roughly **2 minutes**. Devices that chat
constantly (plugs, bulbs, switches) keep that window open forever and work
perfectly. Devices that stay quiet to save battery often miss the window, and
the kernel **silently discards their reports** — including their periodic
subscription keepalives and even their attempts to re-establish a secure
session. Nothing is ever logged anywhere, because the Matter software never
receives the packets.

The delayed response you *do* eventually get comes from the controller's own
timeout cycle: when a device's subscription expires (look for
`Subscription … timed out after 5m 39s` repeating in the matterjs-server logs —
that line repeating every cycle is the telltale sign of this problem), the
controller reaches out itself, and the device's stale report rides in on that
exchange.

**Fix:** allow inbound traffic from your devices. For Thread devices, the
simplest safe rule is to accept everything arriving on the Thread radio
interface — only your own commissioned, encrypted Thread mesh exists on it:

```
sudo ufw allow in on wpan0
```

(For firewalld: add `wpan0` to a trusted zone. For raw nftables/iptables:
accept input on `wpan0`.)

If you have quiet **Wi-Fi** Matter devices showing the same symptom, you will
also need to allow inbound UDP from your LAN subnet, since their traffic
arrives on your regular network interface and a port-based rule is impossible
(the controller's port is ephemeral).
