# Third-Party Licenses & Notices

**Everything in this repository is © 2026 Larry Steere and licensed under the
GNU Affero General Public License v3.0 or later (see [`LICENSE.md`](LICENSE.md)), except:**

- **three files of the project's own, which are under the MIT License instead**
  (see [`licenses/MIT.txt`](licenses/MIT.txt)): `server/classes/client/tunnel/Protocol.js`,
  `server/classes/client/tunnel/Acme.js` and `shared/Brand.js`. They are shared
  with the remote-access relay, a separate program. The MIT terms cover those
  three files only;
- **the third-party code, artwork, fonts, and data listed below.**

Source files additionally carry the license per-file as an
`SPDX-License-Identifier` header.

Third-party license terms are reproduced in full (or, for the Apache-2.0 license, provided in [`licenses/Apache-2.0.txt`](licenses/Apache-2.0.txt)) as
required.

Icon artwork lives in [`client/src/utils/Icons.jsx`](client/src/utils/Icons.jsx)
(inline path data) and as `.svg` files under
[`client/images/icons/`](client/images/icons/) (`system/` for app UI glyphs,
`user/` for user-selectable mode icons). Every one of those glyphs comes from a
single source — Lucide — credited below, with the sole exception of the three
protocol lettermarks noted in the next section. ⚠ Those glyphs are the *only*
artwork here that is third-party: the service artwork and the sounds are
original work.

---

## First-Party Artwork & Audio

The following are **original works created for this project**, © 2026 Larry Steere, licensed under the AGPL-3.0-or-later like the rest of the repository.

**Service artwork** — [`client/images/service_images/`](client/images/service_images/)
(`*-hot.svg` / `*-cold.svg`, one pair per service type). Original drawings,
authored in Inkscape for this project. 

**Protocol lettermarks** — `matter-logo.svg`, `thread-logo.svg` and
`yolink-logo.svg` in [`client/images/icons/system/`](client/images/icons/system/).
Original generic "Ma" / "Th" / "Yo" line-art placeholders drawn in the house style.
They sit in the icon directory but are **not** Lucide glyphs, and they are **not** the official Matter, Thread or YoLink logos 

**Sounds** — the `.wav` files in [`server/sounds/`](server/sounds/). Original
synthesized audio, generated programmatically by additive synthesis; they
contain no third-party recording or sample. They are the output of
[`server/sounds/synth.mjs`](server/sounds/synth.mjs), a first-party build tool
in this repository that regenerates them from oscillators
(`node server/sounds/synth.mjs`). See [`server/sounds/README.md`](server/sounds/README.md)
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

**This project does not redistribute it.** `deploy/setup-tts.sh` installs it from PyPI on the operator's machine at the operator's direction, and only if they ask
for text-to-speech at all. SteadyFire invokes it over a loopback HTTP socket as a separate program — no linking, no combined work.

## @matter/main (Matter) — Apache-2.0, not distributed

