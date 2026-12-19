#!/usr/bin/env bash
# Maintainer-only: collect the release build, not a developer's browser profile.
set -euo pipefail
release=$(realpath -e "${1:?expected Chromium out/Release}")
target=$(realpath -e "${2:?expected an empty staging directory}")
cd "$target"
mkdir browser
cd "$release"
cp -t "$target/browser" chrome chrome_crashpad_handler chrome_{100,200}_percent.pak \
  resources.pak headless_command_resources.pak icudtl.dat snapshot_blob.bin \
  v8_context_snapshot.bin lib{EGL,GLESv2,ffmpeg,qt5_shim,qt6_shim,vk_swiftshader}.so \
  libvulkan.so.1 vk_swiftshader_icd.json
install -m755 chrome_sandbox "$target/browser/chrome-sandbox"
mkdir "$target/browser/locales"
cp locales/*.pak "$target/browser/locales/"
cp -r MEIPreload IwaKeyDistribution "$target/browser/"
cd "$target"
chmod -R go-w browser
find browser -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > manifest
sha256sum manifest
