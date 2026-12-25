#!/bin/bash
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
W=$(cd "$src/../../.." && pwd)
: "${LLAMA_REPO:?path to upstream llama.cpp checkout containing both pins}"
mkdir -p tmp
export TMPDIR="$PWD/tmp"
mkdir llama downloader
git -C "$LLAMA_REPO" archive 3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41 | tar -xf - -C llama
patch --fuzz=0 -d llama -p1 < "$W/scripts/phase3-cycle-a-llama-public-model-facts.patch"
git -C "$LLAMA_REPO" archive cd959bae99ff4bed22bef2604f45241c09bbb8c8 | tar -xf - -C downloader
export PKG_CONFIG_SYSROOT_DIR="$PWD/sysroot" PKG_CONFIG_LIBDIR="$PWD/sysroot/usr/lib/aarch64-linux-gnu/pkgconfig"
flags="-ffile-prefix-map=$PWD=/usr/src/haccu --gcc-toolchain=$PWD/sysroot/usr -fuse-ld=lld-18 -Wno-unused-command-line-argument"
common=(
  -DCMAKE_SYSTEM_NAME=Linux \
  -DCMAKE_SYSTEM_PROCESSOR=aarch64 \
  -DCMAKE_C_COMPILER=clang \
  -DCMAKE_CXX_COMPILER=clang++ \
  -DCMAKE_C_COMPILER_TARGET=aarch64-linux-gnu \
  -DCMAKE_CXX_COMPILER_TARGET=aarch64-linux-gnu \
  "-DCMAKE_SYSROOT=$PWD/sysroot" \
  "-DCMAKE_CXX_FLAGS=$flags" \
  "-DCMAKE_C_FLAGS=$flags" \
  -DCMAKE_BUILD_TYPE=Release \
  -DGGML_NATIVE=OFF \
  -DGGML_CPU=ON \
  -DGGML_OPENMP=OFF \
  -DGGML_CCACHE=OFF \
  -DLLAMA_BUILD_COMMON=ON \
  -DLLAMA_BUILD_TOOLS=ON \
  -DLLAMA_BUILD_SERVER=ON \
  -DLLAMA_BUILD_TESTS=OFF \
  -DLLAMA_BUILD_EXAMPLES=OFF \
  -DLLAMA_BUILD_MTMD=OFF \
  -DLLAMA_BUILD_UI=OFF \
  -DLLAMA_USE_PREBUILT_UI=OFF \
  -DLLAMA_OPENSSL=ON \
  '-DCMAKE_INSTALL_RPATH=$ORIGIN' \
  -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON
)
cmake \
  -G \
  Ninja \
  -S \
  "$PWD/apple-inputs/native/phase3-cycle-a" \
  -B \
  arm-bin \
  "-DLLAMA_SOURCE_DIR=$PWD/llama" \
  -DLLAMA_BUILD_NUMBER=13583 \
  -DLLAMA_BUILD_COMMIT=3432cc9af \
  -DGGML_BACKEND_DL=ON \
  -DBUILD_SHARED_LIBS=ON \
  -DLLAMA_BUILD_APP=OFF "${common[@]}"
nice -n 15 cmake --build arm-bin --target llama-server llama-fit-params mira-cycle-a-facts --parallel 2
bash "$src/../build-guest-router.sh" "$PWD/arm-bin/bin" "$PWD/sysroot"
cmake \
  -G \
  Ninja \
  -S \
  downloader \
  -B \
  down-bin \
  -DLLAMA_BUILD_NUMBER=0 \
  -DLLAMA_BUILD_COMMIT=cd959bae9 \
  -DGGML_BACKEND_DL=OFF \
  -DBUILD_SHARED_LIBS=OFF \
  -DOPENSSL_USE_STATIC_LIBS=ON \
  -DLLAMA_BUILD_APP=ON "${common[@]}"
nice -n 15 cmake --build down-bin --target llama-app --parallel 1
