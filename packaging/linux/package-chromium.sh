#!/usr/bin/env bash
# Maintainer step: package the qualified unbranded runtime, not a host browser.
set -euo pipefail
export LC_ALL=C
unset TAR_OPTIONS GZIP
if [[ $# != 2 ]]; then
  echo "Usage: $0 QUALIFIED_BROWSER_DIR BROWSER_INPUT_DIR" >&2
  exit 2
fi
input=$(realpath -e -- "$1")
output=$(realpath -e -- "$2")
archive="$output/chromium-159.0.8154.107-linux-x64.tar.gz"
tmp=$(mktemp -d "$output/.chromium.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
mkdir -p browser licenses/chromium
# Use GTK on both supported desktops; Qt integration shims pull in optional Qt runtimes.
cp -R -- "$input/." browser/
rm -f browser/libqt{5,6}_shim.so
if [[ -n $(find browser ! -type f ! -type d -print -quit) ]]; then
  echo 'Unexpected browser input type' >&2
  exit 1
fi
(cd browser; find . -type f -print0 | sort -z | xargs -0 sha256sum) > files
echo 'f11e5d5f69e126403cdfca6ede89317af41cc5147b891db4ded844b5c152edd6  files' | sha256sum -c -
# Keep the executable at the exact path used by the launcher and AppArmor policy.
mv browser/chrome browser/chromium
install -m 0644 "$output/LICENSE" "$output/CREDITS.txt" licenses/chromium/
sha256sum -c - <<'NOTICES'
368cca1106be99d39ecd32a38d8305585d802a475effb66380b91ffc9bcf709b  licenses/chromium/LICENSE
0a8f8a1b311f8be1219014610a2e139f09aa91cca01bd1a4a102cd4117121130  licenses/chromium/CREDITS.txt
NOTICES
find browser -type f -exec chmod 0644 {} +
find browser licenses -type d -exec chmod 0755 {} +
chmod 0755 browser/{chromium,chrome-sandbox,chrome_crashpad_handler,*.so,libvulkan.so.1}
tar --format=gnu --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf - browser licenses/chromium | gzip -n -6 > runtime.tar.gz
ln -- runtime.tar.gz "$archive"
sha256sum "$archive"
