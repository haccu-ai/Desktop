export function safeExportStem(value) {
  return String(value || "chat-export").normalize("NFKD").replace(/\p{M}+/gu, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 64) || "chat-export";
}
export function exportPreamble(title, project, exportedAt) { return { title, project: project.name, exportedAt: exportedAt.toISOString() }; }
export function markdownChatExport(metadata, messages) {
  const blocks = [`# ${metadata.title}`, `Project: ${metadata.project}  \nExported: ${metadata.exportedAt}`];
  for (const message of messages) blocks.push(`## ${message.role === "user" ? "You" : "Assistant"}\n\n${message.content}`);
  return `${blocks.join("\n\n")}\n`;
}
export function markdownMemory(metadata, messages, memoryType) {
  const label = memoryType.charAt(0).toUpperCase() + memoryType.slice(1);
  return markdownChatExport(metadata, messages).replace(`Project: ${metadata.project}  \n`, `Memory type: ${label}  \nProject: ${metadata.project}  \n`);
}
const plainChatText = (value) => String(value).replace(/\[([^\]]+)]\(([^)]+)\)/g, "$1 ($2)").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/__([^_]+)__/g, "$1").replace(/`([^`]+)`/g, "$1");
export function textChatExport(metadata, messages) {
  const blocks = [metadata.title, `Project: ${metadata.project}\nExported: ${metadata.exportedAt}`];
  for (const message of messages) blocks.push(`${message.role === "user" ? "YOU" : "ASSISTANT"}\n${plainChatText(message.content)}`);
  return `${blocks.join("\n\n")}\n`;
}
