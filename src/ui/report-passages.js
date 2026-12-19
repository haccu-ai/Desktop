import {replySections} from "./reply-revisions.js";

// Only a public speaker heading that replySections accepts at its exact block start names a persona.
function speakerIds(body) {
  const sections = replySections(body);
  if (sections[0]?.start !== 0) return new Map();
  return new Map(sections.filter(s => /^[a-z0-9-]+$/.test(s.id)).map(s => [s.start,s.id]));
}

export function reportPassages(snapshot, records) {
  const passages = [];
  for (const record of records) {
    for (const message of snapshot.messagesByConversation.get(record.id) || []) {
      if (!["assistant","user"].includes(message.role) || message.extra?.some(x => x.type === "mira-discussion")) continue;
      const body = typeof message.content === "string" ? message.content :
        (Array.isArray(message.content) ? message.content : []).filter(x => x.type === "text").map(x => x.text).join("\n");
      const blocks = message.role === "assistant" ? body.split(/(?=^\*\*\[.+?\]\(#mira-persona-)/m) : [body];
      const speakers = message.role === "assistant" ? speakerIds(body) : new Map();
      let offset = 0;
      for (const [index,block] of blocks.entries()) {
        const start = offset;
        offset += block.length;
        const match = block.match(/^\*\*\[(.+?)\]\(#mira-persona-[^\n]*\)\*\*\s*/);
        let personaId = match && speakers.get(start);
        const text = block.slice(match?.[0].length || 0).trim();
        // Keep stored passage indices stable while omitting silent persona turns.
        if (message.role === "assistant" && match) {
          // The discussion prompt requests **Pass**. Unlike the chat DOM, stored text is Markdown.
          const reply = text.replace(/^(?:\*{1,3}|_{1,3})?↳ [^\n]+\n+/, "").trim();
          const emptyAnswer = globalThis.__localUiText?.model?.emptyAnswer;
          if ((emptyAnswer && reply === "_"+emptyAnswer+"_") ||
              /^_(?:This persona could not respond[.:][^\n]*|Your request could not be completed\.)_$/.test(reply)) personaId = null;
          if (/^(?:pass[.!]?|(\*{1,3}|_{1,3})pass[.!]?\1[.!]?)$/i.test(reply)) continue;
        }
        if (text) passages.push({id:JSON.stringify([record.id,message.id,index]),threadId:record.id,role:message.role,thread:record.name,number:passages.length+1,speaker:match?.[1] || (message.role === "user" ? "You" : "Assistant"),text,...(personaId ? {personaId} : {})});
      }
    }
  }
  return passages;
}
