# Build and release

## Starting from the release

Use a recursive checkout and Node 22.24.0 on Linux x86-64. The public tree omits internal tests. The instructions below cover Linux and Windows; for Mac, see Apple Silicon at the end. The locked package metadata is preserved for artifact verification. Internal test commands in that metadata are not part of this distribution.

To obtain the exact runtime inputs without a private registry, use the Linux DEB from the matching release, not an earlier build with different vendor pins. Verify it against the release SHA256SUMS, then extract without installing in a fresh temporary directory:

~~~sh
work=$(mktemp -d)
version=$(node scripts/product-metadata.mjs displayVersion)
dpkg-deb -x "/path/to/HACCUDesktop_${version#v}_amd64.deb" "$work"
export XDG_CACHE_HOME="$work/cache"
mkdir -p "$XDG_CACHE_HOME/mira/vendor"
cp -a "$work/opt/local-llm-desktop/vendor-cache" "$XDG_CACHE_HOME/mira/vendor/v1"
node scripts/build-phase2.mjs
~~~

Keep that environment for staging. Use the browser and source preparation procedures below for packaging. Do not commit extracted payloads or provide private tokens.

### Private HTTPS providers

The shared Linux launcher (also used in the Windows runtime) checks for an optional administrator-provisioned public certificate bundle at `/etc/local-llm-desktop/extra-ca.pem` inside that runtime. Install only verified public PEM certificates, never private keys. Keep the directory and file root-owned and not writable by other users. Restart HACCU after provisioning or rotating the file. An existing non-empty `NODE_EXTRA_CA_CERTS` takes precedence. This extends trust for the app’s Node process, not just one provider; use the narrowest appropriate certificate. It does not change OS or browser trust. No certificate is shipped. Reprovision after replacing the guest.

## Vendor versions for builds and reviews

For every release, update the **Pinned in** line in the README alongside the installer links, even when neither vendor changed. State the release label, Pi version and llama.cpp inference version with a link to the exact upstream commit. Check them against the release label in `config/product.json`, the Pi dependencies and lockfile, the `third_party/llama.cpp` gitlink and the [dependency register](DEPENDENCIES.md). Do not substitute the downloader or web UI version. Resolve any mismatch before publishing.

Start with the [dependency and vendor register](DEPENDENCIES.md) at the source commit being packaged. The inference engine, downloader and frozen presentation have independent pins. To recover a previous Pi installation, restore both the prior executable and its matching untouched pre-upgrade data backup while HACCU Desktop is closed. Never open a store written by the new Pi with the old executable. Use the API declarations and implementation from the selected packages when reviewing behaviour.

Build the Pi production payload from the lock (vendor code unchanged, unused doom-overlay example excluded) with
`python3 scripts/materialize-pi.py OUTPUT_DIRECTORY`.
After selecting the manifest and staging its verified cache, run
`node scripts/verify-pi-payload.mjs`.
This replaces the historical F0 Pi repack and compatibility-module probe; those are not the current release procedure.


The packaged runtime is identified by `vendor/active-artifacts.json`. The Windows MSI embeds the Linux package.

For an intentional change to a guarded UI file (including a string in `config/ui-text.json`), review the feature diff and append its before/after hashes to `config/frozen-ui-contract.json` in the same change. Record added and removed files as well. Keep the original inventory intact.

## Beta installer revisions

For each changed build handed to testers, increment the beta iteration once.
If the selected Pi or llama.cpp version changed since the previous build, also
increment the third number in `config/product.json` once, even if both changed.
Do not reset the build counter. For example, the upgrade from `v0.1.1.78b` uses
`version: 0.1.2`, `displayVersion: v0.1.2.83b` and `config/legal.json` version
`0.1.2-beta.83`. Rebuilding identical source keeps its revision.

