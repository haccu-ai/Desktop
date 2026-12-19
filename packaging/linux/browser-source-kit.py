#!/usr/bin/env python3
"""Prepare the Linux Chromium source distribution, never an installer."""
import argparse
import hashlib
import io
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

BASE = Path(__file__).resolve().parents[2]
VERSION = "chromium-159.0.8154.107"
ARCHIVE = VERSION + ".tar.xz"
SHA = "596d17a2623c3537a5972b8f61d511ab79d393ab34a27544e03dffc13c91a009"
LICENSES = {
    "LICENSE": "368cca1106be99d39ecd32a38d8305585d802a475effb66380b91ffc9bcf709b",
    "CREDITS.txt": "0a8f8a1b311f8be1219014610a2e139f09aa91cca01bd1a4a102cd4117121130",
}
# Only distribute regular source files. Do not drop Rust library/Crubit,
# compiler-rt, codecs, GN rules or the build profile along with the binaries.
OMIT = (
    "build/linux/debian_bullseye_", "third_party/llvm-build-tools/",
    "third_party/llvm-build/", "third_party/cpython3/host/", "third_party/cpython3/linux-amd64/",
    "third_party/node/linux/", "third_party/rust-toolchain/bin/",
    "third_party/rust-toolchain/lib/rustlib/x86_64-unknown-linux-gnu/",
    "third_party/llvm/llvm/test/", "third_party/rust-src/tests/",
    "third_party/agility-sdk/", "third_party/dawn/third_party/agility-sdk/",
    "third_party/cardboard/", "third_party/screen-ai/", "third_party/arcore-android-sdk/",
)
BINARY = (".exe", ".dll", ".dylib", ".so", ".a", ".o", ".rlib", ".lib", ".obj",
          ".xz", ".tar.gz", ".tgz", ".whl", ".zip", ".7z", ".zst", ".tar", ".apk", ".aar", ".jar", ".class", ".dex", ".deb", ".rpm", ".msi", ".wasm")
MAGIC = (b"\x7fELF", b"MZ", b"!<arch>\n", b"\0asm", b"\xcf\xfa\xed\xfe", b"\xfe\xed\xfa\xcf",
         b"\xca\xfe\xba\xbe", b"\xce\xfa\xed\xfe", b"\xfe\xed\xfa\xce", b"BC\xc0\xde")


def digest(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"not a regular file: {path}")
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def filter_source(src, dest):
    # The only accepted archive is the authenticated upstream snapshot.
    # Iterate without retaining millions of TarInfo objects or extracting inputs.
    required = {"LICENSE", "DEPS", "BUILD.gn", "third_party/blink/LICENSE_FOR_ABOUT_CREDITS",
                "third_party/ffmpeg/BUILD.gn", "third_party/unrar/src/license.txt"}
    count = 0
    with tarfile.open(fileobj=src, mode="r|", bufsize=131072) as reader, \
         tarfile.open(fileobj=dest, mode="w|", format=tarfile.GNU_FORMAT, bufsize=131072) as writer:
        for entry in reader:
            reader.members.clear()
            if not entry.isfile():
                continue
            root, slash, path = entry.name.partition("/")
            if root != VERSION or not slash or any(p in ("", ".", "..") for p in path.split("/")):
                raise ValueError("unsafe source path")
            if path.startswith(OMIT) or path.lower().endswith(BINARY):
                continue
            stream = reader.extractfile(entry)
            if stream.peek(8).startswith(MAGIC):
                continue
            # Drop ownership, extended headers and all but ordinary permissions.
            item = tarfile.TarInfo(entry.name)
            item.size = entry.size
            item.mode = 0o755 if entry.mode & 0o111 else 0o644
            if path == "third_party/unrar/src/license.txt":
                stream_notice = stream.read()
                writer.addfile(item, io.BytesIO(stream_notice))
                # Chromium carries modified UnRAR source. Preserve paragraph 2
                # in a source comment too, without changing the built headers.
                notice = b"/*\n" + stream_notice + b"\n*/\n"
                header = tarfile.TarInfo(root + "/third_party/unrar/HACCU-NOTICE.h")
                header.size = len(notice)
                writer.addfile(header, io.BytesIO(notice))
            else:
                writer.addfile(item, stream)
            writer.members.clear()
            required.discard(path)
            count += 1
    if required:
        raise ValueError(f"missing source files: {sorted(required)}")
    return count


