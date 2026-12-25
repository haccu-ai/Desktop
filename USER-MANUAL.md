# HACCU Desktop user manual

## First conversation

Open HACCU Desktop from its applications-menu entry or shortcut. Choose a configured hosted model or use the model control to select a local GGUF. The local chooser fits supported context profiles to the selected hardware; do not assume that a file's advertised maximum context fits your machine. Wait for the model to become ready. During preparation, your draft remains in the composer; send it once preparation finishes.

Type a message and use Send. Stop interrupts the current response or tool wait. You can send another message in the same chat afterward. Chats can be reopened from Recent Threads. Use the message controls to edit, regenerate, fork or export. A fork retains its history and should not retranscribe already prepared attachments.

## Finding your way around

Hover over a shortened thread tab to read its full title. When the tabs no longer fit, use the arrows at either end to scroll. Closing a tab is not deleting the conversation. Use **Home** between the navigation arrows to return to chat. Drag the sidebar divider left to collapse it to icons or right to expand it.

Click the magnifying glass to search a list by name. Inside a workspace, type a word or phrase and press Enter or click the magnifying glass again to search across its tabs. Search includes filenames and indexed document text. Press Escape in the search box to return.

An unsent draft stays with its thread while the app is running. Save important text before exiting. For a long chat, scroll up to load earlier messages. The saved transcript can be much longer than the model’s working context. When an imported conversation is too large to summarise in one local request, the model can continue from recent messages. For an older detail, ask about a distinctive name or phrase, or include the passage in your prompt.

## Connecting an OpenAI model

In **Models**, choose **ChatGPT Subscription → Connect** to authorize HACCU Desktop to use an eligible ChatGPT plan. Complete consent in your browser. If the browser cannot return to HACCU Desktop, paste the final callback URL into the waiting sign-in form.

If you connected **ChatGPT Subscription** in an earlier version, your existing connection is now called **OpenAI Codex**.

Use **OpenAI Codex** for the existing Codex browser or device-code connection. Use **OpenAI Prepaid API** for an API key. Each connection has its own model choices and sign-out action.

## Backups and imports

On Windows, use the Windows file or folder chooser. If a removable drive isn’t accessible to the Linux runtime, copy the backup to your Windows Downloads folder and choose it there.

**Windows: switching from Edge to bundled Chromium** requires a HACCU backup. Complete steps 1 and 2 in the old app **before installing the update**, even if you choose to keep existing data. The new profile does not automatically transfer your chats. After updating, follow steps 3 and 4 and check your restored chats and files before discarding the backup.

1. In **Settings → Import/export**, choose **Export**. Review the selected chats, files and settings. Save the backup somewhere private, outside the application folder.
2. Before moving computers, check that the saved file is not empty. Keep the original until you have opened the restored chats and files on the other computer.
3. To restore a HACCU backup, choose **Import → From a backup file from this app**. Review the selection before importing. Restart the app to use restored settings.
4. Reconnect providers and make local model files available on the new computer. Passwords, keys, sign-ins and downloaded models are not in the backup.

For a ChatGPT or Claude export, choose **From another app** instead. Import one service at a time. A report or a ZIP of selected documents is not a restorable HACCU backup.

## Moving projects, portfolios and shared sources

On Projects, Portfolios or Shared Sources, open **+ → Export**. Project and portfolio exports can include chats and documents. Review the ticked items before sharing. Expand projects to check their chats and sources, portfolios to check their projects, and shared libraries to check their documents. **Save** writes a HACCU Desktop backup (`.tar.gz`). Use the individual card’s **Export** action to save selected documents or transcripts.

Use **+ → Import** on the corresponding page to restore that kind of item. Importing a portfolio can include its projects. Importing a shared library does not import the projects linked to it. In Settings, **Import** offers **From a backup file from this app** and **From another app**.

For a multi-file Claude export, tick **Automatically check my Downloads folder for exported files** before opening the links, or choose the files yourself. On Mac, approve access to Downloads when prompted.

To match your chats with your projects, HACCU uses Claude in Chrome, an official browser extension from Anthropic. Sign in with your Claude account when prompted. A paid Claude plan is required.

When matching Claude chats to projects, **Show setup steps** reveals installation instructions if the extension was detected. Use **Copy**, then click the Claude toolbar icon (under Extensions if hidden) and paste the instructions into the extension panel. After choosing the project map, wait for the spinner in the drop box to clear. Review the project list before continuing.

## Personas in a chat

