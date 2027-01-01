# HACCU Desktop

HACCU brings AI conversations, reference material and software development into a single desktop application. Its most distinctive feature is the **roundtable**: you can give several AI participants different responsibilities, evidence and models, then have them question one another’s conclusions in the same conversation.

HACCU Desktop is available for Windows, Linux and Apple Silicon Macs. Its official GitHub repository is [haccu-ai/Desktop](https://github.com/haccu-ai/Desktop).

**[Download the latest published installers and checksums](https://github.com/haccu-ai/Desktop/releases/latest)**

[Install](#choose-an-installer) · [Organising work](#how-haccu-organises-work) · [Personas](#personas-defining-a-professional-remit) · [Roundtable](#the-roundtable-testing-a-decision) · [CodeSeam](#codeseam-conversations-tied-to-source-files) · [Reports and privacy](#evidence-reports-and-operating-limits) · [Version pins](#pinned-dependencies) · [User manual](USER-MANUAL.md)

## What is HACCU Desktop?

Use a model running on your computer, connect to an online AI provider, or combine both in the same conversation. HACCU keeps the brief, supporting material and discussion together as you change models.

### Personal and professional use

Ask a one-off question or return to a conversation without creating a project.

**Planning a house extension.** Keep the plans and quotes from two builders in one project. Ask, “What does the cheaper quote leave out? Which costs do I need to clarify?”

**Managing a garden over time.** Keep a garden diary with one thread per bed. Next spring, ask, “What thrived in the dry border two summers running? What’s worth planting again?”

**At work.** Consider a supplier who promises to migrate a system over a weekend. Ask two AI personas at a roundtable to assess the plan. A delivery manager might judge the timetable feasible. An operations lead might accept the timetable but reject the proposed rollback procedure. In HACCU you can put that objection back to the delivery manager, change one assumption and ask which part of the recommendation still stands. The exchange remains available alongside the documents behind it.

### Take a conversation from one model to another

Import your existing conversations from a ChatGPT or Claude export through **Settings → Import/export → Import → From another app**. Sign in to your subscription under **Settings → Models**, open an imported thread and pick up where you left off. HACCU also supports imports from AnythingLLM and Open WebUI.

The conversation stays with you. You can outline a proposal in ChatGPT, continue the same thread with a different model through another subscription, then ask a local model to critique the revised draft. You can change who does the work without rebuilding the brief.

### Make a subscription go further

With **Local Model Assistance**, a frontier model can direct the work and make the final judgement while a model on your computer handles routine analysis. For example, the local model can extract deadlines and exceptions from authorised project sources. The frontier model can then assess the commercial risk from those findings rather than processing every passage itself.

That division of labour can substantially reduce the number of tokens the frontier model processes, making your subscription allowance last longer. It also leaves more of the frontier model’s working context available for your decisions, constraints and reasoning. A long thread can go further before older exchanges need to be condensed. The benefit depends on how much work can be delegated and how much checking the results require.

### What can I do with it?

| Work | What you can do |
| --- | --- |
| Procurement | Compare tenders against a common brief. Keep commercial qualifications separate from the technical assessment. |
| Research | Trace a disputed claim to a passage, annotate the exchange and assemble the relevant passages into a briefing. |
| Development | Work on source files, test a change and commission a separate review of the proposed fix. |

## How HACCU organises work

There are two parallel structures. In general work, a **portfolio** groups **projects**, and a project brings together **threads** and their supporting material. In CodeSeam, a **workspace** groups related **tasks**, and a task groups **seams**. The levels correspond, but they serve different purposes.

| Scope | General work | CodeSeam |
| --- | --- | --- |
| Area of work | Portfolio — a set of related projects, such as the engagements for one client. | Workspace — a set of related tasks linked to a source folder, such as a local copy of a GitHub repository. |
| Objective | Project — a brief, conversations and evidence for a defined outcome, such as a supplier assessment. | Task — a development objective, such as replacing the portal’s authentication mechanism. |
| Conversation | Thread — a continuing exchange with the model or selected personas. | Seam — a coding conversation in which an agent can work on the actual files, subject to permission. |

### Filing and context are different

A thread can stand alone or belong to several projects. A seam can exist without a task. There is no minimum number of conversations: a project with one thread is useful if the brief or evidence matters. A portfolio groups projects rather than individual threads.

**What carries forward.** A project’s description and its saved instructions, decisions and assumptions accompany conversations in that project. Relevant standing guidance from the portfolio or an attached shared collection can also apply. Put a binding constraint here rather than leaving it buried in an earlier answer.

**What is looked up.** Sources are the reference material: specifications, minutes, estimates and other documents. HACCU searches indexed material and notes for relevant passages. It does not insert the entire collection or every previous conversation into each request. Link **Shared Sources** explicitly to reuse a reference collection across projects.

### Working with an existing thread

Use **… → Add to Project…** to file a thread. In the project, click its row for a read-only preview or **Open** to continue it. Use the project’s prompt to start a separate line of enquiry under the same brief. **Remove** detaches an item from that list; **Delete** can affect every place it appears.

## Personas: defining a professional remit

A **persona** is a reusable set of instructions for an AI participant. It can have its own reference library and model. A project defines the matter under consideration; a persona defines the responsibilities and evidence a particular participant brings to it. The same commercial reviewer can work across several projects without your having to restate the review method each time.

### Specify the judgement you want

> “Act as an experienced consultant” says little about what the participant should examine. A more useful remit states what the reviewer must establish, which evidence counts and what to do if it is absent. For a commercial reviewer, for example:

> “Compare each commitment with the signed schedule. Distinguish contractual obligations from estimates. Cite the relevant clause and identify who bears the cost if the assumption proves false. Where the schedule is silent, leave the issue open.”

In **Personas**, create or edit the role, enter its instructions and add reference files under **Sources**. Leave **Select model** at its default to use the chat model, or select a model from a named connection. The role is reusable; each chat has its own conversational context.

### Decide who should have which evidence

**Common evidence** belongs with the project. If everyone must use the same cutover schedule, put it there. **Specialist evidence** can travel with the persona. A service manager might draw on an internal recovery standard across several assignments.

Other participants cannot search that persona’s library directly. They can, however, read what the persona quotes in the discussion. If a hosted participant joins, relevant public contributions may go to its provider. A private library is therefore not a guarantee that its contents will remain local.

### Choose whether to vary the role or the model

Using the same model for two roles helps expose differences in priorities. Using different models can also expose differences in interpretation. Neither arrangement guarantees independent judgement. Local participants share the currently loaded local model; you can combine them with hosted participants.

A persona’s **Threads** list records conversations it contributed to. That gives you a way to revisit a specialist’s advice across assignments without treating the persona as a repository of everything previously discussed.

### Participant or assistant?

Invite a local persona to the roundtable when you want a named opinion you can question directly. Enable **Local Model Assistance** when you want the lead model to delegate work behind the scenes and give you one answer. In **Settings → Models → Advanced**, turn assistance on separately for **Chats** and **CodeSeam**. A local participant alone does not reduce the lead model’s workload.

## The roundtable: testing a decision

In a roundtable the participants can respond to one another. You can direct a follow-up to a particular speaker, bring the group back in, or ask one person to reconcile two positions. This makes it possible to find out **why** recommendations differ and what evidence would change them.

### How a discussion can change the question

Suppose the client requires service by 06:00. The supplier expects migration to finish at 04:00. A delivery persona sees two hours of contingency. An operations persona points out that validation takes an hour and restoring the old system takes two. A commercial persona asks whether “service restored” means a running server or a service the client has accepted.

If validation finishes at 05:00 and fails, rollback finishes at 07:00. To guarantee restoration by 06:00 on those figures, the rollback decision must be taken by 04:00. If the full validation must precede that decision, migration must finish by 03:00. The original plan is an hour short.

The useful outcome is a precise question for the supplier: can validation start earlier, can rollback be shortened, or will the client accept a different service window? The figures are illustrative. The point is that no participant needed to dispute the migration estimate to undermine the plan.

### How to chair the exchange

**Convene.** Open **Persona** beside the prompt, select the participants and choose **OK**. With two or more selected, sending a message starts the discussion. The arrow lets you change the roster and speaking order. Put the proposal first if you want the others to challenge it.

**Direct.** Each coloured dot represents a speaker. A white ring marks those included in the next exchange. Select just operations to establish the latest rollback time, then invite delivery back to revise the schedule. Use **More detail** to examine the basis for a summary.

**Conclude.** Speakers can respond to one another more than once. The Quick, Medium and Detailed settings limit how much each can contribute to the round. Use **Stop** to end the round yourself. Ask for the agreed facts, remaining objections and the evidence needed to resolve each one. Retain the dissenting replies alongside any final recommendation.

An open discussion can influence later speakers. For separate assessments of the same technical evidence, use **Independent review** in CodeSeam instead.

## CodeSeam: conversations tied to source files

A seam records a development conversation. The files are the work product. This distinction matters when you reopen a seam, move it to another computer or want to undo a change. An answer describing a patch, a saved edit and a passing test are three different results.

### Establish the working area

A workspace groups related tasks around a common set of files. Choose **New workspace** and link the local copy of a GitHub repository or an ordinary folder. Linking a folder does not grant unrestricted access. Use **New task** to group related seams around an outcome. A defect investigation and its implementation can be separate seams under the same task.

Use **View code** to open the code pane. The file browser lets you navigate the source and jump to a definition. **Save changes** writes your edits. **Revert changes** discards unsaved edits but leaves the pane open. **Cancel** discards them and closes it. For recorded changes already made, inspect **Workspace history** before using **Undo selected**. This history does not replace version control.

### Check a change from two directions

**Execution.** Use **Run tests** to check the behaviour. Inspect the command, its output and what it actually exercised. A successful run tells you only about the cases covered. A claim in the conversation that a fix should work is not a test result.

**Independent assessment.** Open **Independent review**, choose **Plan**, **Changes** or **Diagnosis**, check the evidence and select up to three models. Each receives the same material without the other reviewers’ answers. Include the requirement as well as the proposed solution: a reviewer cannot assess a constraint you have omitted. A hosted reviewer receives that evidence.

### Continuing work from another tool

Use **Import coding threads** in a task to select conversations from Codex or Claude Code. A transcript can explain a design decision, but it does not recreate the original source tree, run the old commands or transfer permissions. Even if a HACCU backup restores workspace and task names, you may need to associate the local folder again.

Before asking the agent to continue, compare the present files with the state described in the seam. Another developer may have changed them since the last recorded exchange.

## Evidence, reports and operating limits

### Turn an exchange into a defensible record

**Check the evidence.** Use the attachment control for a document relevant to one question. For material you expect to consult repeatedly, add it to the project’s **Sources**. Ask for the passage supporting a claim. Open the source to check its context; **… → Properties** shows indexing status where available.

**Mark the record.** The note icon under a message lets you add your own interpretation. Use the tag icon to label related material, such as “acceptance criteria” or “unresolved”. In **Tags**, filter by a saved label to bring relevant contributions together across conversations.

**Produce a report.** Tick the relevant prompts and replies to open **Report Builder**. Choose **Build report**, specify the audience and purpose, and select **Include notes** if your annotations matter. Use **Preview** to check the draft, then **Save changes → Create report → Save/Share**. A persona report draws on that speaker’s contributions. For a disputed decision, select the opposing replies as well as the conclusion in a combined report.

### Decide what may leave the machine

**Model choice.** Local inference uses your hardware. Hosted services receive the material needed for their part of the work. Even with local chat, a hosted transcriber can receive a recording or a hosted reviewer can receive a code extract. Several speakers and follow-up rounds can consume more of a subscription allowance than a single reply.

**File access.** The shield setting applies across chats and survives a restart. **Chat Only** prevents direct access to computer files. **Ask** requires approval for file operations and does not permit shell commands. **Full Access** permits commands under your account. File exclusions alone cannot contain a command. Select access for the work you are authorising.

**Continuity.** The saved transcript can exceed what a model can consider in one request. Preserve decisions in the project brief and verify older details against the original. A generated report is a selection, not a backup. Use **Settings → Import/export → Export** for a backup. Sign-ins, keys and local models must be provided separately.

HACCU Desktop first-party code is licensed under Apache 2.0; third-party components retain their own licences.

[First conversation](USER-MANUAL.md#first-conversation) · [Models](USER-MANUAL.md#model-settings) · [Backups and imports](USER-MANUAL.md#backups-and-imports) · [Privacy and storage](legal/PRIVACY-AND-STORAGE.md)

## Choose an installer

For published builds, use the **Releases** section of the HACCU Desktop GitHub repository. Choose the installer for your system from the same release as its `SHA256SUMS`. The Windows and Linux installers are unsigned. The Mac app is ad-hoc signed, not signed with an Apple Developer ID or notarised. Compare the entire hash with the entry for your filename. If it differs, stop. Do not disable system protection to install the app.

| System | 93b installer | Check from the download folder |
| --- | --- | --- |
| Windows 11 x64 | `HACCUDesktop_0.1.2.93b_amd64.msi` | PowerShell: `Get-FileHash .\HACCUDesktop_0.1.2.93b_amd64.msi` |
| Ubuntu 24.04 or Linux Mint 22 x86-64 | `HACCUDesktop_0.1.2.93b_amd64.deb` | Terminal: `sha256sum HACCUDesktop_0.1.2.93b_amd64.deb` |
| macOS 14 or later, Apple Silicon | `HACCUDesktop_0.1.2.93b_arm64.dmg` | Terminal: `shasum -a 256 HACCUDesktop_0.1.2.93b_arm64.dmg` |

No model is bundled. You can use an existing GGUF file or connect a provider. Before updating, [back up your work](USER-MANUAL.md#backups-and-imports).

**Corresponding source:** You do not need source archives to install HACCU. For Windows and Linux, use `HACCU-Sources`. For Mac, use `HACCU-Apple-Sources`. Download every part of the relevant set from the same release, verify the hashes and open its `.7z.001` file with 7-Zip alongside the other parts. See the [source guide](legal/SOURCE-GUIDE.md). GitHub’s automatic source archive alone is not the full companion.

## Pinned dependencies

**Development source:** Pi **1.11.0** and llama.cpp **v1.2.0-dev** (b13583, [commit `3432cc9a`](https://github.com/ggml-org/llama.cpp/commit/3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41)).

**Pinned in 93b:** Pi **1.11.0** (agent and provider SDK) and llama.cpp **v1.2.0-dev** (inference engine, [commit `3432cc9a`](https://github.com/ggml-org/llama.cpp/commit/3432cc9afa7624e8ce6bf6d6da65f7cf05a40f41)). See the [dependency and vendor register](DEPENDENCIES.md) for other versions, lockfiles and platform inputs.

## Linux

Target: x86-64 Ubuntu 24.04 or Linux Mint 22. The package carries Node and the verified Pi/llama/document runtimes. It does not require a CUDA toolkit or a GitHub token. Models are not bundled.

Open the DEB in your package manager, or run this command from the download folder:

```sh
sudo apt install ./HACCUDesktop_0.1.2.93b_amd64.deb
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

## What changed in 93b

- Continue long imported conversations with more of their saved context, including summaries from Codex and Claude Code when available.
- Find local models in nested folders and keep the model you just added selected.
- Get a more compact Local Model Assistance dialog when a subscription and a local model are connected.
- See when HACCU is compacting a long conversation. The search tool now tells the model to search other chats only when you ask.

## What changed in 92b

- Rename a thread using spaces without closing the editor.
- Delete a workspace or task from its sidebar menu. Hover over navigation groups and model selectors for more guidance.
- Built-in Browser Tools now work without repeated permission prompts by default. This does not grant access to third-party tools.
- Avoid a graphics worker involved in scrolling freezes on two Linux NVIDIA driver versions, while retaining GPU acceleration.
- Tighten checks on search preferences, browser requests, desktop share targets and helper commands.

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
