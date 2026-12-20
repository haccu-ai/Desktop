# Chromium in HACCU Desktop for Linux x86-64 and Windows via WSL

Both the desktop DEB and the Windows installer’s WSL package include a private, unbranded Chromium 159.0.8154.107
build. Chromium and its dependencies retain their own licences. See the
accompanying `LICENSE` for Chromium's copyright, conditions and disclaimer,
and `CREDITS.txt` for the browser's component notices and licence texts
(also available in the browser at `chrome://credits/`).

This browser uses Chromium's separate shared FFmpeg library (`libffmpeg.so`).
See the **ffmpeg** entry in `CREDITS.txt`, including the GNU Lesser General
Public License, version 2.1. This library is distinct from the application's
standalone FFmpeg tool. An entry in Chromium's credits is not evidence that
a particular codec is enabled.

## Source and configuration

- [Chromium 159.0.8154.107 source, including third_party/ffmpeg](https://commondatastorage.googleapis.com/chromium-browser-official/chromium-159.0.8154.107.tar.xz)
  (SHA-256 `596d17a2623c3537a5972b8f61d511ab79d393ab34a27544e03dffc13c91a009`).
- [Chromium FFmpeg revision 50888952b9399d6f95316f19916d1a8ba31765d5](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/50888952b9399d6f95316f19916d1a8ba31765d5/).
  The archive includes its build rules, generated configurations and notices.
- The build uses upstream sources with Chromium FFmpeg branding, separate
  FFmpeg linkage, proprietary codecs disabled and no HACCU source patches.
  See the Linux browser build instructions in HACCU Desktop's
  `BUILD-AND-RELEASE.md` for the pinned toolchain, build arguments and staging.

## Additional acknowledgements

This software is based in part on the work of the [FreeType Team](https://freetype.org/).

This software is based in part on the work of the Independent JPEG Group.

The LibTIFF component includes software developed by the University of
California, Berkeley. This acknowledgement does not imply endorsement.

The accompanying `supplemental` directory preserves upstream materials for
additional inputs to this Linux build, including header dependencies:

- libdrm: `libdrm-MIT.txt`.
- S2 Geometry Library (Chromium's S2 CellId subset): `S2-NOTICE.txt` and
  `S2-LICENSE.txt`. Chromium's source describes its adaptations in
  `third_party/s2cellid/README.chromium`.
- PipeWire: `PipeWire-LICENSE.txt`.
- Khronos Vulkan Utility Libraries: `Vulkan-Utility-Libraries-LICENSE.md`;
  the Apache License 2.0 text is also in `S2-LICENSE.txt`.

The browser includes code under the GNU Library/Lesser General Public
License (including WebKit and FFmpeg) and Mozilla Public License
(including Hunspell and Symphonia). See `CREDITS.txt` and the corresponding
source archive above for the applicable terms, source and upstream changes.
Nothing in HACCU Desktop's terms restricts your rights under those licences,
including modification for your own use and reverse engineering to debug
those modifications.

Chromium includes selected C files from Takuya Ooura's
[2-dimensional FFT package](https://www.kurims.kyoto-u.ac.jp/~ooura/fft.html)
(28 December 2006) for TensorFlow Lite.