Refresh the product UI hash pair and regenerate notices. Commit these changes
with the release source, then build the requested installers from that exact
commit. See #354 below. Use the display version without the initial `v` in
delivery names, e.g. `HACCUDesktop_0.1.2.83b_amd64.deb` and
`HACCUDesktop_0.1.2.83b_amd64.msi`. Read internal artifact names with
`node scripts/product-metadata.mjs windowsArtifact` and
`node scripts/product-metadata.mjs linuxArtifact`.

Debian compares the numbered beta suffix. Windows Installer compares three
numeric fields, so its third field is the patch number times 1000 plus the
revision (1–999). The original r1 MSI used 0.1.0. An r2 over r1 must offer
Update existing by default, while reinstalling r2 must offer Repair existing.
Record the source commit, revision and package hashes when staging a build.


Public beta preparation only. Nothing in this guide authorizes publication, repository visibility changes or uploads. The owner must separately authorize public distribution.

## Interface updates on every platform

HACCU Desktop reads the installed interface at startup, before opening the prompt. Each running app serves that same interface for its lifetime. A newly installed interface takes effect on the next launch. Every desktop wrapper uses this shared behaviour. An upgrade check should cover an open discussion, reopening its saved replies, and the interface version on relaunch.

## Inputs

The Windows build runs the runtime-module contract in native PowerShell after verifying its inputs and before compiling the MSI.

Use the accepted source commit, Node 22.24.0, selected `vendor/active-artifacts.json` manifests, frozen UI presentation and existing verified payload cache. Both selected payloads were produced with Node 22.24.0 and npm 10.9.9. For development and packaging, extract the verified official Linux x64 archive into ~/.local/v22.24.0 with its top directory stripped, put its bin directory first on PATH and verify Node 22.24.0 and npm 10.9.9. The documents tests expect this layout. `package.json`/lock are the accepted Pi materialization inputs; their historical private npm version is not the application release version. `config/product.json` and `config/legal.json` determine the Debian/MSI/display release identity through `scripts/product-metadata.mjs`. Do not rebuild or modify vendor payloads merely to change the product release label.

Linux packages retain `/opt/local-llm-desktop` and `/usr/bin/local-llm-desktop`; Windows retains the proven dedicated WSL2 ownership, repair, uninstall and prerequisite machinery. No build/runtime/CI dependency on a Legacy checkout remains.

Local reasoning uses the Pi package in the selected artifact and the llama.cpp UI
at the submodule revision recorded in its artifact manifest. Run Pi checks with
`--import ./scripts/phase3-cycle-b-test-preload.mjs`. Regenerate the packaged
llama.cpp reasoning helpers with `node scripts/generate-llama-reasoning.mjs`
when updating that pin and review the upstream request fields in
`ui/apps/chat/src/lib/services/chat.service.ts`.

### Rebuilding the Linux engine (also used by WSL)

In disposable build storage, check out the selected llama gitlink and apply
`scripts/phase3-cycle-a-llama-public-model-facts.patch` there. Leave the source
submodule clean. The patch also exposes mtmd’s existing no-allocation check with text model metadata so incompatible vision files can be omitted before fitting. Run `scripts/build-llama-runtime.sh` in an isolated build environment with
`SRC` pointing to the patched checkout and `BUILD` to its build directory.
Use Vulkan development headers and a Vulkan shader compiler, plus Meson, Ninja, DirectX headers and the Mesa build prerequisites. Set `MESA_ARCHIVES` to a directory containing the two Ubuntu source archives pinned in `scripts/build-wsl-vulkan.sh`. This builds the private WSL driver without installing it on the host.
Keep the build script’s dynamic backends and CPU variants enabled. Both package paths require bubblewrap to verify startup without a graphics driver.
The HACCU Desktop facts helper and upstream server/fitter share this build. Do not build
a replacement chat frontend. Then run `scripts/pack-llama-runtime.py BUILD DONOR OUTPUT`
with those directory **arguments**: DONOR is the verified 78b inference (v1.1.1)
payload (unchanged CUDA libraries, notices and UI bridge members only).
The packer emits a content-addressed archive and manifest, not a release.
For local candidate assembly, place its verified manifest under the component
in `vendor/manifests`, select its ID in `vendor/active-artifacts.json`, and
extract its archive into the matching empty cache payload directory. The normal
artifact verifier must pass before staging; do not replace files after verification.
Rebind the llama notice input and regenerate notices before packaging.