def build_source(path, output):
    if digest(path) != SHA:
        raise ValueError("wrong Chromium source archive")
    env = {"PATH": "/usr/bin:/bin", "LC_ALL": "C"}
    with output.open("xb") as out, \
         subprocess.Popen(["xz", "-T6", "-dc", "--", path], stdout=subprocess.PIPE, env=env) as xz, \
         subprocess.Popen(["zstd", "-q", "-3", "--single-thread", "-c"], stdin=subprocess.PIPE,
                          stdout=out, env=env) as zstd:
        with xz.stdout, zstd.stdin:
            count = filter_source(xz.stdout, zstd.stdin)
            while xz.stdout.read(131072):
                pass
        if xz.wait() or zstd.wait():
            raise ValueError("source compression failed")
        print(f"{count} source files")


PREPARE = r"""#!/bin/bash
set -euo pipefail
unset TAR_OPTIONS XZ_OPT XZ_DEFAULTS ZSTD_CLEVEL ZSTD_NBTHREADS
cd "$(dirname "$0")"
sha256sum --check SHA256SUMS
archive=${1:?Pass the absolute path of the pinned Chromium upstream archive}
[[ "$archive" = /* && -f "$archive" && ! -L "$archive" ]]
[[ $(sha256sum < "$archive") = '@SHA@  -' ]]
# Exclusive creation: never unpack over a recipient's edits.
mkdir work
tar --zstd -xf source.tar.zst -C work --no-same-owner
# Only fill missing paths (host tools, sysroots, links, fixtures, etc.).
xz -T6 -dc -- "$archive" | tar -xf - -C work --no-same-owner --skip-old-files
cd work
tool=@VERSION@/third_party/llvm-build/Release+Asserts
clang="$tool/.Linux_x64_clang-llvmorg-24-init-17044-gc3223914-1.tar.xz"
echo "4312432fd57f94766b62264161ec4afabeaca066fc812cf038efa88c154ef4da  $clang" | sha256sum -c -
tar -xJOf "$clang" bin/clang | cmp - "$tool/bin/clang"
tar -xJOf "$clang" cr_build_revision > cr_build_revision
echo 'babf184944698d45ec10dd9d4a46fee40d978bd9959930397d2cc8208bea8fe1  cr_build_revision' | sha256sum -c -
touch prepared
"""

REBUILD = r"""#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
kit=$PWD
test -f work/prepared
cd work/@VERSION@
mkdir -p out/Release
cp "$kit/packaging/linux/chromium.gn" out/Release/args.gn
if (( $# == 0 )); then set -- chrome chrome_sandbox; fi
exec bwrap --unshare-net --die-with-parent --ro-bind /usr /usr --ro-bind /lib /lib \
  --ro-bind /lib64 /lib64 --ro-bind /bin /bin --ro-bind /etc /etc \
  --dev /dev --proc /proc --tmpfs /tmp --clearenv --setenv HOME /tmp \
  --setenv PATH /usr/bin:/bin --setenv LANG C.UTF-8 --ro-bind "$PWD" /chromium \
  --ro-bind "$kit/work/cr_build_revision" /chromium/third_party/llvm-build/Release+Asserts/cr_build_revision \
  --bind "$PWD/chrome/build/pgo_profiles" /chromium/chrome/build/pgo_profiles \
  --bind "$PWD/out" /chromium/out --chdir /chromium /bin/bash -ec '
buildtools/linux64/gn gen out/Release --fail-on-unused-args
buildtools/linux64/gn args out/Release --list --short > out/Release/flags
exec third_party/ninja/ninja -C out/Release "$@"
' rebuild "$@"
"""

