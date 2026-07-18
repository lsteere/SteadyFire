# Third-Party Licenses & Notices

This project bundles code, artwork, and data from the third parties listed
below. Their license terms are reproduced in full (or, for the Apache-2.0
license, provided in [`licenses/Apache-2.0.txt`](licenses/Apache-2.0.txt)) as
required.

Icon artwork lives in [`client/src/utils/Icons.jsx`](client/src/utils/Icons.jsx)
(inline path data) and as `.svg` files under
[`client/images/icons/`](client/images/icons/) (`system/` for app UI glyphs,
`user/` for user-selectable mode icons). The source of each icon set is
credited below.

---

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

Most of the UI glyph artwork — both the inline path data in
[`client/src/utils/Icons.jsx`](client/src/utils/Icons.jsx) and the `.svg`
files under [`client/images/icons/`](client/images/icons/) (e.g. the system
glyphs and the `car` / `sunset` mode icons) — is derived from the
[Lucide](https://lucide.dev) icon set. The original work remains under the
license below. A subset of Lucide icons is itself derived from the Feather
project (MIT), whose notice is included.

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

## Bootstrap Icons

The `sunrise` mode icon
([`client/images/icons/user/sunrise.svg`](client/images/icons/user/sunrise.svg))
is from [Bootstrap Icons](https://icons.getbootstrap.com).

```
The MIT License (MIT)

Copyright (c) 2019-2024 The Bootstrap Authors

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

## Microsoft Fluent UI System Icons

The `airplane-take-off` mode icon
([`client/images/icons/user/airplane-take-off.svg`](client/images/icons/user/airplane-take-off.svg))
is from [Fluent UI System Icons](https://github.com/microsoft/fluentui-system-icons).

```
The MIT License (MIT)

Copyright (c) 2020 Microsoft Corporation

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

## Iconscout Unicons

The `sleep` mode icon
([`client/images/icons/user/sleep.svg`](client/images/icons/user/sleep.svg))
is from the [Unicons](https://github.com/Iconscout/unicons) set by Iconscout,
licensed under the Apache License 2.0.

```
Copyright (c) Iconscout

Licensed under the Apache License, Version 2.0 (the "License");
you may not use these files except in compliance with the License.
The full license text is provided in licenses/Apache-2.0.txt and at
http://www.apache.org/licenses/LICENSE-2.0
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
