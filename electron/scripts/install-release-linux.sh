#!/usr/bin/env bash
# Run from electron/ after npm run make, inside xvfb-run and dbus-run-session.
set -euo pipefail
: "${DISPLAY:?Launch under xvfb-run}" "${DBUS_SESSION_BUS_ADDRESS:?Launch under dbus-run-session}"
if (( $# > 1 )); then echo 'Expected at most one .deb path.' >&2; exit 1; fi
if (( $# )); then
  packages=("$1")
else
  shopt -s nullglob
  packages=(out/make/deb/x64/*.deb)
fi
if (( ${#packages[@]} != 1 )); then echo 'Expected exactly one .deb installer.' >&2; exit 1; fi
deb=$(realpath -e -- "${packages[0]}")
sha256() { sha256sum -- "$1" | cut -d' ' -f1; }
package_hash=$(sha256 "$deb")
package_name=$(dpkg-deb -f "$deb" Package)
version=$(dpkg-deb -f "$deb" Version)
arch=$(dpkg-deb -f "$deb" Architecture)
[[ $package_name == deskpet-electron && $arch == amd64 ]]
if [[ $(dpkg-query -W -f='${Status}' "$package_name" 2>/dev/null || true) == 'install ok installed' ]]; then
  echo "Clean installation requires a runner without $package_name." >&2; exit 1
fi

sudo apt-get install -y --no-install-recommends "$deb"
[[ $(dpkg-query -W -f='${Status}' "$package_name") == 'install ok installed' ]]
[[ $(dpkg-query -W -f='${Version}' "$package_name") == "$version" ]]
[[ $(dpkg-query -W -f='${Architecture}' "$package_name") == "$arch" ]]
# The launcher's /usr/bin symlink is also package-owned. Resolve it and
# verify that the executable and its resources belong to this package.
binary=$(realpath -e "/usr/bin/$package_name")
asar="$(dirname "$binary")/resources/app.asar"
for file in "$binary" "$asar"; do
  [[ $(dpkg-query -S "$file") == "$package_name: $file" ]]
done
[[ -x $binary && -f $asar && $(od -An -tx1 -N4 "$binary" | tr -d ' \n') == 7f454c46 ]]

session=$(mktemp -d)
trap 'rm -rf -- "$session"' EXIT
export XDG_RUNTIME_DIR="$session/run" XDG_DATA_HOME="$session/data" XDG_CONFIG_HOME="$session/config"
mkdir -m 700 "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME" "$XDG_CONFIG_HOME"
export XDG_CURRENT_DESKTOP=GNOME
# Supply an unlock password only to the disposable keyring. Verify a roundtrip
# through Secret Service before Electron launches so CI cannot hang on prompts.
printf %s 'deskpet-ci-disposable' | gnome-keyring-daemon --unlock --components=secrets >/dev/null
printf %s 'ready' | timeout 20s secret-tool store --label='DeskPet install check' purpose deskpet-install-check
[[ $(timeout 20s secret-tool lookup purpose deskpet-install-check) == ready ]]
timeout 20s secret-tool clear purpose deskpet-install-check

export DESKPET_INSTALLED_EXE="$binary"
node ./node_modules/@playwright/test/cli.js test tests/e2e/installed-release.spec.ts --workers=1 --retries=0 --forbid-only
[[ $(sha256 "$deb") == "$package_hash" ]]
mkdir -p out/release-verification
python3 - "$deb" "$package_hash" "$version" "$binary" "$(sha256 "$binary")" "$(sha256 "$asar")" <<'PY'
import json
import os
import sys
from pathlib import Path

installer, digest, version, exe, exe_digest, asar_digest = sys.argv[1:]
receipt = {
    "platform": "linux-amd64",
    "installer": os.path.relpath(installer),
    "sha256": digest,
    "packageVersion": version,
    "installedExe": exe,
    "executableSha256": exe_digest,
    "asarSha256": asar_digest,
    "installMethod": "apt-get install",
}
result = json.dumps(receipt, indent=2)
Path("out/release-verification/linux-install.json").write_text(result + "\n", encoding="utf8")
print(result)
PY
