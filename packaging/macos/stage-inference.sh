#!/bin/bash
set -euo pipefail
src=${1:?native build bin directory}
bin=${2:?new inference directory}
mkdir -p "$bin"
# Private dynamic libraries are resolved next to the binaries via @loader_path.
for name in libggml-base.1.dylib libggml.1.dylib libggml-{cpu,blas,metal}.so \
            libllama.1.dylib libllama-common.1.dylib libmtmd.1.dylib \
            libllama-{server,fit-params}-impl.dylib llama-server llama-fit-params mira-cycle-a-facts; do
  cp -L "$src/$name" "$bin/$name"
  chmod 755 "$bin/$name"
  lipo "$bin/$name" -verify_arch arm64
  codesign --force --sign - --timestamp=none "$bin/$name"
  codesign --verify --strict "$bin/$name"
done
for file in "$bin"/*;do
  while read -r lib;do
    case "$lib" in
      /usr/lib/*|/System/Library/*) ;;
      @rpath/*) test -f "$bin/${lib#@rpath/}" ;;
      *) echo "Non-bundled dependency: $lib" >&2; exit 1 ;;
    esac
  done < <(otool -L "$file" | awk 'NR>1 {print $1}')
done
