import { buildButton, buildHeading } from "./style-central.js";
import { styleActionButton } from "./control-button.js";

// Source properties view: attachments, dates, indexing and mention lookups.
export async function showProperties({settings, scroll, footer, status, session}) {
  status.textContent = "Properties";
  const properties = document.createElement("div");
  properties.className = "mira-stack mira-stack--editor mira-stack--sections";
  scroll.append(properties);
  const section = (label, values) => {
    const group = document.createElement("section");
    group.className = "mira-stack mira-stack--editor";
    properties.append(group);
    const heading = buildHeading("section");
    heading.textContent = label;
    group.append(heading);
    for (const value of values) {
      const row = document.createElement("span");
      row.textContent = value;
      group.append(row);
    }
  };
  if (settings.projects) section("Attached to", settings.projects.length ? settings.projects : ["No projects"]);
  if (settings.date) section(settings.project ? "Date added to project" : "Date added", [settings.date]);
  if (settings.indexing) section(settings.indexing.label, [settings.indexing.detail]);
  const location = styleActionButton(buildButton("Show in folder"),"text");
  location.onclick = settings.location;
  const actions = document.createElement("div");
  actions.className = "mira-stack mira-stack--flow";
  actions.append(location);
  properties.append(actions);
  const read = styleActionButton(buildButton("Read"),"text");
  read.onclick = settings.read;
  const email = styleActionButton(buildButton(settings.emailLabel),"text");
  email.onclick = settings.email;
  settings.bind?.(busy => {
    email.disabled = location.disabled = Boolean(busy);
    email.textContent = busy === "email" ? "Opening email…" : settings.emailLabel;
    email.setAttribute("aria-busy", String(busy === "email"));
  });
  footer.append(read,email);
  footer.hidden = false;
  if (settings.mentions) {
    try {
      const names = await settings.mentions();
      if (session.current()) section("Mentioned in", names.length ? names : ["No threads"]);
    } catch {
      if (session.current()) section("Mentioned in", ["Unavailable"]);
    }
  }
}
