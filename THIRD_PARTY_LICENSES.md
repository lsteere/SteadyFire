# Third-Party Licenses & Notices

**Everything in this repository is © 2026 Larry Steere and licensed under the
GNU Affero General Public License v3.0 or later (see [`LICENSE`](LICENSE)),
except the third-party code, artwork, and data listed below.** This file is the
list of exceptions; there is no corresponding inventory of first-party files,
because the rule is the default and the exceptions are the list. Source files
additionally carry the license per-file as an `SPDX-License-Identifier` header.

Third-party license terms are reproduced in full (or, for the Apache-2.0
license, provided in [`licenses/Apache-2.0.txt`](licenses/Apache-2.0.txt)) as
required.

Icon artwork lives in [`client/src/utils/Icons.jsx`](client/src/utils/Icons.jsx)
(inline path data) and as `.svg` files under
[`client/images/icons/`](client/images/icons/) (`system/` for app UI glyphs,
`user/` for user-selectable mode icons). Every one of those glyphs comes from a
single source — Lucide — credited below, with the sole exception of the three
protocol lettermarks noted in the next section. ⚠ Those glyphs are the *only*
artwork here that is third-party: the service artwork and the sounds are
original work, and the next section says so precisely because artwork and audio
are what a reader otherwise assumes was licensed from somewhere.

---

## First-Party Artwork & Audio

The following are **original works created for this project**, © 2026 Larry
Steere, licensed under the AGPL-3.0-or-later like the rest of the repository.
They are called out by name only because artwork and audio are the categories a
downstream reader is most likely to assume were licensed from a third party.

**Service artwork** — [`client/images/service_images/`](client/images/service_images/)
(`*-hot.svg` / `*-cold.svg`, one pair per service type). Original drawings,
authored in Inkscape for this project. These are **not** derived from Lucide or
any other icon set, and share neither their geometry nor their conventions: the
third-party glyphs under `client/images/icons/` are uniform 24×24 line art on
`currentColor`, while these are multicolor artwork on per-drawing canvases.

**Protocol lettermarks** — `matter-logo.svg`, `thread-logo.svg` and
`yolink-logo.svg` in [`client/images/icons/system/`](client/images/icons/system/).
Original generic "M" / "T" / "Y" line-art placeholders drawn in the house style.
They sit in the icon directory but are **not** Lucide glyphs, and they are
deliberately **not** the official Matter, Thread or YoLink logos — those are
trademarks this project has no licence to use. Replacing one of these files with
an official mark would ship a trademark we have no right to ship; see the
comment at the top of each file before touching it.

**Sounds** — the `.wav` files in [`server/sounds/`](server/sounds/). Original
synthesized audio, generated programmatically by additive synthesis; they
contain no third-party recording or sample. They are the output of
[`server/sounds/synth.mjs`](server/sounds/synth.mjs), a first-party build tool
in this repository that regenerates them from oscillators
(`node server/sounds/synth.mjs`) — which is what makes that claim checkable
rather than merely asserted. See [`server/sounds/README.md`](server/sounds/README.md)
for what each sound is and how it was built.

TTS voice models are **not** first-party and are not distributed with this
project — they are downloaded at the operator's direction, and each voice
carries its own license. See `piper_model` in `config.json`.

---

## Piper (speech synthesis) — GPL-3.0, not distributed

