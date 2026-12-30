# HACCU Desktop

## What is HACCU Desktop?

HACCU Desktop is a workspace for working with AI models, your conversations and your documents. You can run models locally on your own computer, connect to online AI services, or use a combination of both.

## What can I do with it?

- **Work with different AI models** — switch between local models and connected AI services within the same application.
- **Organise your work** — bring conversations, documents and other reference material together in projects and portfolios.
- **Create specialist AI personas** — give each persona its own instructions, model and reference library.
- **Hold roundtable discussions** — bring several personas together to examine a question from different perspectives.
- **Work with your documents** — search indexed material and ask questions about its contents.
- **Keep track of useful information** — tag and annotate individual prompts, responses and other material.
- **Create reports** — turn selected material into reports that you can edit, save and share.
- **Bring your existing conversations with you** — import from Claude, ChatGPT, AnythingLLM and Open WebUI.
- **Control access to your computer** — choose what AI agents are permitted to access and do.

HACCU Desktop is available for Windows, Linux and Apple Silicon Macs. Its official GitHub repository is [haccu-ai/Desktop](https://github.com/haccu-ai/Desktop).

**[Download the latest published installers and checksums](https://github.com/haccu-ai/Desktop/releases/latest)**

HACCU Desktop first-party code is licensed under Apache 2.0; third-party components retain their own licences.

[First conversation](USER-MANUAL.md#first-conversation) · [Models](USER-MANUAL.md#model-settings) · [Backups and imports](USER-MANUAL.md#backups-and-imports) · [Privacy and storage](legal/PRIVACY-AND-STORAGE.md)

## Choose an installer

For published builds, use the **Releases** section of the HACCU Desktop GitHub repository. Choose the installer for your system from the same release as its `SHA256SUMS`. The Windows and Linux installers are unsigned. The Mac app is ad-hoc signed, not signed with an Apple Developer ID or notarised. Compare the entire hash with the entry for your filename. If it differs, stop. Do not disable system protection to install the app.

| System | 91b installer | Check from the download folder |
| --- | --- | --- |
| Windows 11 x64 | `HACCUDesktop_0.1.2.91b_amd64.msi` | PowerShell: `Get-FileHash .\HACCUDesktop_0.1.2.91b_amd64.msi` |
| Ubuntu 24.04 or Linux Mint 22 x86-64 | `HACCUDesktop_0.1.2.91b_amd64.deb` | Terminal: `sha256sum HACCUDesktop_0.1.2.91b_amd64.deb` |
| macOS 14 or later, Apple Silicon | `HACCUDesktop_0.1.2.91b_arm64.dmg` | Terminal: `shasum -a 256 HACCUDesktop_0.1.2.91b_arm64.dmg` |

No model is bundled. You can use an existing GGUF file or connect a provider. Before updating, [back up your work](USER-MANUAL.md#backups-and-imports).

**Corresponding source:** You do not need source archives to install HACCU. For Windows and Linux, use `HACCU-Sources`. For Mac, use `HACCU-Apple-Sources`. Download every part of the relevant set from the same release, verify the hashes and open its `.7z.001` file with 7-Zip alongside the other parts. See the [source guide](legal/SOURCE-GUIDE.md). GitHub’s automatic source archive alone is not the full companion.

**Development source:** Pi **1.11.0** and llama.cpp **v1.2.0-dev** (b13583, [commit `3432cc9a`](https://github.com/ggml-org/llama.cpp/commit/3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41)).

**Pinned in 91b:** Pi **1.11.0** (agent and provider SDK) and llama.cpp **v1.2.0-dev** (inference engine, [commit `3432cc9a`](https://github.com/ggml-org/llama.cpp/commit/3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41)). See the [dependency and vendor register](DEPENDENCIES.md) for other versions, lockfiles and platform inputs.

## Linux

Target: x86-64 Ubuntu 24.04 or Linux Mint 22. The package carries Node and the verified Pi/llama/document runtimes. It does not require a CUDA toolkit or a GitHub token. Models are not bundled.

Open the DEB in your package manager, or run this command from the download folder:

```sh
sudo apt install ./HACCUDesktop_0.1.2.91b_amd64.deb
```

On a fresh install, HACCU tries to open automatically when it can identify your unlocked Linux desktop. If it does not open, use the applications menu or run `local-llm-desktop`. HACCU Desktop uses bundled Chromium for both the app and search. It does not change your default browser. For a browser you manage yourself, run `local-llm-desktop --no-browser` and open the displayed local URL; finish with File → Exit.

Choose a chat model and context size. If HACCU offers a choice of graphics cards, select the ones you want to use. No default chat model is downloaded or selected. Image/audio operations depend on the selected model or a configured specialist; image generation requires a supported configured provider. A model lacking those capabilities is not made capable by installing HACCU Desktop.

## Your data on Linux

Program files are installed under `/opt/local-llm-desktop`. Conversations, project files, preferences and the dedicated browser profile are outside the package, normally under `~/.local/share/local-llm-desktop`. Verified downloaded model assets normally use `~/.cache/mira/models/v1`; your chosen external GGUF files remain where you put them. Uninstalling the package does not erase these locations. Keep backups of important work. To remove the Linux package, use your package manager or run `sudo apt remove haccu-desktop`.

HACCU Desktop remembers the local browser address to preserve browser-stored history. If another application occupies that address, close the conflicting application or use an explicitly separate test data root; HACCU Desktop must not adopt or kill the other listener. Ordinary second launch reopens the existing HACCU Desktop incarnation. Do not run two installations against the same data directory simultaneously.

## Windows

Open the MSI and follow setup. You need internet access, WSL graphics support (WSLg) and a computer capable of running WSL2 with virtualisation enabled. Setup may request administrator permission and a restart. After signing back in, setup resumes automatically. If it does not reappear, open HACCU Desktop from the Start menu to continue. HACCU Desktop runs in its own WSL2 distribution, using bundled Chromium for both the app and search.

For an existing installation, review the update, repair or fresh-start choices carefully. Use the data-retaining option to keep your work. See [closing, updating and removing](USER-MANUAL.md#closing-updating-and-removing).

## Mac (Apple Silicon)

Open the DMG, drag **HACCU Desktop** to **Applications**, eject the disk image and open the app from Applications. This beta is not notarised. If macOS cannot verify the developer, check the download and follow [Apple’s instructions](https://support.apple.com/en-gb/102445) under **System Settings → Privacy & Security → Open Anyway** only if you trust the source. Managed Macs may not allow this. Do not override a malware or damage warning.

The app uses native Mac file pickers and Metal for supported local models. It runs the shared application in an isolated Linux environment; you do not need to install Linux. Your profile and private model copies are separate from the app, under `~/Library/Application Support/local-llm-desktop`. Allow space for these files. This build is not for Intel Macs.

## What changed in 91b

- Fixed a startup failure after upgrading from earlier releases. If 90b closed during startup, install 91b over it without resetting your profile.

### Also included from 90b

- Local model startup now recovers when an older graphics card selection is no longer available.

- Updated the bundled file-matching dependency in Pi and the documents service to address [GHSA-p9q2-3w37-w9wr](https://github.com/advisories/GHSA-p9q2-3w37-w9wr).
- HACCU checks whether your reasoning setting was saved if the connection is interrupted.
- Expand **Processing reply** to see a live preview when the model provides one.
- In light mode, a black warning triangle on yellow makes Full Access easier to spot.
- If you try to save an export in a folder reserved for HACCU, Save As opens again so you can choose another folder without recreating the export.

## What changed in 87b

- HACCU now checks which connected models can handle microphone and image requests and uses the connections you approve.
- Browser sign-in returns you to HACCU more reliably on Windows, Linux and Mac. The Mac app no longer shows Chromium’s missing Google API keys notice.
- Interrupted coding imports recover task assignments without granting access to folders.

## What changed in 86b

- Windows setup can resume an interrupted Ubuntu download instead of starting again. It checks the complete file before using it.
- Setup now distinguishes a busy application from a folder it cannot safely use and records more detail if setup stops early.

## What changed in 85b

- CodeSeam brings coding conversations, tasks, workspaces and a code editor together. You can import coding threads from Codex and Claude Code.
- Choose graphics cards per model and optionally use a local model to help with chats or coding.
- Improved Windows setup, sign-in, imported conversations and handling of long conversations.

## What changed in 84b

- Windows setup can recognise a late-opening app window and refresh the desktop shortcut when selected.
- Fixed a model loading failure when using integrated Intel graphics alongside NVIDIA on Windows.
- Local replies now show progress while the model processes the conversation. The progress indicator does less work on slower computers.

## What changed in 83b

- First Apple Silicon beta.
- The model list refreshes while you browse it. HACCU checks for models too large for the computer before attempting a lengthy load.
- Automatic checking of Downloads for multi-file Claude exports is now opt-in. You can still choose files yourself.
- If a message will not fit even after the conversation is shortened, it is no longer treated as a processed turn.

## What changed in 82b

HACCU can now use compatible Intel and AMD graphics through Vulkan for local models. NVIDIA acceleration is still available. If no usable graphics device is found, you can run models on the CPU or use a connected provider.

## What changed in 81b

Windows setup now downloads missing Ubuntu components through Windows and shows progress. On both Windows and Linux, HACCU can start and run local models on the CPU when NVIDIA acceleration is unavailable.

## What changed in 80b

If your chat model can’t read images or transcribe speech, HACCU can use another model already loaded on your computer. You can also choose a connected provider without changing your chat model. Review those choices in **Settings → Models → Advanced**.

This update keeps pending questions when conversation instructions change, preserves reports and annotations during backup restores, and fixes report selection and export problems.

## What changed in 79b

This update adds support for Glimmer 1.5 and accounts for optional vision files when fitting local models. It also improves Google sign-in after a password retry, keeps provider settings when you edit a connection and excludes empty chats from the list of threads you can add to a project.

## What changed in 78b

On a new Windows installation, if the folder contains unrelated files, choose **Change** and select an empty folder. Setup leaves your files alone. Repair and upgrades keep the installation location you chose. Linux and the Windows WSL runtime now use the same package location setting.

## What changed in 77b

Windows setup no longer needs VBScript. It checks again if Windows fails to respond and can use a second update method if the WSL web download fails.

## What changed in 76b

You can now build a report from selected passages, specify its audience and aim, and include notes and different perspectives. Preview and edit the report before saving or sharing it, or save a draft and come back later. You can still save selected messages as written without asking a model to rewrite them.

This update also improves recovery when a long conversation reaches its context limit, helps the model find passages in earlier messages and fixes startup problems when restoring a local model.

## What changed in 75b

The graphics card chooser no longer reopens just because available memory changed. Free and total memory now line up across cards. HACCU uses its bundled Chromium for the desktop and web search.

## What changed in 74b

This security update strengthens file checks, protects existing files during setup and checks the programs HACCU starts on Linux and Windows Subsystem for Linux.

See the [74b release notes](https://github.com/haccu-ai/Desktop/releases/tag/v0.1.1.74b) for changes and known limitations.

## What changed in 73b

Windows now uses bundled Chromium for both the app and Google search. Export a HACCU backup before upgrading and restore it afterwards.

See the [73b release notes](https://github.com/haccu-ai/Desktop/releases/tag/v0.1.1.73b) for changes and known limitations.

## What changed in 72b

- Read-only threads now load in sections. Successful imports clear automatically. Startup and installation handoff have been updated.

## What changed in 71b

- Very long threads load in sections. Scroll up to see older messages. Local models can continue oversized imported chats using recent messages without rewriting the transcript.
- Thread tabs shorten as space runs out. Arrows appear only when you need to scroll. Message notes and tags are available after a response finishes.
- Local model fitting uses the current hardware inventory. Auto can be recalculated when the available hardware changes.
- Both desktop launchers show closing progress while the app shuts down.

## Help and development

- [User manual](USER-MANUAL.md): everyday controls and troubleshooting.
- [Build and release](BUILD-AND-RELEASE.md): reproducible inputs and bounded acceptance.
- [Security](SECURITY.md): responsible reporting.
- [Licence](LICENSE), [beta terms](legal/BETA-TERMS.md), and [third-party notices](legal/THIRD-PARTY-NOTICES.txt).

For source development, use Node 22.24.0 and `npm ci`. `node scripts/build-phase2.mjs` consumes the exact selected vendor artifacts and builds HACCU Desktop's small process supervisor; it is not a new llama build. While the repository and artifact releases are private, maintainers need their existing authorized artifact credential on a first cache miss. Never put that credential in source or release files. Once public, the resolver permits ordinary public GitHub retrieval. `node src/launcher.mjs --no-browser` uses the normal persistent data location unless overridden; set `MIRA_DATA_ROOT` to an empty private directory for isolated development.