Open **Persona**, tick the names you want, then choose **OK**. Untick a name to remove it from the selection. Press Escape to discard your edits. Each persona’s reply has its name and a thin coloured outline. Choose its colour in the persona editor. Conference participants are asked to lead with a short summary. Select **More detail** under a summary to expand or collapse the rest of that answer. During a conference the progress indicator identifies the current speaker. Speakers can respond to one another’s public replies during the same discussion. Each persona keeps its own context for each chat.

The coloured dots in the prompt choose who speaks on your next message. A white ring means the speaker is included. Open the arrow to change the meeting roster or speaking order.

Use the actions on a speaker’s reply to copy, edit, regenerate, branch from or delete that specific reply. Regenerating asks that speaker to answer again. Branching opens a separate chat up to and including the selected reply.

When two or more speakers are selected, each message you send starts a discussion automatically. Hover over a dot to see its name. The black-and-white dot selects or clears the whole group. Ordinary single-speaker replies use the model’s normal output limits. In a discussion, each selected speaker has a default target of 1,000 visible tokens across their replies. Speakers are asked to finish their point within the remaining allowance. If a reply runs over, HACCU Desktop keeps the whole answer and gives that speaker no further turns in the round. To change an allowance for the next turn, open the persona picker, choose **Quick** (800), **Medium** (1,000) or **Detailed** (2,000) under **Response**, and click **OK**. Speakers can invite replies and come back in when they hear a new point. The discussion ends when nobody adds anything further, everyone has used their allowance, or you click **Stop**.

When you select personas in the prompt and click **OK**, HACCU Desktop warns that discussions may use more tokens. Tick **Do not show this warning again** before clicking **OK** to remember your choice on this device.

When describing a persona, project, portfolio or shared source collection, **Help me write this** offers a guided set of questions. For a portfolio or project, choose what it covers first. Answer the questions that help, then click **OK** to add your answers to the editable description. Review it and use **Save** when ready. When creating a project, portfolio or persona, drop files into **Sources** and leave ticked only the files you want to add.

On **Personas**, use **+ → Export** and select the personas to save. Persona exports are HACCU Desktop backups. Use **+ → Import** and review the selection. If a saved model is unavailable, choose **Connect** beside the affected persona. Reconnect its provider or choose another model. You can also change the model in the persona editor.

In the persona editor, leave **Select model** at its default to inherit the chat model, or choose a model under a named connection. You can mix a local model with hosted connections in one chat. Personas using local inference must share the loaded model. When you include a hosted participant, its provider receives the question and the public conversation history it needs to answer.

## Files, projects and tools

Use the attachment control for documents, pictures and audio. To dictate, click the microphone, speak, then click the square. While the spinner is running, click again to cancel transcription. The words appear in your draft. Check them before sending.

If the microphone is grey, click it to choose a speech-to-text model under **Models**. This can be a different connection from your chat model. If you choose a hosted transcriber, that provider receives the recording even when your chat model runs locally.

Ask HACCU Desktop to search earlier chats by topic or keyword. A general chat can find other unfiled threads. Inside a project, the search covers other threads linked to that project. Matching results include the thread title and a short excerpt.

Create a project, add its source files, and open a conversation in that project when you want project-scoped retrieval. A general conversation does not automatically gain access to every private project. Shared Sources must be explicitly attached. Review permission requests before authorizing tools. **Chat Only** cannot access your computer’s files. **Ask** requests permission each time the agent lists, reads or writes files. **Full Access** allows those operations wherever your user account has permission, without adding folders first. Select it only for tasks you trust. The shield is one setting for all chats, existing and new. Change it from the shield button beside the prompt or from **Settings → Security**; both control the same choice, it applies to every chat immediately (a turn already using a wider level is stopped), and it stays in place after you restart. Choosing **Full Access** asks you to confirm because it applies to all chats. After upgrading from per-chat levels or the old folder-only policy, choose your shield once; earlier per-chat choices are ignored and start at **Chat Only**.

In **Settings → Security → Protected Locations**, exclude folders from file tools. **Full Access also permits shell commands without adding folders first.** Commands can reach excluded or protected files. They run without elevation under the app’s account, using a Linux shell (WSL on Windows). Use Ask if you want file approval and no commands. Check **Settings → Tools** to disable a tool or turn off **Always allow**. Ask still requires approval even when Always allow is on. A download link is not confirmation that a file was saved to the folder you requested.

