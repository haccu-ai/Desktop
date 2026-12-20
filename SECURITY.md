# Security reporting

Do not post credentials, private chats, documents or unredacted logs in public issues. Report a vulnerability privately through GitHub's private vulnerability-reporting feature when enabled; otherwise contact the repository owner privately before sharing sensitive details.

Report the affected version, operating system, smallest safe reproduction and impact. HACCU Desktop's host permissions run under the signed-in operating-system account. Full Access permits file operations and shell commands without a folder allowlist. File exclusions are not a security boundary for shell commands. Use Ask or Chat Only to prevent command execution. Review tool permissions and excluded locations, keep important work backed up, and independently check model output.

For an ordinary defect, use the repository’s Issues page. For a suspected vulnerability, include the installer filename and SHA-256 if relevant. Never include a live callback URL, an API key, a backup archive or a browser profile. If a credential was exposed, revoke it with the provider rather than posting it as evidence.

Before installing, check the download against the release checksums. These verify file integrity, not publisher identity. See [installation instructions](README.md#choose-an-installer) and [privacy and storage](legal/PRIVACY-AND-STORAGE.md).

Release preparation includes dependency auditing, tracked-file/history secret triage, verified runtime provenance and installation/data-retention checks. This document is not a claim that a public release or an external security certification has occurred.
