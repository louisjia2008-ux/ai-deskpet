# DeskPet licenses and corresponding source

`LICENSE` covers DeskPet's own code and documentation. `ASSET_LICENSE.md`,
`ASSETS_AND_MODELS.md` and `THIRD_PARTY_NOTICES.md` explain the separate terms for
assets and dependencies. The AIRI license and attribution are under `ThirdParty/`.

`webpack-dependencies.txt` identifies the JavaScript packages bundled in this
build and reproduces their notices. Electron and Chromium also ship their own
notices. The separately installed runtime dependency trees retain their notices.

The installed `../minecraft-companion-runtime/` contains the AGPL-3.0-only
companion's editable JavaScript source, its license, dependency lockfile and
source provenance. `minecraft-mod/` contains the AGPL-3.0-only server mod's
Java sources, resources, licenses and Gradle build files. With JDK 21, run
`./gradlew remapJar` (Windows: `gradlew.bat remapJar`) there to build the mod.
The source archives for each published version are also available at
https://github.com/louisjia2008-ux/ai-deskpet/releases.