A project's description, and the instructions, decisions and assumptions you save to the project or to a portfolio or Shared Source that holds it, are shown to the model in every chat of the project. Notes and other saved sources are not shown to the model. It finds them by search.

Open **Settings → MCP Servers** to manage tool servers.

## Web search

HACCU Desktop uses its own search window on Windows, Linux and Mac. On Windows, the app and search use separate Chromium profiles inside WSL. If you used Edge for search before the update, sign in again for search if needed. It remembers your Google sign-in in its search profile and returns result titles and links to the chat.

Ordinary web searches and public page reads run without a HACCU Desktop permission prompt at any shield level. To ask first, untick **Always allow** for the relevant web tool in **Settings → Tools**. To use your Google account, choose **File → Google sign-in for search…** or use **Settings → General**. HACCU closes the window automatically after authentication has been detected and continues any waiting search. Google may still request verification.

If Google asks for verification, complete it in the browser. The answer continues in the original chat. Conference participants share the connection and matching search results for that turn. A verification opens on the page that requested it. Completing it lets that search continue.

## Model settings

In **Settings → Models**, choose a model on a connected service to use it in chat. Changing the chat model in the prompt also updates the provider’s picker.

Under **OpenAI compatible**, choose **Connect** beside **OpenRouter** or **Ollama**, or **Add new** for another server. Check the endpoint URL and supply an API key if required. Choose **Save**, select a model and context size, then choose **OK**. You can connect several endpoints at once. **Disconnect** takes only that endpoint’s models out of the chat picker. Use **Connect** to reconnect. To remove a connection and its saved key, choose **Edit…** in its model list, then **Remove**.

For local and OpenAI-compatible models, the cog opens settings for the model shown beside it. It’s brighter when settings are saved. Leave fields blank for defaults, or choose **Reset to defaults** and **Save** to clear your changes. Values apply to subsequent requests for this model on this connection. Compatible servers may ignore or reject unsupported settings. ChatGPT Subscription, OpenAI Codex, OpenAI Prepaid API and Anthropic API use provider defaults.

The reasoning menu uses the loaded model’s supported levels reported through its provider/runtime. Choices are stored for that model; a model that does not advertise compatible reasoning controls will not gain invented levels.

On **Local models**, choose **Add new → Model Library** to register a folder or **Add new → Choose File** to register a file. Neither loads the model. On Mac, HACCU keeps a private copy of the selected model files. The list updates while you view Local models when you add or remove files in your model library. Use the top picker and cog to configure a model without changing the one running. In **Selected local model**, choose a model and select **Connect**. The row changes to **Active local model** once that model has loaded. Choosing another model in this row now switches to it automatically. **Disconnect** releases the loaded model without removing it from the list. For a model with an image companion, keep them together in their own subfolder. In **Model settings**, **Context size** defaults to **Auto**, the largest size the diagnostics found viable. You can also choose an available size yourself. In a folder shared by several models, HACCU Desktop uses a uniquely matching companion rather than guessing.

Open Settings → Models → Advanced to choose the chat model or assign a model to a particular task. Auto follows the chat model when it supports the task. The picker shows which model Auto will use.

If the chat model can’t read images or transcribe speech, Auto can use a capable model already loaded on this computer. HACCU won’t switch your chat model. If a connected provider can supply a missing feature, you can choose a model or skip it. You can change your choices later in Settings → Models → Advanced.

If you change a provider’s address, HACCU asks before using it for your saved choices, unless you turned off that reminder for this connection. After an upgrade, if your earlier settings have no address to compare, **Confirm provider** asks you to check the address before continuing. Cancel leaves your choices unchanged. You can review them later in **Advanced**.

To use a different image reader, transcriber or image generator, choose it and click Connect. Disconnect returns the task to Auto. Local specialist downloads show their size before connecting. Automatic acceleration requests the compatible selected llama mechanism; its speed benefit depends on the model and task. Off disables it for that exact model. No separate draft weights or MTP support are silently enabled. Hosted acceleration remains provider-managed. Changing model or execution settings can temporarily prepare/reload the model; your message draft is retained.

Image generation is optional and requires a configured supported provider. Installing a text model does not imply image generation support. No account or paid image-generation service is required for ordinary chat.

## Closing, updating and removing

Use File → Exit, or close the managed app window, to stop HACCU Desktop and its owned model processes. When using `--no-browser`, closing an ordinary browser tab is insufficient: use File → Exit or interrupt the launcher. If the app is already running, open its shortcut to bring it forward. After **Exit**, wait for **HACCU is closing down…** to disappear before opening it again.

