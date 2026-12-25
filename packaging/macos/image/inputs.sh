#!/bin/bash
# Prepare in a new disposable project directory, not in the checkout.
# x86 recipes hash both original files. Apply only the arm64 ABI / Metal
# delta to staged sources; never invalidate a pinned producer for another ABI.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$src/../../.." && pwd)
mkdir apple-inputs
cd apple-inputs
mkdir -p native scripts src/lib
cp -R "$repo/native/phase3-cycle-a" native/
cp "$repo/scripts/materialize-pi.py" scripts/
cp "$repo/src/lib/runtime-target.mjs" src/lib/
cp "$repo"/package{,-lock}.json .
patch -p1 --batch --fuzz=0 < "$src/apple-inputs.patch"
