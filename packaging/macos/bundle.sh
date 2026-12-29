#!/bin/bash
# Build from a verified staging directory on the target Mac. Never alter a
# downloaded app, its quarantine metadata or any system-wide installation.
set -euo pipefail
umask 022
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
src=$(cd "$(dirname "$0")" && pwd)
stage=${1:?staging root}
dest=${2:?new output directory}
[[ $(uname -m) == arm64 && "$stage" == /* && "$dest" == /* ]]
mkdir "$dest"
app="$dest/HACCU Desktop.app"
contents="$app/Contents"
mkdir -p "$contents"/{Frameworks,MacOS,Resources}
# Stage the matching HACCU-Apple-Sources/notices directory as Notices.
test -n "$(find "$stage/Notices" -type f -print -quit)"
test -z "$(find "$stage/Notices" -type l -print -quit)"
ditto "$stage/Notices" "$contents/Resources/Notices"
cp "$stage/Info.plist" "$contents/"
plutil -extract CFBundleVersion raw "$contents/Info.plist" >/dev/null
for input in Image session.initrd runtime.sq browser-failures.json; do
  [[ -f "$stage/$input" && ! -L "$stage/$input" ]]
  cp "$stage/$input" "$contents/Resources/"
  chmod 644 "$contents/Resources/$input"
done
icons=$(mktemp -d "$stage/icons.XXXXXXXX")
trap 'rm -r "$icons"' EXIT
mkdir "$icons/Desktop.iconset"
for n in 16 32 128 256 512; do
  sips -z "$n" "$n" "$stage/desktop.png" --out "$icons/Desktop.iconset/icon_${n}x$n.png" >/dev/null
  if [[ $n -lt 512 ]]; then
    sips -z "$((n*2))" "$((n*2))" "$stage/desktop.png" --out "$icons/Desktop.iconset/icon_${n}x$n@2x.png" >/dev/null
  fi
done
iconutil -c icns "$icons/Desktop.iconset" -o "$contents/Resources/Desktop.icns"
browser="$stage/chromium/chrome-mac/Chromium.app"
codesign --verify --strict --deep "$browser"
ditto "$browser" "$contents/Frameworks/Chromium.app"
bash "$src/stage-inference.sh" "$stage/metal/out/bin" "$contents/Helpers/Inference"
cp "$stage/macnode/node" "$contents/Helpers/node"
chmod 755 "$contents/Helpers/node"
codesign --force --sign - --timestamp=none "$contents/Helpers/node"
mkdir "$contents/Resources/search"
cp "$stage"/search/*.mjs "$stage/search/inspect-google.js" "$contents/Resources/search/"
(cd "$contents"; find Frameworks Helpers -type f -exec shasum -a 256 {} + | LC_ALL=C sort >Resources/host-inputs.sha256)
(cd "$src"; xcrun swiftc -file-prefix-map "$src=/usr/src/haccu/packaging/macos" -target arm64-apple-macos14.0 -module-cache-path "$stage/cache" host/*.swift -o "$contents/MacOS/HACCU")
codesign --force --sign - --timestamp=none --entitlements "$src/host/virtualization.plist" "$app"
codesign --verify --strict --deep "$app"
ln -s /Applications "$dest/Applications"
