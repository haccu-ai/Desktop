#!/bin/bash
# Assemble only in a new private build directory populated with verified inputs.
set -euo pipefail
umask 022
src=$(cd "$(dirname "$0")" && pwd)
export W=$(cd "$src/../../.." && pwd)
: "${PAYLOADS:?arm64 Pi and documents materialization root}"
for path in system runtime download-runtime initial runtime.sq session.initrd pi-payload browser-failures.json; do
  if [[ -e "$path" || -L "$path" ]]; then echo "Not a clean build: $path" >&2; exit 1; fi
done
mkdir -p tmp
export TMPDIR="$PWD/tmp"
sha256sum --strict --quiet -c "$src/inputs.sha256"
python3 -B "$src/closure.py"
python3 -B "$src/stage.py"
python3 -B "$src/downloader.py"
python3 -B "$src/inventory.py"
bash "$src/initrd.sh"
python3 -B "$src/closure-lock.py"
node "$src/../metadata.mjs" >Info.plist
chmod 755 system
find system -type d -exec chmod 755 {} +
find system/opt/haccu \( -name vendor-cache -prune \) -o -type f -exec chmod a+r {} +
nice -n 15 mksquashfs system runtime.sq -noappend -all-root -no-progress -comp zstd -processors 2 -quiet
mkdir search
cp "$src"/../browser/*.mjs "$W"/src/shims/{search-pipe,browser-verification,display-bounds,linux-browser-presentation}.mjs \
   "$W/src/services/web/inspect-google.js" search/
cp "$W/src/shims/browser-failures.json" .
sha256sum Image session.initrd runtime.sq Info.plist browser-failures.json search/* >guest.sha256