The facts helper also links the server’s mtmd library. On an engine update,
compare `native/phase3-cycle-a/projector.hpp` with the server’s projector
settings and the public mtmd estimate API. Run the projector-fit tests and
check a real vision model with a nonzero GPU selection. The standalone fitter
does not include that companion: add its measured reservation once, in selected
device order. Keep the separate downloader and frozen chat UI pins unchanged
unless reviewed independently.

## Corresponding source and recipient notices (#457)

Ship one **HACCU-Sources** companion directory alongside both installers,
without charge or login, with the same access as the binaries. Keep each
version available with its binaries and meet the covered licences' retention
periods, including MPL 1.1 §3.2. Retain prior versions rather than overwriting
them when replacing downloads. Do not substitute the development repository,
build cache, source links alone or release review evidence.

Use Python 3.11+, GNU tar, xz and zstd. Prepare the pinned FFmpeg and WiX
materials below. Set BROWSER_INPUT to a directory containing the exact
chromium-159.0.8154.107.tar.xz, LICENSE and CREDITS.txt described in the
Linux browser instructions. Keep those two verified texts also under
build/browser-input. Set CRATES to the directory containing the three original
.crate files named in packaging/native-source-kit.py (from static.crates.io,
not unpacked or repacked). From the same source revision as the installers:

```sh
node scripts/platform-notices.mjs --check
node scripts/assemble-source-delivery.mjs --assemble HACCU-Sources "$BROWSER_INPUT" "$CRATES"
# Record the printed SHA256SUMS digest independently alongside the installer hashes.
node scripts/assemble-source-delivery.mjs --check HACCU-Sources "$RECORDED_DIGEST"
```

The output directory must not exist. Check the downloaded copy against that
same recorded digest before release. Serve large files from a host that
supports their size. The embedded guide is legal/SOURCE-GUIDE.md.

For GitHub Releases, split the verified directory into numbered volumes.
For example, from its parent directory, using a new empty output directory:

```sh
mkdir release-assets
7z a -mx=0 -v1800m release-assets/HACCU-Sources-0.1.2.83b.7z HACCU-Sources
7z x release-assets/HACCU-Sources-0.1.2.83b.7z.001 -oreadback
diff -qr HACCU-Sources readback/HACCU-Sources
(cd readback/HACCU-Sources && sha256sum -c SHA256SUMS)
```

Replace the example version throughout for a new build. Copy the two verified,
publicly named installers into the same output directory. From that directory run
`sha256sum *.deb *.msi *.7z.* > SHA256SUMS`. The outer checksums cover the
download files; the manifest inside the companion covers its extracted contents.
Verify the public downloads against the recorded hashes, not just the filenames.
Do not publish the internal WSL package, staging directories, test data or logs.

On an intentional component change, review exact original terms and source first.
Use node scripts/platform-notices.mjs --refresh to bind reviewed platform
materials, inspect the new catalogue and diff, then repeat verification.
Do not refresh to bypass an integrity failure.

## Windows source prerequisite

The pinned MinGW-w64 toolchain builds the browser supervisor, GUI launcher and installer-only folder check from source. Run `node scripts/build-search-browser-windows.mjs` before the native launcher tests. The Windows staging command also runs this check. Include `build/windows-launcher/HACCU.exe` in the Windows test checkout. Do not distribute the former VBScript launcher.

For the transition from the Edge-based Windows desktop, put the backup requirement above the installer links in the release notes. Existing users must export a HACCU backup before installing, then import it and verify their chats and files. Test this with disposable data; retaining the runtime alone does not migrate browser storage.

