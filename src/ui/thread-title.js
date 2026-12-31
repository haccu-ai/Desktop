// Keep the stored conversation and prompt untouched. Only the display title
// of an automatically named thread is abbreviated.
const graphemes = new Intl.Segmenter(undefined, {granularity:"grapheme"});
const sentences = new Intl.Segmenter(undefined, {granularity:"sentence"});
// Same shape the vendor strips before it names a thread, so stored names compare equal.
export const mentionLink = /\[([^\]\n]+?)\]\(file:\/\/(?:[^)\n]|\)(?![\s[]))+\)/g;
const negation = /(?<![\p{L}\p{N}])(?:not|no|never|none|nor|neither|nothing|nobody|nowhere|cannot|without|\p{L}+n['’]t)(?![\p{L}\p{N}])/iu;
const requestFrames = [
  /^(?:give|tell|show|send|get) me (?!about\b)/i,
  /^(?:discuss|explain|describe|explore|examine|consider|summari[sz]e) (?:the )?(?:concept|idea|notion|theory|principle|topic|question|statement|claim) (?:of|that|about|behind) /i,
  /^what(?:'s|’s| is| are) (?:the |a |an )?/i
];
export function promptTitle(text) {
  // Extract the request rather than naming a chat after a greeting or the
  // instructions for formatting the answer. No extra inference or writes.
  text = text.replace(mentionLink, "$1");
  let subject = "";
  for (const {segment} of sentences.segment(text)) {
    const line = segment.trim().replace(/\s+/g, " ");
    if (!line) continue;
    subject ||= line;
    let request = line.replace(/^(?:#{1,6} |(?:topic|subject): |(?:hi|hello|hey)(?: there)?(?: @?\p{L}[\p{L}'’-]*)?[,!:] +|(?:@[\p{L}\p{N}_.-]+[,:]? +)+)/iu, "")
      .replace(/^(?:(?:could|would|can|will) you |i(?:'d|’d| would) like you to |i need you to )?(?:please )?(?:help me (?:to )?)?/i, "");
    if (!request || /^(?:(?:hi|hello|hey|good (?:morning|afternoon|evening))(?: there)?(?: @?\p{L}[\p{L}'’-]*)?|(?:i need )?(?:some )?help|i have a question|thanks?)[.!?:]*$/iu.test(request)) continue;
    for (const frame of requestFrames) {
      const rest = request.replace(frame, "");
      if (rest.split(" ").length >= 3) request = rest;
    }
    subject = request === line ? line : request.replace(/^\p{Ll}/u, c => c.toUpperCase());
    break;
  }
  if (subject.length <= 48 && subject.split(" ").length <= 8) return subject;
  // Retain the topic and drop supporting clauses, but never a clause that carries a negation.
  const cut = subject.search(/[,;] | (?:so (?:that|i)|in order to|across|including|using|without|based on|and then) /i);
  const head = cut > 0 && !negation.test(subject.slice(cut)) ? subject.slice(0, cut) : subject;
  const phrase = head.split(" ").length >= 3 ? head : subject;
  const words = phrase.split(" ");
  let count = 8, limit = 48;
  const hidden = words.findIndex((word, index) => index >= count && negation.test(word));
  if (hidden >= 0) { count = hidden + 3; limit = 80; }
  else if (negation.test(words.slice(0,count).join(" "))) limit = 80;
  const short = clipTitle(words.slice(0, count).join(" "), limit);
  return short.replace(/(?: (?:a|an|the|and|or|to|of|in|with|for|from|on|at|by|my|our|your))+$/i, "");
}

export function clipTitle(topic, limit = 80) {
  if (topic.length <= limit) return topic;
  let end = 0, boundary = 0;
  for (const {segment,index} of graphemes.segment(topic)) {
    if (/^\s/u.test(segment)) boundary = index;
    if (index + segment.length > limit) break;
    end = index + segment.length;
  }
  return topic.slice(0, boundary || end);
}

// Generic conversation, tab and IndexedDB-thread state. Rendering and all
// cross-domain actions are supplied by main, the composition root.

// A button consumes Space on keypress and activates on keyup. Edit text inside
// it instead, preserving native typing, selection, undo and paste.
export function editThreadTitle(label, original, spellcheck, finish, description) {
  if (!label || label.isContentEditable || label.querySelector("[contenteditable]")) return;
  const editor = label.matches("button") ? document.createElement("span") : label;
  if (editor !== label) label.replaceChildren(editor);
  editor.textContent = original;
  editor.contentEditable = "plaintext-only";
  editor.spellcheck = spellcheck;
  if (description) editor.setAttribute("aria-label", description);
  const controller = new AbortController();
  const options = {signal: controller.signal};
  const end = save => {
    controller.abort();
    const next = editor.textContent.replace(/\s+/g," ").trim().slice(0,200);
    editor.removeAttribute("contenteditable");
    if (description) editor.removeAttribute("aria-label");
    label.textContent = save && next ? next : original;
    finish(save && next && next !== original ? next : null);
  };
  editor.addEventListener("click", event => event.stopPropagation(), options);
  editor.addEventListener("blur", () => end(false), options);
  editor.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.isComposing || !["Enter","Escape"].includes(event.key)) return;
    event.preventDefault();
    end(event.key === "Enter");
  }, options);
  editor.addEventListener("keyup", event => {
    if (event.key === " ") event.preventDefault();
  }, options);
  editor.focus();
  getSelection().selectAllChildren(editor);
}
