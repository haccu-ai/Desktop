import {styleActionButton} from "./control-button.js";
import {buildButton, buildHeading, buildList, buildListRow, buildStatus} from "./style-central.js";
import {readAnnotation as readAnnotationRecord, writeAnnotation as writeAnnotationRecord} from "./annotation-controls.js";

const fold = value => (value || "").trim().toLocaleLowerCase();
const sameTag = (a, b) => fold(a) === fold(b);
const count = (n, noun) => n + " " + noun + (n === 1 ? "" : "s");
const threadName = item => item.name || item.thread || "Thread";

function wholeWord(tag) {
  const escaped = tag.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("(?<![\\p{L}\\p{N}_])" + escaped + "(?![\\p{L}\\p{N}_])", "iu");
}

// Lists threads whose heading carries headingTag, then untagged threads whose prompts or replies
// mention it as a whole word. Apply tags writes only to untagged matching passages through the
// ordinary annotation store, re-reading each record first so tags and notes already there survive.
export async function showHeadingTagResults({host, signal, items, visitItem, showAppMessage, headingTag, clear,
  readAnnotation = readAnnotationRecord, writeAnnotation = writeAnnotationRecord}) {
  const tag = (headingTag || "").trim();
  const threads = items.filter(item => item.kind === "thread");
  const messagesByThread = new Map();
  for (const item of items) if (!item.kind && item.threadId && item.text) {
    if (!messagesByThread.has(item.threadId)) messagesByThread.set(item.threadId, []);
    messagesByThread.get(item.threadId).push(item);
  }
  const pattern = tag ? wholeWord(tag) : null;
  const isTagged = data => !data?.stale && !!data?.tags?.some(t => sameTag(t, tag));
  const threadKey = thread => thread.record?.id ?? thread.threadId ?? thread.id;

  let annotations = new Map(), applying = false;
  async function load() {
    const next = new Map();
    await Promise.all([...threads, ...[...messagesByThread.values()].flat()].map(async item => {
      next.set(item.id, await readAnnotation(item));
    }));
    return next;
  }

  const panel = document.createElement("section");
  panel.className = "local-ui-model-panel mira-stack mira-stack--editor local-ui-review-panel";
  host.setAttribute("aria-label", "Tag results");
  const title = buildHeading("section");
  title.textContent = tag ? "Threads tagged “" + tag + "”" : "Tag results";
  const reset = styleActionButton(buildButton("Clear"), "text");
  reset.onclick = () => clear();
  const apply = buildButton("Apply tags", {type: null, variant: "primary"});
  const header = document.createElement("div");
  header.className = "mira-stack mira-stack--flow local-ui-review-commands";
  header.append(title, apply, reset);
  const message = buildStatus({collapse: true});
  const list = buildList({scroll: "tall", dense: true, className: "local-ui-review-results"});
  panel.append(header, message, list);
  host.replaceChildren(panel);

  let candidates = [];

  function group(label, rows) {
    const heading = buildHeading("section");
    heading.textContent = label;
    list.append(heading, ...rows);
  }
  function threadRow(thread, hits) {
    const row = buildListRow("review");
    const open = buildButton(threadName(thread), {variant: "thread"});
    open.onclick = () => visitItem?.(thread);
    row.append(open);
    if (hits) {
      const note = buildStatus({tone: "muted", tag: "span", collapse: true});
      note.textContent = count(hits, "untagged matching passage");
      row.append(note);
    }
    return row;
  }

  function render() {
    list.replaceChildren();
    candidates = [];
    const tagged = [], untagged = [];
    const seen = new Set();
    for (const thread of threads) {
      const key = threadKey(thread);
      if (seen.has(key)) continue;
      seen.add(key);
      const hits = !pattern ? [] : (messagesByThread.get(key) || []).filter(message =>
        pattern.test(message.text) && !isTagged(annotations.get(message.id)) && !annotations.get(message.id)?.stale);
      candidates.push(...hits);
      if (isTagged(annotations.get(thread.id)) || (messagesByThread.get(key) || []).some(item => isTagged(annotations.get(item.id)))) tagged.push(threadRow(thread, hits.length));
      else if (hits.length) untagged.push(threadRow(thread, hits.length));
    }
    if (tagged.length) group("Tagged threads", tagged);
    if (untagged.length) group("Untagged threads with matching passages", untagged);
    if (!list.children?.length) {
      const empty = buildStatus({tone: "muted", collapse: true});
      empty.textContent = "No threads are tagged or mention this tag.";
      list.append(empty);
    }
    apply.hidden = !candidates.length;
    apply.disabled = applying;
    apply.textContent = "Apply tags";
  }

  apply.onclick = async () => {
    if (applying || signal.aborted || !candidates.length) return;
    applying = true; apply.disabled = true;
    let added = 0;
    try {
      for (const item of [...candidates]) {
        if (signal.aborted) return;
        const current = await readAnnotation(item);
        if (signal.aborted) return;
        if (current?.stale || isTagged(current)) continue;
        await writeAnnotation(item, {tags: tags => tags.some(t => sameTag(t, tag)) ? tags : [...tags, tag]});
        added++;
      }
      if (signal.aborted) return;
      annotations = await load();
      if (signal.aborted) return;
      message.textContent = added ? "Tags applied to " + count(added, "passage") + "." : "No passages needed tagging.";
    } catch {
      if (!signal.aborted) await showAppMessage("These tags could not be saved on this device.");
    } finally {
      applying = false;
      if (!signal.aborted) render();
    }
  };

  annotations = await load();
  if (signal.aborted) return;
  render();
}
