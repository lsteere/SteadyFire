# Security Policy

## Reporting a vulnerability

**Please do not report security problems in a public GitHub issue.** An issue is visible to everyone, including people who could use the problem against someone's home before a fix is out.

Report it privately instead, through GitHub's private vulnerability reporting:

**[Report a vulnerability](https://github.com/lsteere/SteadyFire/security/advisories/new)**

Please include:

- the SteadyFire version (shown on the app's **System** card),
- what an attacker could do, and what access they would need (on the same network, signed in as an ordinary user, etc.),
- steps to reproduce it, if you have them.

You can expect an acknowledgement within a week. SteadyFire is maintained by one person, so a fix may take longer — you will be kept informed, and credited in the release notes unless you would rather not be.

## Supported versions

SteadyFire is alpha software. Only the **latest release** receives security fixes; update to it before reporting (see [Updating](README.md#updating)).

## Scope

SteadyFire is designed to be reached **only from inside your home network**, never port-forwarded to the internet (see [Keep it on your home network](README.md#keep-it-on-your-home-network)). Problems that need an attacker on your network are still in scope, and so are problems that let a signed-in user do more than their role allows.

Problems in the devices themselves, their vendors' clouds (for example YoLink), or [matterjs-server](https://github.com/matter-js/matterjs-server) belong with those projects. If you are unsure, report it here anyway.

See also the [Disclaimer](DISCLAIMER.md): SteadyFire is not a certified life-safety or security system.
