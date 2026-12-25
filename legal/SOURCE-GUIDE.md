# HACCU Desktop — licences and corresponding source

The HACCU-Sources download covers the Linux and Windows packages. Both include Chromium.
The Windows installer includes WiX and the MinGW-w64 helper. Chromium runs inside WSL.
Entries for a platform do not imply those files are installed on the other.

The companion directory **HACCU-Sources** belongs alongside the installers.
Start with SHA256SUMS to check the files. You may use, modify and rebuild
covered software under its own licence. Nothing in HACCU Desktop's terms
restricts modification for your own use or reverse engineering to debug
such changes under the applicable library licences.

## Linux and Windows

- See LICENSE and NOTICE.md for first-party terms. The inventory identifies
  the exact component versions and links each notice to its SHA-256 heading
  in the text download. External models are not part of the installers.
- The unmodified FFmpeg command used for transcription is Ubuntu
  7:6.1.1-3ubuntu5 (GPL-2.0-or-later), not the Chromium shared library.
  Its source, signature and Debian build files are in common/ffmpeg and
  installed under /opt/local-llm-desktop/sources/ffmpeg in Linux or WSL.
  On Ubuntu with the package build dependencies installed, extract with
  dpkg-source -x ffmpeg_6.1.1-3ubuntu5.dsc and run dpkg-buildpackage -us -uc
  in the extracted tree. The GPL and package copyright are included.
- common/native includes the Mozilla Public License 2.0 source archives
  for cssparser 0.35.0, cssparser-color 0.3.0 and the build dependency
  cssparser-macros 0.6.1. Extract each .crate using tar -xzf.
  Upstream: https://github.com/servo/rust-cssparser
- NVIDIA CUDA runtime and cuBLAS libraries are application-only components.
  The Apache licence does not extend to them. The NVIDIA CUDA Toolkit
  licence, including its redistribution restrictions, is reproduced in
  the notice bundle under licenses/CUDA-EULA.txt. The driver is not included.

## Chromium (Linux and Windows via WSL)

See linux/browser for Chromium 159.0.8154.107 source and build instructions,
including Blink/WebKit, FFmpeg, Hunspell and Symphonia. The browser's
LICENSE, CREDITS.txt and additional notices are also installed under
/opt/local-llm-desktop/licenses/chromium. The upstream credits include
cross-platform acknowledgements; not every named dependency ships here.

## Windows

See windows for the MinGW-w64 notices, Microsoft Reciprocal License and
WiX 3.14.1 wrapper source archive. These are also supplied in the Windows
installation directory. The Windows installer does not distribute Microsoft
Edge, the WSL installer or the Ubuntu image.


## Apple Silicon

Use all parts of HACCU-Apple-Sources from the same release. Verify the
published SHA256SUMS before extraction, then run `shasum -a 256 -c SHA256SUMS`
inside HACCU-Apple-Sources. See notices/ for the component licences,
including the shared application dependencies in notices/shared/. The
application also contains these in Contents/Resources/Notices. Use the
browser sources with their matching revision changes, not just the base
archive. The Linux guest includes Ubuntu arm64 components and its own
kernel. See BUILD-AND-RELEASE.md for the host and guest build sequence.
