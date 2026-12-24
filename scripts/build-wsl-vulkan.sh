#!/usr/bin/env bash
# Optional WSL D3D12 ICD. Ubuntu noble source archives from pool/main/m/mesa/.
# Never install or register this driver system-wide. No Meson wrap downloads.
set -euo pipefail
: "${BUILD:?}" "${MESA_ARCHIVES:?directory containing pinned Mesa source archives}"
out=$(realpath "$BUILD")/wsl-vulkan
headers=${DIRECTX_COPYRIGHT:-/usr/share/doc/directx-headers-dev/copyright}
mkdir -p "$out"
cd "$MESA_ARCHIVES"
src=mesa_25.2.8.orig.tar.xz
deb=mesa_25.2.8-0ubuntu0.24.04.5.debian.tar.xz
sha256sum -c - <<SUM
097842f3e49d996868b38688db87b006f7d4541e93ce86d2f341d8b3e7be7c93  $src
edda95cf4f8cf4378a0e6cefc4a62b9db811e2e0d94cb498ea077357dda41ed5  $deb
ba7c03918a99acd2a28b705b8330c7cce441e951ec37364302d4f646a37221aa  $headers
SUM
tar -xf "$src" -C "$out"
meson setup "$out/build" "$out/mesa-25.2.8" --wrap-mode=nodownload --buildtype=release \
  -Dvulkan-drivers=microsoft-experimental -Dgallium-drivers= -Dplatforms= -Dllvm=disabled \
  -Dglx=disabled -Degl=disabled -Dgbm=disabled -Dopengl=false -Dgles1=disabled \
  -Dgles2=disabled -Dvideo-codecs= -Dbuild-tests=false
ninja -C "$out/build" -j"${CMAKE_BUILD_PARALLEL_LEVEL:-2}" src/microsoft/vulkan/libvulkan_dzn.so
cp "$out/build/src/microsoft/vulkan/libvulkan_dzn.so" "$out/"
echo '{"file_format_version":"1.0.0","ICD":{"library_path":"./libvulkan_dzn.so","api_version":"1.2.0"}}' >"$out/dzn.json"
{
  cat "$out/mesa-25.2.8/docs/license.rst"
  tar -xOf "$deb" debian/copyright
  cat "$headers"
} >"$out/mesa-NOTICES.txt"
