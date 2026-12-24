#!/usr/bin/env bash
# The server is headless: MIRA serves its separately frozen presentation.
# Use a disposable, patched checkout; never patch MIRA's canonical submodule.
set -euo pipefail
: "${SRC:?patched llama checkout}" "${BUILD:?out-of-tree build directory}"
root=$(cd "$(dirname "$0")/.." && pwd)
DRIVER=${DRIVER:-$root/native/phase3-cycle-a}
[[ "$(git -C "$SRC" rev-parse HEAD)" == 3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41 ]]
cmp "$DRIVER/CMakeLists.txt" "$root/native/phase3-cycle-a/CMakeLists.txt"
cmp "$DRIVER/mira-cycle-a-facts.cpp" "$root/native/phase3-cycle-a/mira-cycle-a-facts.cpp"
cmp "$DRIVER/projector.hpp" "$root/native/phase3-cycle-a/projector.hpp"
# Compare the complete tracked tree to precisely the public-facts patch.
indexdir=$(mktemp -d)
trap 'rm -rf -- "$indexdir"' EXIT
export GIT_INDEX_FILE="$indexdir/index"
git -C "$SRC" read-tree HEAD
git -C "$SRC" apply --cached "$root/scripts/phase3-cycle-a-llama-public-model-facts.patch"
git -C "$SRC" diff --quiet --
[[ -z "$(git -C "$SRC" ls-files --others --exclude-standard)" ]]
unset GIT_INDEX_FILE
# Match the pinned release metadata even in a shallow checkout.
cmake -S "$DRIVER" -B "$BUILD" -G Ninja \
  -DLLAMA_SOURCE_DIR="$SRC" \
  -DLLAMA_BUILD_NUMBER=13583 -DLLAMA_BUILD_COMMIT=3432cc9af \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_CUDA_COMPILER=/usr/local/cuda-12.9/bin/nvcc \
  '-DCMAKE_CUDA_ARCHITECTURES=50-virtual;61-virtual;70-virtual;75-virtual;80-virtual;86-real;89-real;90-virtual;120a-real;121a-real' \
  -DBUILD_SHARED_LIBS=ON -DGGML_STATIC=OFF -DGGML_BACKEND_DL=ON \
  -DGGML_CUDA=ON -DGGML_CUDA_NCCL=ON -DGGML_VULKAN=ON \
  -DNCCL_LIBRARY=/usr/lib/x86_64-linux-gnu/libnccl.so \
  -DGGML_CUDA_COMPRESSION_MODE=size \
  -DGGML_NATIVE=OFF -DGGML_CPU=ON -DGGML_CPU_ALL_VARIANTS=ON -DGGML_CCACHE=OFF \
  -DLLAMA_BUILD_COMMON=ON -DLLAMA_BUILD_TOOLS=ON -DLLAMA_BUILD_SERVER=ON \
  -DLLAMA_BUILD_TESTS=OFF -DLLAMA_BUILD_EXAMPLES=OFF -DLLAMA_BUILD_APP=OFF \
  -DLLAMA_BUILD_MTMD=OFF -DLLAMA_BUILD_UI=OFF -DLLAMA_USE_PREBUILT_UI=OFF \
  -DLLAMA_UI_GZIP=ON -DLLAMA_OPENSSL=ON \
  '-DCMAKE_EXE_LINKER_FLAGS=-Wl,-rpath-link,/usr/local/cuda-12.9/targets/x86_64-linux/lib' \
  '-DCMAKE_INSTALL_RPATH=$ORIGIN;$ORIGIN/../lib' \
  -DCMAKE_BUILD_WITH_INSTALL_RPATH=ON \
  -DCMAKE_INSTALL_RPATH_USE_LINK_PATH=OFF
cmake --build "$BUILD" --target llama-server llama-fit-params mira-cycle-a-facts --parallel "${CMAKE_BUILD_PARALLEL_LEVEL:-4}"
bash "$root/scripts/build-wsl-vulkan.sh"