README = """# Chromium 159.0.8154.107 · Linux x86-64 corresponding source

`source.tar.zst` contains the release source, including Blink/WebKit, FFmpeg,
Rust crates, build definitions and notices. This is not an installer. The
browser LICENSE and CREDITS.txt accompany CHROMIUM.md and supplemental/.
HACCU-LICENSE and NOTICE.md apply to HACCU materials only. Keep all notices.
Chromium's source contains third-party changes and their local terms;
see each README.chromium and licence file. UnRAR is for archive handling,
not development of a compatible archiver. See third_party/unrar/HACCU-NOTICE.h.

## Prepare once

Use an ordinary account on a Linux x86-64 Chromium build host with GNU tar,
xz, zstd, bubblewrap/user namespaces and the dependencies in Chromium's
build/install-build-deps.sh. Allow ample disk and memory for a release build.
The source kit omits prebuilt toolchains and sysroots, links, packaged archives,
executable binaries and optional SDK/test trees. To obtain the matching build
prerequisites, download the following exact upstream release into a separate
directory. Its Clang archive is already included there. No tip checkout.
From this kit, using a trusted copy of its scripts:

    sha256sum -c SHA256SUMS
    curl -fL https://commondatastorage.googleapis.com/chromium-browser-official/@ARCHIVE@ -o ../@ARCHIVE@
    bash prepare.sh "$(realpath ../@ARCHIVE@)"

Pinned upstream SHA-256: `@SHA@`. The script extracts the supplied source
first and only fills missing paths from that verified archive. It checks
the upstream compiler and supplies its genuine revision stamp at build time.

## Modify, rebuild and relink

Edit the prepared source under work/@VERSION@. Do not repeat preparation.
You can also edit packaging/linux/chromium.gn. From this kit:

    bash rebuild.sh -n chrome chrome_sandbox
    bash rebuild.sh -j12 chrome chrome_sandbox
    mkdir collected
    bash packaging/linux/collect-chromium.sh work/@VERSION@/out/Release collected
    mv collected/browser/chrome collected/browser/chromium

Choose a suitable job count. This rebuilds the browser executable with the
modified libraries, including statically linked code. Try the resulting
browser as an ordinary user with a new private profile, retaining its sandbox.
Point HACCU Desktop at the private copy via MIRA_BROWSER_EXECUTABLE set to
the absolute path of collected/browser/chromium. Do not overwrite the system
package. For an ABI-compatible shared FFmpeg change, build the libffmpeg.so
target and substitute it alongside chromium in a closed private copy.
The distributor's original package digests do not apply to your modified
build. Rebuilding does not require reproducing those digests.
"""


def populate(source, dest):
    for name, expected in LICENSES.items():
        file = source / name
        if digest(file) != expected:
            raise ValueError(f"wrong notice: {name}")
        shutil.copyfile(file, dest / name)
    linux = BASE / "packaging/linux"
    (dest / "packaging/linux").mkdir(parents=True)
    for name in ("chromium.gn", "collect-chromium.sh"):
        shutil.copyfile(linux / name, dest / "packaging/linux" / name)
    shutil.copyfile(linux / "CHROMIUM.md", dest / "CHROMIUM.md")
    shutil.copyfile(BASE / "LICENSE", dest / "HACCU-LICENSE")
    shutil.copyfile(BASE / "NOTICE.md", dest / "NOTICE.md")
    (dest / "supplemental").mkdir()
    for name in ("PipeWire-LICENSE.txt", "S2-LICENSE.txt", "S2-NOTICE.txt",
                 "Vulkan-Utility-Libraries-LICENSE.md", "libdrm-MIT.txt"):
        shutil.copyfile(linux / "chromium-notices" / name, dest / "supplemental" / name)
    for name, text in (("REBUILD.md", README), ("prepare.sh", PREPARE), ("rebuild.sh", REBUILD)):
        (dest / name).write_text(text.replace("@SHA@", SHA).replace("@ARCHIVE@", ARCHIVE)
                                .replace("@VERSION@", VERSION), encoding="utf-8")
    build_source(source / ARCHIVE, dest / "source.tar.zst")
    checks = [f"{digest(p)}  {p.relative_to(dest)}\n" for p in sorted(dest.rglob("*")) if p.is_file()]
    (dest / "SHA256SUMS").write_text("".join(checks), encoding="ascii")


def main(source, output):
    if source.is_symlink() or not source.is_dir():
        raise ValueError("expected a source input directory")
    if output.is_symlink() or output.exists() and (not output.is_dir() or any(output.iterdir())):
        raise ValueError("expected an empty or absent output directory")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        populate(source, Path(tmp))
        os.replace(tmp, output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    main(args.input, args.output)
