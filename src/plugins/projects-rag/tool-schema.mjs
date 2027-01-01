const freeze = (value) => { if (value && typeof value === "object") for (const child of Object.values(value)) freeze(child); return Object.freeze(value); };

export const projectSearchToolDefinition = freeze({
  name: "search_project_sources",
  title: "Search project sources",
  description: "Search the active project's private sources plus explicitly attached shared sources and portfolio memory. Search other conversations only when the user asks you to. A request to remember something or recall this conversation is not a request to search other chats. Set scope to threads to search earlier discussions in other general chats or within the current project. For documents, returns provenance-labelled cited passages; it never searches another project's private material.",
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      threadId: { type: "string", minLength: 1, maxLength: 512, description: "For scope threads, read recent public messages in this returned thread" },
      query: { type: "string", minLength: 1, maxLength: 8000, description: "Required for documents. For threads omit to list most recent first, or supply keywords. If no keywords match, no results are returned. Omit the query only when the user asks for recent conversations." },
      scope: { type: "string", enum: ["documents", "threads"], default: "documents" },
      limit: { type: "integer", minimum: 1, maximum: 20, default: 8 },
    },
  },
});
