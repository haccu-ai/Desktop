# HACCU Desktop

**72b beta** · [Windows 11 x64 (.msi)](https://github.com/haccu-ai/Desktop/releases/download/v0.1.1.72b/HACCUDesktop_0.1.1.72b_amd64.msi) · [Linux x64 (.deb)](https://github.com/haccu-ai/Desktop/releases/download/v0.1.1.72b/HACCUDesktop_0.1.1.72b_amd64.deb) · [SHA256SUMS](https://github.com/haccu-ai/Desktop/releases/download/v0.1.1.72b/SHA256SUMS)

HACCU Desktop first-party code is licensed under Apache 2.0; third-party components retain their own licences.

HACCU Desktop lets you chat with local or hosted models, organise conversations and documents into projects, and ask several personas to discuss a question. It uses Pi and llama.cpp.

[First conversation](USER-MANUAL.md#first-conversation) · [Models](USER-MANUAL.md#model-settings) · [Backups and imports](USER-MANUAL.md#backups-and-imports) · [Privacy and storage](legal/PRIVACY-AND-STORAGE.md)

## Choose an installer

For published builds, use the [Releases](https://github.com/haccu-ai/Desktop/releases) section of the HACCU Desktop GitHub repository. Choose the installer for your system from the same release as its `SHA256SUMS`. The beta installers are unsigned. Compare the entire hash with the entry for your filename. If it differs, stop. Do not disable system protection to install the app.

| System | 72b installer | Check from the download folder |
| --- | --- | --- |
| Windows 11 x64 | `HACCUDesktop_0.1.1.72b_amd64.msi` | PowerShell: `Get-FileHash .\HACCUDesktop_0.1.1.72b_amd64.msi` |
| Ubuntu 24.04 or Linux Mint 22 x86-64 | `HACCUDesktop_0.1.1.72b_amd64.deb` | Terminal: `sha256sum HACCUDesktop_0.1.1.72b_amd64.deb` |

No model is bundled. You can use an existing GGUF file or connect a provider. Before updating, [back up your work](USER-MANUAL.md#backups-and-imports). There is no macOS installer in this beta.

**Corresponding source:** The two `HACCU-Sources` volumes are not needed to install the app. To inspect the supplied sources, download both parts from the same release, verify their hashes and open `.7z.001` with 7-Zip alongside `.002`. Read [the source guide](legal/SOURCE-GUIDE.md). GitHub’s automatic source archive alone is not the full companion.

In the source checkout, see the [dependency and vendor register](DEPENDENCIES.md) for vendor versions, lockfiles and platform inputs.

## Linux

Target: x86-64 Ubuntu 24.04 or Linux Mint 22, and a compatible NVIDIA driver. The current CUDA runtime links to the driver even before a chat model is selected; CPU-only packaging is not yet qualified. The package carries Node and the verified Pi/llama/document runtimes. It does not require a CUDA toolkit or a GitHub token. Models are not bundled.

Open the DEB in your package manager, or run this command from the download folder:

```sh
sudo apt install ./HACCUDesktop_0.1.1.72b_amd64.deb
```

On a fresh install, HACCU tries to open automatically when it can identify your unlocked Linux desktop. If it does not open, use the applications menu or run `local-llm-desktop`. The app looks for Chromium, Chrome or Edge on your system path, then falls back to its bundled Chromium. It does not change your default browser. For a browser you manage yourself, run `local-llm-desktop --no-browser` and open the displayed local URL; finish with File → Exit.

Select an existing chat model using the model control, then choose the available GPUs and a fitted context profile. No default chat model is downloaded or selected. Image/audio operations depend on the selected model or a configured specialist; image generation requires a supported configured provider. A model lacking those capabilities is not made capable by installing HACCU Desktop.

## Your data

Program files are installed under `/opt/local-llm-desktop`. Conversations, project files, preferences and the dedicated browser profile are outside the package, normally under `~/.local/share/local-llm-desktop`. Verified downloaded model assets normally use `~/.cache/mira/models/v1`; your chosen external GGUF files remain where you put them. Uninstalling the package does not erase these locations. Keep backups of important work. To remove the Linux package, use your package manager or run `sudo apt remove haccu-desktop`.

HACCU Desktop remembers the local browser address to preserve browser-stored history. If another application occupies that address, close the conflicting application or use an explicitly separate test data root; HACCU Desktop must not adopt or kill the other listener. Ordinary second launch reopens the existing HACCU Desktop incarnation. Do not run two installations against the same data directory simultaneously.

## Windows

Open the MSI and follow setup. You need internet access, Microsoft Edge and a computer capable of running WSL2 with virtualisation enabled. Setup may request administrator permission and a restart. After signing back in, setup resumes automatically. If it does not reappear, open HACCU Desktop from the Start menu to continue. HACCU Desktop runs in its own WSL2 distribution, with Edge displaying the app.

For an existing installation, review the update, repair or fresh-start choices carefully. Use the data-retaining option to keep your work. See [closing, updating and removing](USER-MANUAL.md#closing-updating-and-removing).

## What changed in 72b

- Read-only threads now load in sections. Successful imports clear automatically. Startup and installation handoff have been updated.

- Very long threads load in sections. Scroll up to see older messages. Local models can continue oversized imported chats using recent messages without rewriting the transcript.
- Thread tabs shorten as space runs out. Arrows appear only when you need to scroll. Message notes and tags are available after a response finishes.
- Local model fitting uses the current hardware inventory. Auto can be recalculated when the available hardware changes.
- Both desktop launchers show closing progress while the app shuts down.

## Help and development

- [User manual](USER-MANUAL.md): everyday controls and troubleshooting.
- [Build and release](BUILD-AND-RELEASE.md): reproducible inputs and bounded acceptance.
- [Security](SECURITY.md): responsible reporting.
- [Licence](LICENSE), [beta terms](legal/BETA-TERMS.md), and [third-party notices](legal/THIRD-PARTY-NOTICES.txt).

For source development, use Node 22.24.0 and `npm ci`. `node scripts/build-phase2.mjs` consumes the exact selected vendor artifacts and builds HACCU Desktop's small process supervisor; it is not a new llama build. See [Build inputs](BUILD-AND-RELEASE.md#starting-from-the-release) for the verified cache.