Spoken alerts are produced by [piper1-gpl](https://github.com/OHF-Voice/piper1-gpl),
which is **GPL-3.0**. It links espeak-ng (also GPL-3.0) — that linkage is why the
maintained fork carries `gpl` in its name, and it was equally true of the older
`rhasspy/piper` binary whose own source was labelled MIT.

**This project does not redistribute it.** `deploy/setup-tts.sh` installs it from
PyPI on the operator's machine at the operator's direction, and only if they ask
for text-to-speech at all. SteadyFire invokes it over a loopback HTTP socket as a
separate program — no linking, no combined work.

SteadyFire is AGPL-3.0, so GPL-3.0 would be compatible even in a closer
arrangement than this one. Bundling it into a release would nonetheless add
distributor obligations (offering its source, shipping its notices) for no
benefit, which is a deliberate reason not to.

## React, React DOM & Scheduler

The UI is built with [React](https://react.dev) (`react`, `react-dom`, and
`scheduler`, a runtime dependency of `react-dom`), bundled into the built
client. The built bundle itself also carries React's own `@license` banner
comments; the full notice is reproduced here as well since the LICENSE file
those banners point to isn't shipped separately.

```
MIT License

Copyright (c) Facebook, Inc. and its affiliates.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## jsQR

QR code scanning (used for commissioning Matter devices via QR payload) is
provided by [jsQR](https://github.com/cozmo/jsQR), a runtime dependency
bundled into the built client.

```
Copyright (c) jsQR contributors (Cosmo Wolfe, Jeff Nelson)

Licensed under the Apache License, Version 2.0 (the "License");
you may not use these files except in compliance with the License.
The full license text is provided in licenses/Apache-2.0.txt and at
http://www.apache.org/licenses/LICENSE-2.0
```

---

## Lucide

Icon glyphs in this project — the inline path data in
[`client/src/utils/Icons.jsx`](client/src/utils/Icons.jsx) and the `.svg` files
under [`client/images/icons/`](client/images/icons/) — are derived from the
[Lucide](https://lucide.dev) icon set. The original work remains under the
license below.

⚠ This section covers `Icons.jsx` and `client/images/icons/` **only**. It does
not extend to [`client/images/service_images/`](client/images/service_images/),
which is original first-party artwork — see "First-Party Artwork & Audio" above.

The following is Lucide's `LICENSE` file, reproduced verbatim. The icon list
it contains is Lucide's own record of which of *their* icons derive from the
Feather project (MIT) — it is not a list of the icons used by this project.

```
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The following Lucide icons are derived from the Feather project:

airplay, alert-circle, alert-octagon, alert-triangle, aperture, arrow-down-circle, arrow-down-left, arrow-down-right, arrow-down, arrow-left-circle, arrow-left, arrow-right-circle, arrow-right, arrow-up-circle, arrow-up-left, arrow-up-right, arrow-up, at-sign, calendar, cast, check, chevron-down, chevron-left, chevron-right, chevron-up, chevrons-down, chevrons-left, chevrons-right, chevrons-up, circle, clipboard, clock, code, columns, command, compass, corner-down-left, corner-down-right, corner-left-down, corner-left-up, corner-right-down, corner-right-up, corner-up-left, corner-up-right, crosshair, database, divide-circle, divide-square, dollar-sign, download, external-link, feather, frown, hash, headphones, help-circle, info, italic, key, layout, life-buoy, link-2, link, loader, lock, log-in, log-out, maximize, meh, minimize, minimize-2, minus-circle, minus-square, minus, monitor, moon, more-horizontal, more-vertical, move, music, navigation-2, navigation, octagon, pause-circle, percent, plus-circle, plus-square, plus, power, radio, rss, search, server, share, shopping-bag, sidebar, smartphone, smile, square, table-2, tablet, target, terminal, trash-2, trash, triangle, tv, type, upload, x-circle, x-octagon, x-square, x, zoom-in, zoom-out

The MIT License (MIT) (for the icons listed above)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## Matter cluster / device-type / attribute data model

The seed data populating `endpoint_type_dict`, `cluster_dict`, and
`attribute_dict` (shipped in `server/data/migrations/`) is derived from the
Matter data model XML definitions published by the
[connectedhomeip](https://github.com/project-chip/connectedhomeip) project
(Connectivity Standards Alliance), licensed under the Apache License 2.0. The
full license text is provided in
[`licenses/Apache-2.0.txt`](licenses/Apache-2.0.txt) and at
<http://www.apache.org/licenses/LICENSE-2.0>. This project is not affiliated
with or endorsed by the Connectivity Standards Alliance.
