import { headingMarkup } from "./control-heading.js";

// Destination brand paths from Simple Icons 14.15.0 (CC0).
const shapes = Object.freeze({
  projectFiles: '<path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  viewCode: '<path d="m7 7-5 5 5 5M17 7l5 5-5 5M14 4l-4 16"/>',
  codeOutline: '<path d="M8 4H4v4h4zM6 8v10h7M6 12h7M14 10h6v4h-6zM14 16h6v4h-6z"/>',
  codeDependencies: '<path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5"/>',
  codeChanges: '<path d="M7 3v11m10-4v4a5 5 0 0 1-5 5h-2M14 6l3-3 3 3M17 3v8"/><circle cx="7" cy="18" r="3"/>',
  firstMatch: '<path d="M6 5v14 M17 6l-6 6 6 6"/>',
  previousMatch: '<path d="M15 6l-6 6 6 6"/>',
  nextMatch: '<path d="M9 6l6 6-6 6"/>',
  lastMatch: '<path d="M18 5v14 M7 6l6 6-6 6"/>',
  light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  dark: '<path d="M21 13a9 9 0 1 1-10-10 8 8 0 0 0 10 10Z"/>',
  tags: '<path d="M3 3h8l10 10-8 8L3 11z"/><circle cx="7.4" cy="7.4" r="1.1"/>',
  note: '<path d="M5 3h14a1 1 0 0 1 1 1v10l-7 7H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z"/><path d="M13 21v-7h7M8 8h8M8 11h4"/>',
  "destination-reddit": '<path d="M3 4h18v13H9l-6 4zM7 9h10M7 13h6"/>',
  "microphone": '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3"/>',
  "home": '<path d="M3 10.5 12 3l9 7.5M5 9v12h5v-7h4v7h5V9"/>',
  "priority": '<path d="M6 4v15m-4-4 4 4 4-4M13 6h8m-8 6h8m-8 6h8"/>',
  "add": '<path d="M12 5v14M5 12h14"/>',
  accessWarning: '<path d="M12 2 23 21H1Z"/><path d="M12 9.4v3" stroke-width="3.2"/><circle cx="12" cy="17.1" r="1.35" fill="currentColor" stroke="none"/>',
  "shield": '<path class="mira-icon__shield-body" d="M12 3 20 6v5c0 5-3.4 8.5-8 10-4.6-1.5-8-5-8-10V6z"/><path class="mira-icon__shield-alert" d="M12 8v5"/><circle class="mira-icon__shield-alert" cx="12" cy="16" r=".8"/>',
  "models": '<path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"/><path d="M20 2v4"/><path d="M22 4h-4"/><circle cx="4" cy="20" r="2"/>',
  "portfolios": '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18"/>',
  "projects": '<path d="M3 6.5h7l2 2h9v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 6.5v-1a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v1"/>',
  "personas": '<circle cx="9" cy="8" r="3"/><path d="M3.5 20v-1.5A5.5 5.5 0 0 1 9 13h0a5.5 5.5 0 0 1 5.5 5.5V20"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14.2a5 5 0 0 1 4.5 4.8v1"/>',
  "sources": '<path d="M2.5 4.5A2.5 2.5 0 0 1 5 2h4.5A2.5 2.5 0 0 1 12 4.5V21a3 3 0 0 0-3-3H2.5z"/><path d="M21.5 4.5A2.5 2.5 0 0 0 19 2h-4.5A2.5 2.5 0 0 0 12 4.5V21a3 3 0 0 1 3-3h6.5z"/>',
  "threads": '<path d="M5 5h14M5 12h14M5 19h14"/><circle cx="2.5" cy="5" r=".5"/><circle cx="2.5" cy="12" r=".5"/><circle cx="2.5" cy="19" r=".5"/>',
  "mcpServer": '<path d="m12 15 3.5-3.5a3 3 0 1 0-4.25-4.25L6 12.5a4.5 4.5 0 1 0 6.36 6.36L18 13.22"/><path d="m8.5 15.5 5-5"/>',
  "newThread": '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="m16 3 5 5-9 9-5 1 1-5z"/>',
  "expandSidebar": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M13 9l3 3-3 3"/>',
  "collapseSidebar": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M16 9l-3 3 3 3"/>',
  "search": '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  "gear": '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21h-4v-.1A1.7 1.7 0 0 0 8.6 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3v-4h.1A1.7 1.7 0 0 0 4.6 8.6a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3h4v.1A1.7 1.7 0 0 0 15.4 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9c.14.37.35.7.6 1 .3.3.7.45 1.1.4h.1v4h-.1a1.7 1.7 0 0 0-1.7.6Z"/>',
  "expand": '<path d="m6 9 6 6 6-6"/>',
  "showSecret": '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.5"/>',
  "hideSecret": '<path d="m3 3 18 18M10.6 6.2A10.7 10.7 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-2.3 3M6.5 7.4C3.9 9.2 2.5 12 2.5 12s3.5 6 9.5 6a9.8 9.8 0 0 0 3.3-.6"/>',
  "copy": '<rect x="8" y="8" width="11" height="11" rx="1"/><path d="M16 8V6a1 1 0 0 0-1-1H6a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h2"/>',
  "copied": '<path d="m5 12 4 4L19 6"/>',
  "recent": '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
  "remove": '<path d="M5 12h14"/>',
  "save": '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  "share": '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m9 10 6-4M9 14l6 4"/>',
  "destination-save": '<path d="M4 3h13l4 4v14H3V3zm3 1v6h10V4M7 20v-7h10v7"/>',
  "destination-email": '<path d="M2 5h20v14H2zM3 6l9 7 9-7"/>',
  "destination-whatsapp": '<path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/>',
  "destination-x": '<path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"/>',
  "destination-telegram": '<path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/>',
  "destination-discord": '<path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z"/>',
  "destination-phone": '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
  "destination-system": '<path d="M12 15V3m-4 4 4-4 4 4M4 12v8h16v-8"/>',
  "report": '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
});

export function iconMarkup(name, {size, bold = false, className = ""} = {}) {
  if (!Object.hasOwn(shapes,name)) throw new TypeError("Unknown icon: " + name);
  const classes = ["mira-icon", size && "mira-icon--" + size, bold && "mira-icon--bold", className].filter(Boolean);
  return `<svg class="${classes.join(" ")}" viewBox="0 0 24 24" aria-hidden="true">${shapes[name]}</svg>`;
}

export const prioritySvg = options => iconMarkup("priority", options);
export const addSvg = options => iconMarkup("add", {bold:true, ...options});
export const mcpServerSvg = options => iconMarkup("mcpServer", {size:"md", bold:true, ...options});
export const modelsSvg = (className = "") => iconMarkup("models", {size:"md", bold:true, className:"lucide lucide-sparkles-icon lucide-sparkles " + className});
export const shieldSvg = (className = "", size = "toolbar") => iconMarkup("shield", {size, className});

export function rightPaneTitle(name, title) {
  const icon = iconMarkup(name, {size:"title", className:"mira-icon--heading"});
  return `<div class="local-ui-right-pane-title">${icon}${headingMarkup("panel", title)}</div>`;
}

export const accessRoundelSvg = () => shieldSvg("mira-icon--access-shield") +
  iconMarkup("accessWarning", {size:"toolbar", className:"mira-icon--access-warning"});

export function styleAccessIcon(host, mode) {
  host.dataset.localUiAccessMode = mode;
}
