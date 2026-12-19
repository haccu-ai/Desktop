// Match the public speaker headings emitted by the conference stream. An
// occurrence, rather than just a speaker ID, identifies a returning speaker.
export function replySections(content) {
  const sections = [];
  let fence, offset = 0;
  for (const line of content.match(/[^\n]*\n|[^\n]+$/g) || []) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && !line.trim().slice(marker.length)) fence = null;
    } else if (!fence) {
      const match = /^\*\*\[([^\n]*)\]\(#mira-persona-([\w-]+)(?: "[^\n]*")?\)\*\*\s*$/.exec(line);
      if (match) {
        if (sections.length) sections.at(-1).end = offset;
        sections.push({name:match[1],id:match[2],start:offset,body:offset+line.length,end:content.length});
      }
    }
    offset += line.length;
  }
  return sections;
}

export async function readReply(db,messageId,personaId,occurrence) {
  const chat = db.active();
  if (!chat || db.busy(chat.id)) throw Error("Wait for the current reply to finish.");
  const rows = new Map((await db.rows(chat.id)).map(row => [row.id,row]));
  const path = [];
  for (let row = rows.get(chat.currNode); row; row = rows.get(row.parent)) {
    path.unshift(row);
    if (path.length > rows.size) throw Error("This conversation has an invalid message path.");
  }
  const index = path.findIndex(row => row.id === messageId && row.role === "assistant");
  const row = path[index];
  const section = row && replySections(row.content).filter(s => s.id === personaId)[occurrence];
  if (!section) throw Error("This reply has changed. Reopen it and try again.");
  return {chat:{...chat},path,index,row,section};
}

export function replaceBody({row,section},text) {
  const tail = row.content.slice(section.end);
  if (text === null) return row.content.slice(0,section.start) + tail;
  return row.content.slice(0,section.body) + "\n" + text.trim() + (tail ? "\n\n" : "") + tail;
}

export async function revise(db,source,content,expected = source.chat.currNode) {
  const {chat,row,path,index} = source;
  await db.transaction(async () => {
    if ((await db.chat(chat.id))?.currNode !== expected || db.busy(chat.id)) throw Error("The conversation changed. Please try again.");
    // Pi imports conference history in complete public rounds. Restamp the
    // triggering prompt as well so its earlier semantic reply stays on its branch.
    const first = path.slice(0,index).findLastIndex(m => m.role === "user");
    if (first < 0) throw Error("The original prompt is unavailable.");
    let parent = path[first].parent;
    for (const message of path.slice(first)) {
      const next = await db.append(message.id === row.id ? {...message,content:content.trim() ? content : "[Reply removed]"} : message,parent);
      parent = next.id;
    }
    await db.select(chat.id,parent);
  });
  if (db.active()?.id === chat.id) await db.reload(chat.id);
}