Before staging the Windows MSI, save the [WiX 3.14.1 source archive](https://codeload.github.com/wixtoolset/wix3/tar.gz/b40e9a32c24033e11b77baf2c91a704382f898ed) as
`build/windows-source/wix3-wix3141rtm.tar.gz` (SHA-256 `d8f11d479cfacbeaf3bda133c2b00a200457fbc239d1e3b0edd6463fbb9853d9`).
Run `python3 packaging/windows/wix-source.py`. The wrapper stages the pinned
source subset with WiX and MinGW-w64 notices. Do not ship the upstream test fixtures.

## Candidate assembly

```sh
node scripts/product-metadata.mjs
node scripts/generate-third-party-notices.mjs --check
node scripts/stage-linux-package.mjs --candidate
```

The audited document dependency payload is reproducible from `vendor/inputs/documents-public-beta` using `node scripts/materialize-documents.mjs` when its immutable selected cache is genuinely missing. The producer requires a clean production npm audit; if new advisories block reproduction, retain the verified artifact and review the dependency pins rather than bypassing the gate. It refuses an existing work directory instead of erasing or retrying it; inspect retained failures. It changes no Pi/llama payload. Stage the exact FFmpeg corresponding sources once with `node scripts/stage-ffmpeg-source.mjs`; they are included in the package alongside its GPL notices.

The candidate mode produces a clearly marked **unaccepted** package for installation checks. It does not pass the final release gate or clear notice/licence/platform issues. Staging uses only Git-tracked nominated files and the fully verified selected payloads; it excludes working data, credentials, QA logs, model weights and incidental untracked files. Node, the existing HACCU Desktop supervisor and exact accepted FFmpeg executable are carried in the package. ABI dependencies come from the supported OS package manager.

Candidate output is under `build/artifacts`; the staged filesystem is `build/deb-root`. The installed-file inventory binds source, candidate status, release version, modes and file hashes. Verify the actual extracted/installed copy, not merely its filename:

```sh
/opt/local-llm-desktop/node/bin/node /opt/local-llm-desktop/scripts/verify-installed-tree.mjs --root /opt/local-llm-desktop --allow-candidate
```

The final builder without `--candidate` requires clean tracked source and known declared licences for shipped components and hash-exact provided notices. The final verifier without `--allow-candidate` rejects candidate packages. Declaration-only upstream packages and unshipped optional model metadata remain explicitly reported; no missing notice is reconstructed and no legal certification is inferred from a test pass. Keep raw results and original failures outside the shipped document set.

## Finite acceptance

On a clean supported Linux installation: install, start with no default chat target, select an existing small representative model or configured provider, chat, use a document/project, restart with history/settings intact, second launch, model switch/cancel, normal File/Exit and actual last-window cleanup. Verify update/repair/uninstall/reinstall retain byte-identical user sentinels and usable chats. Verify occupied-address refusal and changed payload rejection. Reuse exact unchanged owner tests and previous normal-model evidence; do not repeat model benchmarks or rebuild native vendors.

On actual Windows 11/WSL2: build the WiX MSI around the verified internal WSL DEB, not the Linux desktop DEB, into a fresh empty output directory separate from its inputs; previous output/evidence is never automatically erased. Same-version repair reinstalls the frozen hash-verified package and compares its exact installed inventory before recording success. Close the app before update/repair; the existing AppProcess incarnation lease excludes new launches throughout replacement, and retained cleanup debt blocks admission. Normal close/repair does not force-stop WSL; Microsoft controls its idle lifetime. Explicit Remove Data confirms first and holds that same lease through unregister; Cancel never terminates a runtime. Then prove ownership refusal, prerequisites/reboot, custom location, WSLg Chromium launch, native dialogs, repair/update and retained-data uninstall/reinstall, plus graceful owned-only shutdown. Linux syntax tests or fake command runners cannot supply those results. Test a real microphone and native desktop handoffs on the target platform. Missing credentials/hardware remains explicit, never a mocked PASS.

Build the DEB and Windows wrapper from the same HACCU Desktop commit. For a launchable Windows test installer, run `node scripts/stage-linux-package.mjs` without `--candidate`, then run `bash packaging/windows/build-msi.sh`. This stages the wrapper inputs; it does not produce the MSI on Linux. Transfer the entire contents of `build/windows-wsl-input` to a fresh Windows directory. With WiX 3.14 installed, run the following in Windows PowerShell from that directory, using a new output path outside the inputs:

```powershell
.\build.ps1 -InputDir $PWD.Path -BuildRoot "$env:USERPROFILE\HACCU-83b-output"
```

Verify the extracted MSI’s embedded LinuxPackageFile against the internal DEB hash, then rename the MSI for delivery. The installed runtime rejects candidate-only payloads. The Windows launcher supplies the installed Windows host path, which lets the shared app use the packaged WinForms dialog for local GGUF selection and translate the chosen drive path with WSL. Linux uses its existing chooser. Both pass the selection to the same model and GPU setup.

For the Windows model-picker check, start greenfield with no preloaded models or settings. Reach Model setup through the visible first-run screens. Open Local model, confirm the Windows chooser filters for GGUF files, cancel once, then reopen it and select a GGUF from a Windows drive folder with spaces in its path. Confirm setup proceeds to the shared model and GPU controls. Record the source commit, DEB hash and MSI hash for the run.

For a runtime installed outside the wrapper's default `runtime` directory, pass that same `-InstallationRoot` to `verify-install.ps1` along with `-InstalledRoot` for the wrapper. Verification retains the existing owned-distro and package-hash checks; it does not relocate or repair data.

## Release gate

**Release packaging (Mantis #354).** Standard testing and distribution: one Linux .deb with Chromium included, the standard Windows MSI and an Apple Silicon DMG. Offline installers are CLOSED by owner decision, 17 December 2026. Do not build, test or distribute them. Windows setup requires internet access. Do not substitute a Linux archive or require a separate browser installation. Verify online installation on Ubuntu and Mint starting with Firefox alone, preserving the default browser. Test standard Windows online. Record hashes, sizes, fresh installs, local replies and upgrade retention in #354. The current optional browser recommendation alone does not satisfy #463.

Resolve the public-beta first-party permissions, actual shipped component notices and corresponding-source obligations, complete dependency and secret-history triage, pass installed Linux/Windows acceptance and owner UAT, freeze the final source/package hashes, complete the required whole-source review and confirm both repositories/active branches synchronized. Then await the owner's separate publication instruction. No claim of every-model support or speed certification is needed; MTP/separate-draft expansion remains later work.

For an existing Windows installation, exercise both the exact installed MSI and a rebuilt MSI with the same displayed version. Both should offer Repair existing first. A higher MSI product version should offer Update existing first. Confirm that cancelling the wizard or backing out of the fresh-install warning preserves the profile. Exercise confirmed erasure only on a disposable owned runtime. Windows keeps externally selected model and document folders outside that runtime. A preserving installation repairs the packaged Windows files and completes the Linux package repair on the next launch.

The DEB uses dpkg version comparison and debconf before unpacking. A frontend that suppresses questions can replace the program files immediately. In that case the desktop launcher asks about the current user's existing profile at its next graphical launch. A package manager cannot authorise erasure of a different user's profile. The Windows wrapper handles its own confirmation when installing the embedded DEB.

## Desktop search

The Linux and Windows installers use the shared search broker with HACCU Desktop’s own search profile. Linux uses the same Chromium-family executable selection as the app window. Windows runs the bundled Chromium under the Linux supervisor in WSL2 with WSLg. Verify setup and a second launch with the same profile. Do not transfer Edge cookies. Verify two searches by different personas in one chat, including both returned links.

### Standard Linux DEB (#463)

Use the pinned private runtime archive prepared below. Run
`bash packaging/linux/build-deb.sh` from clean source. Deliver only the DEB
under `build/artifacts/desktop/`, renamed as above. The internal package in
`build/artifacts/` generated directly by stage-linux-package.mjs is for the
Windows wrapper, never Linux users. Verify the extracted private browser with
no system browser on PATH, normal sandbox and disposable profile; check
Firefox stays default. For a changed Chromium input, recheck the credits, corresponding sources and
update procedure. Record installed Mint/Ubuntu acceptance separately.

#### Linux browser inputs and maintenance (#457)

Both packages ship the same unbranded Chromium. Windows runs the Linux desktop entrypoint under WSLg. The application and search use separate Chromium profiles. The
archive below is a build input, **not** a download for users. The exact
runtime and notices are pinned in packaging/linux/stage-browser.mjs.
No system browser is replaced. The browser's libffmpeg.so and the separate
Ubuntu FFmpeg command for transcription are different artifacts.

Maintainer rebuild (Linux amd64, as an ordinary user): verify the
[159.0.8154.107 upstream archive](https://commondatastorage.googleapis.com/chromium-browser-official/chromium-159.0.8154.107.tar.xz)
against its .hashes and SHA-256
`596d17a2623c3537a5972b8f61d511ab79d393ab34a27544e03dffc13c91a009`.
Extract into a clean build workspace. Use the dependencies listed in
build/install-build-deps.sh and the archive's bundled tools and PGO data.
This archive's Clang revision stamp was blank. Verify the
[DEPS compiler](https://storage.googleapis.com/chromium-browser-clang/Linux_x64/clang-llvmorg-24-init-17044-gc3223914-1.tar.xz)
(SHA-256 `4312432fd57f94766b62264161ec4afabeaca066fc812cf038efa88c154ef4da`).
Compare its bin/clang with third_party/llvm-build/Release+Asserts/bin/clang
byte for byte before mounting the corresponding cr_build_revision read-only
at that tool directory's cr_build_revision. Do not invent a stamp.

From the repository, with SRC the absolute extracted tree, SCRATCH an
empty directory and a clean build/browser-input, use a network-isolated
compiler environment. Keep source read-only except out and the PGO profile
timestamp. Use pinned Node and Playwright for notices.

```bash
set -eu
mkdir -p "$SRC/out/Release" build/browser-input
cp packaging/linux/chromium.gn "$SRC/out/Release/args.gn"
(
  cd "$SRC"
  buildtools/linux64/gn gen out/Release --fail-on-unused-args
  buildtools/linux64/gn args out/Release --list --short >out/Release/flags
  for flag in 'is_cfi = true' 'use_thin_lto = true' 'chrome_pgo_phase = 2'; do
    grep -Fx "$flag" out/Release/flags
  done
  third_party/ninja/ninja -C out/Release -j12 chrome chrome_sandbox
)
bash packaging/linux/collect-chromium.sh "$SRC/out/Release" "$SCRATCH"
cp "$SRC/LICENSE" build/browser-input/LICENSE
node packaging/linux/chromium-credits.mjs "$SCRATCH/browser/chrome" build/browser-input/CREDITS.txt
bash packaging/linux/package-chromium.sh "$SCRATCH/browser" build/browser-input
```

For this qualified build the 242-file collection manifest hashes to
`f3563dc4abfdab0a6257bf4a3dae84d15733b1df9a262e77741b6dd51987f378`.
The packaging step omits the two optional Qt shims for GTK and renames
chrome to chromium for the existing AppArmor path. An independent build
can produce different bytes: review and requalify, never waive a mismatch.
Verify that the private library lacks AAC/H.264 decoders and that WAV, MP3,
Opus, microphone capture, transcription and sandboxing work. Check the
credits against chrome://credits/ and retain the exact source, build
instructions, notices and checksums alongside the public download.
Verify anonymous access and matching bytes before announcement.

The release maintainer checks Chromium advisories
before each release and between releases. The private copy is **not** updated
by apt. For an affected build, review the fix, refresh the entire matched set
and executable/notice pins, recheck sandbox, display, search, existing profile
and default browser, and ship the corrected Linux package promptly or withdraw
the affected download. Do not silently fetch a browser during user setup.

### Apple Silicon (arm64, macOS 14 or later)

Build from the release commit, not a user installation. The DMG contains a Swift host, Chromium 162.0.8238.0 (Mac_Arm snapshot 1782178, revision 7e3cdb99e343b187ab90878a1acc56417f2eae90), Node v22.24.0 and native Metal/CPU inference. An isolated Linux arm64 guest uses Ubuntu Noble kernel 6.8.0-163-generic (6.8.0-163.163). No model or user profile belongs in the image.

1. Use a clean Linux build directory with Bash, Node 22, Python 3, clang/lld 18, CMake, Ninja, Git, GNU tar, cpio and squashfs-tools with zstd. Set `W` to the absolute checkout path. Check `packaging/macos/image/inputs.sha256` and the Apple source delivery for the pinned kernel, packages, Node, libraries and licenses. Run `bash "$W/packaging/macos/image/inputs.sh"` to apply the Apple-specific changes in staging only. Extract the ARM libc, Linux headers, GCC 13, libstdc++ and OpenSSL development and runtime packages under `sysroot/`. Set `LLAMA_REPO` to a local llama.cpp Git repository containing both commits named in `image/cross-build.sh` and run that script. Cross-compile `native/process-supervisor/main.cpp` for aarch64-linux-gnu with the same sysroot, C++17 and lld into `fixture/build/phase2-supervisor/bin/mira-process-supervisor`.
2. Stage the verified ARM Node, Pi, documents-service, Ubuntu root and FFmpeg dependencies. The layout is defined by `image/{closure,stage,inventory}.py` and `image/initrd.sh`; point `PAYLOADS` at the Pi and documents artifacts. Run `bash "$W/packaging/macos/image/assemble.sh"`. Verified, unchanged dependency trees can be reused instead of rematerializing them: check Pi and documents payloads against their manifests and check the system libraries, boot modules, configuration and certificates with `image/closure-lock.py`. Always restage the application, startup scripts, metadata and search helpers from the release tree and regenerate the guest filesystem and initrd.
3. On Apple Silicon with Xcode command-line tools, unpack the patched server source from step 1 as `llama/` and copy `apple-inputs/native/phase3-cycle-a` as `driver/` under a clean `metal/` directory. Provide CMake in `metal/cmake/data/bin` and run `packaging/macos/build-metal.sh` with Bash from `metal/`. In the staging root, place verified macOS Node at `macnode/node`, the extracted Chromium snapshot at `chromium/chrome-mac/Chromium.app` (sign the staged browser inside out with `sign-browser.sh`), the release source delivery's `notices/` as `Notices/`, and `src/branding/desktop.png` as `desktop.png`. Transfer `Image`, `runtime.sq`, `session.initrd`, `Info.plist` and `search/` with their SHA-256 inventory and verify it. Use absolute paths for the staging root and new destination.
4. Run the following with `W` pointing to the release checkout on the Mac, `stage` to the staging root and `output` to a new app directory:

```bash
bash "$W/packaging/macos/bundle.sh" "$stage" "$output"
codesign --verify --deep --strict "$output/HACCU Desktop.app"
hdiutil create -volname "HACCU Desktop" -srcfolder "$output" -format UDZO HACCUDesktop_0.1.2.83b_arm64.dmg
codesign --force --sign - --timestamp=none HACCUDesktop_0.1.2.83b_arm64.dmg
codesign --verify --strict HACCUDesktop_0.1.2.83b_arm64.dmg
hdiutil verify HACCUDesktop_0.1.2.83b_arm64.dmg
shasum -a 256 HACCUDesktop_0.1.2.83b_arm64.dmg
```

These signatures are ad hoc, not Developer ID or notarisation. Test the mounted and copied app on real hardware, including an actual local reply, retained profile and clean shutdown. A local build launch does not establish Gatekeeper acceptance of an internet download.