Matter devices are reached through the [@matter/main](https://github.com/matter-js/matter.js)
library and its `@matter/*` packages, which are **Apache-2.0**. Matter starts switched
off and is switched on in the app; the packages are installed either way.

**This project does not redistribute them.** The release tarball carries no `node_modules`;
`npm install` fetches them from npm on the operator's machine, at the exact versions pinned in
`server/package.json`, with their own licenses and notices.

## rpi-clone (bootable backups) — BSD-3-Clause, not distributed

Bootable backups are copied by [rpi-clone](https://github.com/geerlingguy/rpi-clone)
(the maintained fork of Bill Wilson's original), which is **BSD-3-Clause**.

**This project does not redistribute it.** On a Raspberry Pi whose operator opts
in, `deploy/setup-backup.sh` downloads it from upstream at a pinned commit (and
`deploy/update.sh` refreshes it there), checks it against a pinned checksum, and keep it in `/usr/local/lib/steadyfire/`. SteadyFire
runs it as a separate program — no linking, no combined work.

## OpenThread Border Router (Thread) — BSD-3-Clause, distributed as a separate download

A server's own Thread border router is [OpenThread Border Router](https://github.com/openthread/ot-br-posix)
(ot-br-posix, with [OpenThread](https://github.com/openthread/openthread) inside it).

**This project builds it, unmodified, and distributes the build** — not in the repository or the
server release, but as the files of this repository's `otbr-v<version>` releases, which
`deploy/setup-otbr.sh` downloads, on a machine whose operator opts in, and checks against a pinned
checksum. [`scripts/build-otbr.sh`](scripts/build-otbr.sh) builds it on GitHub Actions
([`.github/workflows/otbr.yml`](.github/workflows/otbr.yml)) from upstream's monthly release at a
pinned commit; its source is upstream's at that commit, which every build names in its `BUILD`
file. SteadyFire talks to it only over its REST API on loopback, as a separate program — no
linking, no combined work.

Besides the two programs, each build carries upstream's own scripts from the same commit, which set
up the machine's networking for the border router. One of them, `script/host-setup`, is upstream's
`script/setup` with its two lines that remove and build the border router (`otbr_uninstall`,
`otbr_install`) taken out, since the build is already made; it keeps upstream's copyright notice
and license terms.

Each build carries the full license texts of what is compiled into it in its `LICENSES/`
folder, with upstream's `NOTICE`:

- OpenThread Border Router — Copyright (c) 2017, The OpenThread Authors. **BSD-3-Clause**.
- OpenThread — Copyright (c) 2016, The OpenThread Authors. **BSD-3-Clause**.
- [Mbed TLS](https://github.com/Mbed-TLS/mbedtls) — Copyright The Mbed TLS Contributors.
  Offered under Apache-2.0 OR GPL-2.0-or-later; distributed here under **Apache-2.0**
  ([`licenses/Apache-2.0.txt`](licenses/Apache-2.0.txt)).
- [cJSON](https://github.com/DaveGamble/cJSON) — Copyright (c) 2009-2017 Dave Gamble and cJSON
  contributors. **MIT**.
- [cpp-httplib](https://github.com/yhirose/cpp-httplib) — Copyright (c) 2017 yhirose. **MIT**.

## React, React DOM & Scheduler

The UI is built with [React](https://react.dev) (`react`, `react-dom`, and
`scheduler`, a runtime dependency of `react-dom`), bundled into the built
client. The built bundle itself also carries React's own `@license` banner
comments; the full notice is reproduced here as well since the LICENSE file
those banners point to isn't shipped separately.

> MIT License
>
> Copyright (c) Facebook, Inc. and its affiliates.
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

---

## jsQR

QR code scanning (used for commissioning Matter devices via QR payload) is
provided by [jsQR](https://github.com/cozmo/jsQR), a runtime dependency
bundled into the built client.

> Copyright (c) jsQR contributors (Cosmo Wolfe, Jeff Nelson)
>
> Licensed under the Apache License, Version 2.0 (the "License");
> you may not use these files except in compliance with the License.
> The full license text is provided in licenses/Apache-2.0.txt and at
> http://www.apache.org/licenses/LICENSE-2.0

---

## In the SteadyFire Helper (Android app)

The helper app, `client/dist/helper/steadyfire-helper.apk` in a release, is this project's own
code ([`helper/android/`](helper/android/)), under the AGPL like the rest. The app carries its own
copy of these notices and of the license texts (its **Licenses** screen;
`helper/android/app/src/main/assets/`). The following is compiled into it:

- [OkHttp](https://square.github.io/okhttp/) and [Okio](https://square.github.io/okio/), © Square, Inc.
- the [Kotlin](https://kotlinlang.org) standard library, © JetBrains s.r.o. and Kotlin contributors
- [AndroidX](https://developer.android.com/jetpack/androidx) Startup, Tracing and Annotation, © The Android Open Source Project

> Licensed under the Apache License, Version 2.0 (the "License");
> you may not use these files except in compliance with the License.
> The full license text is provided in licenses/Apache-2.0.txt and at
> http://www.apache.org/licenses/LICENSE-2.0

OkHttp brings the [Public Suffix List](https://publicsuffix.org), its comments removed and its rules sorted, as
`assets/PublicSuffixDatabase.list` inside the app. It is available under the
[Mozilla Public License 2.0](https://www.mozilla.org/MPL/2.0/); its source is
<https://publicsuffix.org/list/public_suffix_list.dat>.

---

## Barlow (typeface) — OFL-1.1

The app's typeface, [Barlow](https://github.com/jpt/barlow), is bundled as
`.woff2` files in [`client/src/fonts/`](client/src/fonts/) (Google Fonts' v13
latin and latin-ext subsets) and served by this server, never by a font host.
The full license is [`client/src/fonts/OFL.txt`](client/src/fonts/OFL.txt).

> Copyright 2017 The Barlow Project Authors (https://github.com/jpt/barlow)
>
> This Font Software is licensed under the SIL Open Font License, Version 1.1.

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

> ISC License
>
> Copyright (c) 2026 Lucide Icons and Contributors
>
> Permission to use, copy, modify, and/or distribute this software for any
> purpose with or without fee is hereby granted, provided that the above
> copyright notice and this permission notice appear in all copies.
>
> THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
> WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
> MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
> ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
> WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
> ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
> OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
>
> ---
>
> The following Lucide icons are derived from the Feather project:
>
> airplay, alert-circle, alert-octagon, alert-triangle, aperture, arrow-down-circle, arrow-down-left, arrow-down-right, arrow-down, arrow-left-circle, arrow-left, arrow-right-circle, arrow-right, arrow-up-circle, arrow-up-left, arrow-up-right, arrow-up, at-sign, calendar, cast, check, chevron-down, chevron-left, chevron-right, chevron-up, chevrons-down, chevrons-left, chevrons-right, chevrons-up, circle, clipboard, clock, code, columns, command, compass, corner-down-left, corner-down-right, corner-left-down, corner-left-up, corner-right-down, corner-right-up, corner-up-left, corner-up-right, crosshair, database, divide-circle, divide-square, dollar-sign, download, external-link, feather, frown, hash, headphones, help-circle, info, italic, key, layout, life-buoy, link-2, link, loader, lock, log-in, log-out, maximize, meh, minimize, minimize-2, minus-circle, minus-square, minus, monitor, moon, more-horizontal, more-vertical, move, music, navigation-2, navigation, octagon, pause-circle, percent, plus-circle, plus-square, plus, power, radio, rss, search, server, share, shopping-bag, sidebar, smartphone, smile, square, table-2, tablet, target, terminal, trash-2, trash, triangle, tv, type, upload, x-circle, x-octagon, x-square, x, zoom-in, zoom-out
>
> The MIT License (MIT) (for the icons listed above)
>
> Copyright (c) 2013-present Cole Bemis
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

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
