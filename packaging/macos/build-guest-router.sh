#!/bin/bash
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
bin=${1:?arm64 llama build bin directory}
sysroot=${2:?arm64 Linux sysroot}
clang++ --target=aarch64-linux-gnu --sysroot="$sysroot" --gcc-toolchain="$sysroot/usr" \
  -fuse-ld=lld-18 -std=c++17 -O2 -Wl,-rpath,'$ORIGIN' -Wl,-rpath-link,"$bin" \
  "$src/guest-router.cpp" -L"$bin" -lllama-server-impl -o "$bin/llama-server"
