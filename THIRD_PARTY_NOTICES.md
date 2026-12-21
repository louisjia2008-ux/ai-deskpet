# Third-party notices

This file records important provenance and redistribution boundaries. It is not a replacement for the complete notices that ship with individual dependencies.

## AIRI-derived Live2D runtime ideas

Parts of the Live2D stage behavior were informed by `moeru-ai/airi`, pinned for this project at revision `00c6867b7fd8064938de1805814578db8273dafe`, particularly `packages/stage-ui-live2d`.

- Copyright: 2024-PRESENT Neko Ayaka
- License: MIT
- Existing repository notices: `ThirdParty/AIRI_LICENSE.txt` and `ThirdParty/AIRI_NOTICE.md`

The AIRI license notice must remain with substantial copied or derived portions.

## Electron and JavaScript dependencies

The Electron edition uses Electron, React, PixiJS, pixi-live2d-display, JSZip, Zod, i18next, Electron Forge, and their transitive dependencies. Each package remains under its own license. `electron/package-lock.json` is the authoritative version inventory for an Electron build; installed package license metadata must be reviewed before a public distribution.

## Minecraft companion runtime

`electron/minecraft-companion-runtime/` is the production runtime of the project owner's separate repository [louisjia2008-ux/minecraft-companion](https://github.com/louisjia2008-ux/minecraft-companion), extracted at source tree `e8815db4760e394f093fd67c3c03ffe8e74733be` and then changed for DeskPet. It is licensed under the **GNU Affero General Public License v3.0 only** (`AGPL-3.0-only`), not under this repository's MIT license; its full text is `electron/minecraft-companion-runtime/LICENSE`. `electron/minecraft-companion-runtime/COMPANION_SOURCE.json` records the source hashes, the file selection and every local change. DeskPet starts this runtime as a separate helper process and talks to it over a JSONL protocol. If you distribute DeskPet builds that include it, the AGPL terms apply to that runtime, including offering its corresponding source.

`minecraft-mod/` contains the DeskPet server-side Fabric Mod, also licensed under **AGPL-3.0-only**. The full text is in `minecraft-mod/LICENSE`. The Mod's dependencies retain their own licenses.

Mineflayer, mineflayer-pathfinder, vec3 and their transitive dependencies retain their own licenses. Their versions are pinned by `electron/minecraft-companion-runtime/package-lock.json`. Their license notices ship in the packaged dependency tree. Minecraft is a Mojang/Microsoft product. DeskPet is an independent integration.

## Live2D Cubism

Live2D Cubism Core and other Cubism SDK components are proprietary third-party software governed by Live2D's terms. They are not covered by this repository's MIT license.

The Electron edition does not commit or package `live2dcubismcore.min.js`. A user must obtain the official Cubism SDK, accept its license, and import a Core build whose exact SHA-256 is accepted by the application. The current allowlisted digest is documented in the Electron source and README.

The current source tree does not contain Cubism Core. The native runtime can
optionally load a locally supplied, allowlisted Core from an ignored path after
the developer accepts Live2D's terms. Older private Git history contained a
Core blob; repository visibility remains blocked until that blob is removed
from every reachable remote ref and a fresh-clone history scan confirms it is
gone.

## Models and other assets

Live2D models, artwork, images, sounds, fonts, and other creative assets keep
their original licenses. A user's imported model is never added to the
repository or an Electron installer. See `ASSETS_AND_MODELS.md` and
`ASSET_LICENSE.md` for the repository policy.

## squaremap managed local world map

DeskPet downloads the unmodified **squaremap 1.3.8 Fabric build for Minecraft
1.21.8** from the [official tagged release](https://github.com/jpenilla/squaremap/releases/tag/v1.3.8).
The selected file is `squaremap-fabric-mc1.21.8-1.3.8.jar` (8,849,492 bytes),
SHA-256 `3d7c46e83f531c7fc5963839549a39b1b70d3e18150b888a6b4782231fd635cf`.
The [license at this exact tag](https://github.com/jpenilla/squaremap/blob/v1.3.8/LICENSE)
is MIT and permits redistribution with its copyright and permission notice.
It is compatible with the separately licensed DeskPet server mod. squaremap
remains an unmodified, separate server mod; upstream bundled dependencies retain
their own license notices. Its Leaflet 1.9.4 web frontend is BSD-2-Clause.
The notices below must accompany any distribution that includes this attachment.

### squaremap 1.3.8 (MIT)

```text
MIT License

Copyright (c) 2021-2024 Jason Penilla
                        Contributors

Copyright (c) 2020-2021 William Blake Galbreath & Contributors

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

### Leaflet 1.9.4 (BSD-2-Clause)

[Upstream license](https://github.com/Leaflet/Leaflet/blob/v1.9.4/LICENSE).

```text
BSD 2-Clause License

Copyright (c) 2010-2023, Volodymyr Agafonkin
Copyright (c) 2010-2011, CloudMade
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```
