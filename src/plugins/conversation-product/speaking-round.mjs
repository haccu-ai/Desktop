import { estimateTokens } from "@earendil-works/pi-coding-agent";

export function initialiseSpeakers(aggregate) {
  if (aggregate.intake.requestedMode !== "user" || aggregate.intake.body.__mira_discussion_v1 !== true) return;
  const options = aggregate.intake.body.__mira_speaker_budgets_v1 ?? {};
  if (!options || typeof options !== "object" || Array.isArray(options) ||
      Object.entries(options).some(([id,n]) => !aggregate.intake.personas.includes(id) ||
        !Number.isSafeInteger(n) || n < 1 || n > 65536)) {
    throw Object.assign(new Error("MIRA_SPEAKER_BUDGET_INVALID"),{status:400,code:"MIRA_SPEAKER_BUDGET_INVALID"});
  }
  for (const r of aggregate.records) if (r.personaId) {
    r.remaining = options[r.personaId] ?? 1000;
    r.publicReplies = new Map();
  }
  if (aggregate.records.length > 1) aggregate.discuss = {transcript:[],spoken:0};
}

export function speakerInstructions(aggregate,record) {
  if (record.remaining === undefined) return "";
  let text = "Speaking allowance for this turn: " + record.remaining + " visible tokens. This covers all your contributions to this discussion. Lead with your most important point and choose a scope you can finish within the remaining allowance. Leave room for a complete closing sentence.";
  if (aggregate.discuss) {
    text += "\nA public question alone does not give a colleague the floor. To invite a reply, write your question, then finish with exactly one private routing line. Available routing lines:";
    for (const peer of aggregate.records.filter(r => r !== record)) {
      text += "\nFor " + JSON.stringify(peer.persona.title) + ":\n[[invite:" + peer.personaId + "]]";
    }
    text += "\nA mention or agreement needs no routing line. When you have nothing substantive to add, write Pass alone.";
  }
  return text;
}

const count = text => text ? estimateTokens({role:"user",content:text,timestamp:0}) : 0;
export function publicSpeech(aggregate,record,id,content) {
  if (!record.publicReplies) return content;
  const marker = aggregate.discuss && content.match(/(?:^|\n)\s*`{0,3}\s*\[\[invite:([\w-]+)\]\]\s*`{0,3}\s*$/iu);
  const publicPart = marker ? content.slice(0,marker.index).trimEnd() : content;
  // A model can echo formatting instructions. Never show a routing token or
  // infer an invitation from one embedded in quoted text or a list of choices.
  const original = aggregate.discuss ? publicPart.split("\n").filter(line => {
    return !(line.includes("routingLine") && /\[\[invite:/i.test(line));
  }).join("\n").replace(/\[\[invite:[^\]\n]*\]\]/gi,"").trimEnd() : publicPart;
  const visible = marker && !original ? "Pass" : original;
  record.remaining = Math.max(0,record.remaining-count(visible));
  record.publicReplies.set(id,visible);
  if (visible && aggregate.discuss) {
    aggregate.discuss.transcript.push({record,id,text:visible});
    record.invitation = null;
    if (marker && visible===original && visible.trim().toLowerCase()!=="pass") record.invitation = marker[1];
  }
  return visible;
}

export function* speakingOrder(aggregate) {
  if (!aggregate.discuss) { yield* aggregate.records; return; }
  const waiting = [...aggregate.records];
  const heard = new Map();
  const points = new Set();
  let revision = 0;
  let immediate;
  while (true) {
    const speaker = immediate ?? waiting.shift() ?? [...heard.keys()].find(record =>
      record.outcome === "success" && record.remaining > 0 && heard.get(record) < revision);
    if (!speaker) return;
    immediate = null;
    const later = waiting.indexOf(speaker);
    if (later >= 0) waiting.splice(later,1);
    if (speaker.pendingEntryId && (!speaker.remaining || speaker.outcome !== "success")) continue;
    const answering = Boolean(speaker.invitedBy);
    const before = aggregate.discuss.transcript.length;
    yield speaker;
    const contributions = aggregate.discuss.transcript.slice(before);
    let added = false;
    for (const {text} of contributions) {
      const point = text.trim().replace(/\s+/g," ").toLowerCase();
      if (!point || /^\**pass[.!]?\**$/.test(point) || points.has(point)) continue;
      points.add(point);
      added = true;
    }
    if (added) revision++;
    // Keep the least recently heard speakers at the front of the open floor.
    heard.delete(speaker);
    heard.set(speaker,revision);
    const recipient = aggregate.records.find(r => speaker.invitation && r.personaId === speaker.invitation.toLowerCase());
    speaker.invitation = null; speaker.invitedBy = null;
    if (!added || speaker.outcome !== "success" || !recipient || recipient === speaker || !recipient.remaining ||
       (recipient.pendingEntryId && recipient.outcome !== "success")) continue;
    recipient.invitedBy = speaker.persona.title;
    if (answering && waiting.length) {
      if (!waiting.includes(recipient)) waiting.push(recipient);
    } else immediate = recipient;
  }
}
