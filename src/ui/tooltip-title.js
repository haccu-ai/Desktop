// Display preferences suppress browser hover help, not functional metadata
// (e.g. speaker attribution carried by the vendor Markdown link title).
export function originalTitle(element) {
  return element.title || (element.hasAttribute("title") ? element.dataset.localUiStoredTitle : "") || "";
}