Package updates and repair replace program files while keeping user data. Uninstall keeps conversations, projects, preferences, the dedicated browser profile and external models. On Windows, the separately named data-removal operation is destructive and requires explicit confirmation and exact ownership verification; ordinary uninstall is not data removal.

If the remembered local address is occupied, do not terminate an unfamiliar process. Identify the conflict and preserve the existing browser profile/origin. A different origin can make browser-stored chats appear absent; do not delete the old profile to troubleshoot that situation.

## Reporting a problem

Record the HACCU Desktop version, operating system, model filename/quantization, action taken and visible error. Remove prompts, documents, credentials and personal paths before sharing logs. Check the exact beta acceptance notes before assuming that an untested platform or optional model capability is supported.

## Working in a project

Use a thread’s **… → Add to Project…** to file it in one or more projects. Inside a project, **Add** only appears when there are threads to add. To start a new thread in that project, type in its prompt box.

Click a thread row to read it alongside the project. Choose **Open** instead to continue the conversation. The reader lets you add notes and tags and tick passages for a report without editing the transcript. Click a source to read it; click again to close it. Use **… → Properties** to check linked projects, recorded thread references, date added and indexing status where available. **Show in folder** locates the file HACCU stores, not your original upload. Opening Settings collapses the reader; you can expand it again.

For several items, tick their boxes, choose an action under **Actions** and click **OK**. **Remove** detaches the item from the current list. **Delete** removes it from HACCU Desktop, including other locations. Check the affected locations before confirming. Deleting a source does not erase the original file you uploaded.

Portfolios, shared libraries and personas also have **Sources**, **Notes**, **Tags** and **Reports**. Their lists reflect the workspace you opened.

## A persona’s files and replies

Open the persona’s **Sources** to add reference material for that speaker. For example, put a budget in the finance persona’s library. That persona can search it in different projects without loading the entire file into every prompt. Other speakers cannot search that library directly, but they can see what the persona quotes in a shared conversation. A hosted model may receive retrieved passages.

The persona’s **Threads** list shows conversations it contributed to, not every conversation where it was selected. A persona backup includes its private files. Check the contents before sharing it.

## Notes and tags

Click the note or tag icon under a message. Type a note, or enter a tag and press Enter. **Existing tags** lets you find a tag you’ve already used. The cross removes a tag from that item. Click the icon again to close the editor.

In **Tags**, use **Filter by tag(s)** for saved labels or **Try new tag(s)** to search for words or phrases. Press Enter or comma to finish each term. Trying a phrase changes nothing. To keep it, tick the matches you want, choose **Apply tags…** and confirm. Use a tag’s **…** menu to rename or delete it. Include notes if you want them searched too.

## Reports and sharing

Tick a message to open Report Builder above the prompt. Tick individual prompts and replies to mix them. Tick **Prompts**, **Responses** or both. **None** clears the selection. For a whole thread, use its export action instead. Choose **Save/Share** to save or share your selection. To make a report from tag matches, tick the results in **Tags** and choose **Build report**. Open **Reports** to return to a saved report.

Choose Build report to review the selected material. You can specify the intended audience, report aim and perspectives to include. Include notes adds notes attached to selected passages. Preview lets you edit the report. Choose Save changes to keep your edits. Create report uses that version, or writes the report if you haven't previewed it, then opens Save/Share. Save draft keeps your work for later.

Check the selected evidence before generating a report. A hosted model receives the passages you select. A persona report uses that speaker’s contributions, not every reply in the thread. It prefers the persona’s available model and falls back to the chat model rather than replacing a loaded local model.

Choose **Save/Share**, pick a format, then choose **Save to disk** or **Share**. Click one app icon. If prompted, choose a recipient and press Ctrl+V to paste the file. Some apps don’t accept every file type. Nothing is sent automatically. For a thread in several projects, choose the named project that should receive a copy. Adding a copy is separate: cancelling the share does not remove a copy already saved. For a collection, **Export** starts with saving and **Share** starts with sharing. A ZIP or TAR.GZ of selected contents is not a replacement for a backup.

Choose one app at a time. Choose **Email** to open a draft with the file attached. For a paired phone on Windows, select **Choose app**, then **Phone Link** or **My Phone**. If the report window closes, reopen it to share again.

Opening an app does not mean the file was sent. Check the recipient and attachment there. If the result is uncertain, check the app before trying again. Cancelling sharing does not remove copies already saved to your project.
