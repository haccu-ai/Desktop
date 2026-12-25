# HACCU Desktop dependency and vendor register

Use this page for the dependencies **selected by this source revision**. It indexes the manifests used by the build; it does not choose versions independently. To investigate an older installer, open this page and its manifests at that installer’s source commit, not today's main.

| Component | Selected version or revision | Where to verify it |
| --- | --- | --- |
| Pi agent and provider SDK | 1.11.0 | [Direct dependencies and family overrides](package.json), [exact npm tree](package-lock.json), selected Pi artifact |
| llama.cpp inference and model router | v1.2.0-dev, commit `3432cc9a` (b13583) | [Source gitlink](third_party/llama.cpp), selected llama artifact |
| llama model downloader | commit `cd959bae` (0.9.0) | Selected downloader artifact; **not** the inference engine |
| Frozen stock chat interface | commit `c1d0e7a0` (0.3.0 donor) | [Frozen presentation and source artifact ID](config/frozen-ui-presentation.json); independent of the running engine |
| Node.js, shipped | 22.24.0 | [Component inventory](legal/third-party-inventory.json); the engines range in package.json is not the shipped version. Both selected Pi and documents payloads use Node 22.24.0 and npm 10.9.9 |

**Complete component list.** The [generated third-party inventory](legal/third-party-inventory.json) lists components by name, version or source identity, family and scope. Its [notice summary](legal/THIRD-PARTY-SUMMARY.md) explains the licensing scope. The [active artifact selector](vendor/active-artifacts.json) identifies the four selected payloads: look up the selected ID under [artifact manifests](vendor/manifests/) for its exact inputs, file inventory and archive hash. Other manifests in that directory are not necessarily active.

| For exact versions of… | Use |
| --- | --- |
| Documents service, parsers, OCR and export libraries | [Direct dependencies](vendor/inputs/documents-public-beta/package.json), [full locked tree](vendor/inputs/documents-public-beta/package-lock.json), [selected service](config/distribution/documents.json) |
| Development-only packages, including Playwright | [Development dependencies](package.json) and [full lockfile](package-lock.json); these are not a list of packages shipped to users |
| Native runtime libraries and platform packages | Selected llama recipe and inventory; [Ubuntu](config/distribution/os-noble.json), [Mint](config/distribution/os-mint22.json), [TLS roots](config/distribution/tls.json), [FFmpeg corresponding source](config/distribution/ffmpeg-source.json) |
| Chromium (Linux and Windows via WSL) | [Browser build and notices](packaging/linux/CHROMIUM.md), [runtime pins](packaging/linux/stage-browser.mjs) and [source guide](legal/SOURCE-GUIDE.md). Windows uses WSLg for the main window. |
| Apple Silicon browser and guest | Chromium 162.0.8238.0 (Mac_Arm snapshot 1782178), Ubuntu Noble kernel 6.8.0-163-generic. See [Apple build inputs](packaging/macos/image/inputs.sha256) and HACCU-Apple-Sources. |
| Windows setup downloads (WSL and Linux image) | [Windows setup inputs](packaging/windows/runtime-config.json), including versions, filenames and hashes |
| Optional models | [Download catalogue](config/model-downloads.json) and [model provenance](legal/MODEL-PROVENANCE.md); user-selected weights and hosted services are not bundled dependency versions |

**When a dependency changes:** update its selecting input and corresponding lock, manifest and notices in the same change. Update this summary if a displayed value changes. For Pi and llama.cpp, verify the active artifact manifests against the selecting inputs above. Run the matching [build-guide pin and inventory checks](BUILD-AND-RELEASE.md). Do not rewrite historical reviews to make old findings appear to cover a new vendor version.
