#!/bin/bash
# Private test builds only. Sign the inner binaries before their enclosing
# bundles. Never propagate the launcher's virtualization entitlement to Chromium.
set -euo pipefail
app=${1:?path to staged Chromium.app}
[[ "$app" == */Chromium.app && -d "$app/Contents/Frameworks" && ! -L "$app" ]]
sign() {
  /usr/bin/codesign --force --sign - --timestamp=none "$1"
  /usr/bin/codesign --verify --strict "$1"
}
while IFS= read -r -d '' binary; do
  if [[ $(/usr/bin/file -b "$binary") == Mach-O* ]]; then sign "$binary"; fi
done < <(find "$app/Contents" -type f \( -perm -111 -o -name '*.dylib' -o -name '*.so' \) -print0)
while IFS= read -r -d '' bundle; do
  sign "$bundle"
done < <(find -d "$app/Contents" -type d \( -name '*.app' -o -name '*.framework' -o -name '*.xpc' \) -print0)
sign "$app"
/usr/bin/codesign --verify --deep --strict "$app"
