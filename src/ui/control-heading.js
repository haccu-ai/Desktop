const headings = {
  page: "h1",
  panel: "h2",
  section: "h3",
  subsection: "h4"
};

export function buildHeading(variant, {className, id, attributes = {}} = {}) {
  if (!Object.hasOwn(headings, variant)) throw new TypeError("Unknown heading variant");
  const heading = document.createElement(headings[variant]);
  heading.className = "mira-heading mira-heading--" + variant + (className ? " " + className : "");
  if (id) heading.id = id;
  for (const [name, value] of Object.entries(attributes)) heading.setAttribute(name, value);
  return heading;
}

// Callers provide escaped UI copy or fixed application markup. Dynamic titles use textContent.
export function headingMarkup(variant, escapedContent = "", options) {
  const heading = buildHeading(variant, options);
  heading.innerHTML = escapedContent;
  return heading.outerHTML;
}

export function buildCountHeading() {
  const heading = buildHeading("subsection", {className:"mira-heading--with-meta local-ui-right-pane-subheading local-ui-settings-tool-subhead"});
  const title = document.createElement("span");
  const count = document.createElement("small");
  count.className = "mira-heading__meta";
  heading.append(title, count);
  return heading;
}

export function styleBylineName(name, displayName) {
  name.dataset.localUiSpeakerName = displayName;
}
