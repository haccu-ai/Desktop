# Third-party licences and notices

HACCU Desktop uses third-party components under their own licences. HACCU Desktop's first-party Apache 2.0 licence does not replace those component terms.

The complete generated notice bundle is `legal/THIRD-PARTY-NOTICES.txt`; its matching machine-readable record is `legal/third-party-inventory.json`. The record identifies the actual selected components, versions, source identities and included notice evidence. It distinguishes packaged software from external model dependencies. It must not be replaced by the inventory of an older HACCU Desktop build. Where the selected source provides only a licence declaration and no bound standalone notice, the record says so explicitly. Such a source report is not release or redistribution approval.

Two bundled packages are attributed using their published package metadata:

- **proxy-agent-negotiate 1.1.0**. The package names Nathan Rajlich as author and declares MIT. The selected release provides no standalone notice for this package. <https://raw.githubusercontent.com/TooTallNate/proxy-agents/b7e5f7ccce1a3ac5b339cc4c587974e8989cbc16/packages/negotiate/package.json>
- **@tesseract.js-data/eng 1.0.0**. The npm wrapper names Balearica as author, lists Balearica and jeromewu as contributors, and declares MIT. The npm archive provides no standalone notice. An Apache-2.0 [repository licence](https://github.com/naptha/tessdata/blob/806cd9adc8c6e8abc11c782db1818c990576bebc/LICENSE) accompanies the [generator source](https://github.com/naptha/tessdata/blob/806cd9adc8c6e8abc11c782db1818c990576bebc/scripts/gen-index.js) whose English output matches the shipped index.js byte for byte. This is separate evidence, not an MIT notice or a change to the npm declaration. The two bundled English trained-data files have separate, verified Apache 2.0 notice entries in the generated bundle. <https://www.npmjs.com/package/@tesseract.js-data/eng/v/1.0.0>

These are package attributions. The inventory records the exact evidence available for each component.

Local Pi and llama.cpp execution, the Documents dependency payload, platform tools and selected native libraries are recorded from their exact distribution inputs. Model provenance is listed separately above. A hosted model or external MCP service is a service selection, not a model-weight component silently bundled in HACCU Desktop.

The initial Windows distribution uses the verified Linux application inside an owned WSL2 environment, with a thin Windows shell; it does not introduce a separate native Windows inference runtime. Distribution qualification and public release are separate from this source application's About page.

Download the complete bundled notices: </_runtime/legal/third-party-notices>

The Windows wrapper also carries HACCU Desktop’s small existing native Job supervisor for legacy Windows browser support. Its GCC runtime notice and Runtime Library Exception are included in the generated notice bundle and the wrapper’s MinGW-runtime-copyright file. This is browser process control; inference remains in the Linux/WSL runtime.
