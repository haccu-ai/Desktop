# Privacy and browser storage

HACCU Desktop binds its web interface to the loopback address. Local model execution and project indexing run on this computer. A selected hosted model instead sends its admitted request to that provider. HACCU Desktop does not set HTTP cookies and contains no HACCU Desktop telemetry or advertising tracker.

The stock browser interface uses localStorage and IndexedDB on HACCU Desktop's loopback origin. They retain browser interface settings and chat presentation in the selected browser profile. Pi stores canonical conversation sessions in application data; project sources, generated artifacts, permissions, model selections, provider configuration and runtime records also have their declared local application-data locations. Clearing browser site data is not the same as deleting canonical Pi sessions or project files. A different loopback origin or browser profile can have a different browser history view; HACCU Desktop does not scrape other profiles to repair that difference.

Content sent to a selected hosted conversation provider can include the prompt, admitted conversation history, relevant project/source excerpts, images supported by that provider and tool results. Optional context compaction or memory preparation uses the governed provider path and can also send admitted context. A local embedding model does not make a later hosted conversation request local. Hosted image generation sends its prompt and supported inputs to the selected image provider. Provider credentials are handled through Pi's authentication facilities; choosing a provider is not permission to publish its credentials to tools or browser history.

Other user-requested actions can contact third parties:

- model download contacts the pinned model host, normally Hugging Face;
- Web MCP search and page retrieval contact the search service and selected public websites;
- external MCP services contact their configured operators;
- opened links and approved host commands can contact their destinations;
- desktop mail handoff transfers the selected generated attachment to the user's mail application.

Web-search queries run through a HACCU Desktop-managed local Chromium/Edge profile and are sent to Google when you approve and use Web search. Google controls its consent, cookies and human-verification checks. This search profile is separate from your ordinary browser profile; signing into Google there is optional. If Google requires consent or human verification, HACCU Desktop shows a centred dialog; Verify with Google opens that search in the managed profile only on your explicit action. Once its result page is ready, HACCU Desktop captures it for the pending agent turn and closes the verification window automatically. The browser retains its own cookies/history; temporary rendered-result files are removed after use. Normal update/repair/uninstall preserves this owned profile, and explicit owned-data removal includes it. No search-provider API key or developer account is bundled.

Those parties apply their own privacy terms and may receive the computer's public IP address, request metadata and the content sent through the selected action. Host access and tool approval govern what the action may obtain; they do not turn a remote destination into a local service. Image understanding or transcription performed by the configured local specialist remains local, while its resulting text can become part of a later request to a selected hosted conversation provider.

Application shutdown does not erase persisted work. The distribution contract keeps package-owned files separate from user data and requires update, repair and ordinary uninstall to preserve declared user work and external model files. Owned-data erasure is a separate explicit operation, with its own scope and confirmation; source-app use does not imply that an installed erasure tool is present. Separately selected document or model directories remain outside package removal. Back up wanted work before clearing browser or application data.

If a future release adds analytics, telemetry, remote tracking or non-essential browser storage, this notice and the consent mechanism must be reassessed before release.

This open-source beta candidate has no commercial publisher, telemetry service or dedicated privacy contact. Use the project's GitHub support and private security-reporting channels after publication. Publisher and contact details must be added if the product is later offered commercially.
