# Security Policy

## Reporting a vulnerability

**Please do not report security problems in a public GitHub issue.** An issue is visible to everyone, including people who could use the problem against someone's home before a fix is out.

Report it privately instead, through GitHub's private vulnerability reporting:

**[Report a vulnerability](https://github.com/lsteere/SteadyFire/security/advisories/new)**

Please include:

- the SteadyFire version (shown on the app's **System** card),
- what an attacker could do, and what access they would need (on the same network, signed in as an ordinary user, etc.),
- steps to reproduce it, if you have them.

## Supported versions

SteadyFire is alpha software. Only the **latest release** receives security fixes; update to it before reporting (see [Updating](README.md#updating)).

## Scope

SteadyFire is designed to be reached **only from inside your home network**, never port-forwarded to the internet (see [Keep it on your home network](README.md#keep-it-on-your-home-network)). Problems that need an attacker on your network are still in scope, and so are problems that let a signed-in user do more than their role allows.

Problems in the devices themselves, their vendors' clouds (for example YoLink), or the [@matter/main](https://github.com/matter-js/matter.js) library belong with those projects. If you are unsure, report it here anyway.

See also the [Disclaimer](DISCLAIMER.md): SteadyFire is not a certified life-safety or security system.

## Securing your install

**Inside the house the connection is not encrypted.** That is a deliberate default: a browser only trusts a certificate for a name it can check, and a home server reached by its IP address has none, so a self-signed certificate would just put a warning on every phone (and stop the app working offline). The cost is that someone already on your Wi-Fi with the right tools could read what the app sends, passwords included. To encrypt it:

- **Tailscale (recommended):** run `sudo tailscale serve --bg http://localhost:8443` on the server and open `https://<server-name>.<your-tailnet>.ts.net` instead. The certificate is a real one, so there's no warning and the app keeps working offline.
- **Your own certificate:** if you have one for a name that points at the server, add `"tls": { "cert_path": "/path/fullchain.pem", "key_path": "/path/privkey.pem" }` to `config.json`, set `invite.public_url` to `https://<that-name>:8443`, and restart. A certificate the server can't read is logged and the app falls back to plain HTTP rather than not starting.

**Sign-in limits.** After 5 failed sign-in attempts within 15 minutes, sign-in is paused for 15 minutes for that email and for that computer or phone. A server restart clears it. The limits are set in the `login` section of `config.json`.
