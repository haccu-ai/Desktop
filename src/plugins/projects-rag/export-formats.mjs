import { Lexer } from "marked";

export function safeExportStem(value) {
  return String(value || "chat-export").normalize("NFKD").replace(/\p{M}+/gu, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 64) || "chat-export";
}
export function exportPreamble(title, project, exportedAt) { return { title, project: project.name, exportedAt: exportedAt.toISOString() }; }
export function markdownChatExport(metadata, messages) {
  const blocks = [`# ${metadata.title}`, `Project: ${metadata.project}  \nExported: ${metadata.exportedAt}`];
  for (const message of messages) blocks.push(metadata.generatedReport ? message.content : `## ${message.role === "user" ? "You" : "Assistant"}\n\n${message.content}`);
  return `${blocks.join("\n\n")}\n`;
}
export function markdownMemory(metadata, messages, memoryType) {
  const label = memoryType.charAt(0).toUpperCase() + memoryType.slice(1);
  return markdownChatExport(metadata, messages).replace(`Project: ${metadata.project}  \n`, `Memory type: ${label}  \nProject: ${metadata.project}  \n`);
}
const plainChatText = (value) => String(value).replace(/\[([^\]]+)]\(([^)]+)\)/g, "$1 ($2)").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/__([^_]+)__/g, "$1").replace(/`([^`]+)`/g, "$1");
// Generated reports carry a Markdown body and a separate, literal reference list.
// Never infer report status from the text or roles of a captured conversation.
function plainInline(tokens) {
  return tokens.map(token=>{
    switch (token.type) {
      case "em": case "strong": return plainInline(token.tokens);
      case "escape": case "codespan": return token.text;
      case "link": return token.text===token.href ? token.href : plainInline(token.tokens)+" ("+token.href+")";
      default: return token.raw;
    }
  }).join("");
}
function reportParagraphs([body,references]) {
  // Use the pinned Markdown lexer, never HTML. Leave identifiers, code and
  // literal filenames alone, including bold-like underscores within words.
  const text=Lexer.lex(body.content).map(token=>{
    if (token.type==="code") return token.text+token.raw.slice(token.raw.trimEnd().length);
    return plainInline(Lexer.lexInline(token.raw));
  }).join("");
  return [text, references.content];
}
export function documentParagraphs(metadata, messages) {
  const content = metadata.generatedReport ? reportParagraphs(messages)
    : messages.flatMap(message => [message.role === "user" ? "You" : "Assistant", message.content]);
  return [`Project: ${metadata.project}`, `Exported: ${metadata.exportedAt}`, ...content];
}
export function textChatExport(metadata, messages) {
  const blocks = [metadata.title, `Project: ${metadata.project}\nExported: ${metadata.exportedAt}`];
  if (metadata.generatedReport) blocks.push(...reportParagraphs(messages));
  else for (const message of messages) blocks.push(`${message.role === "user" ? "YOU" : "ASSISTANT"}\n${plainChatText(message.content)}`);
  return `${blocks.join("\n\n")}\n`;
}
