// Where each imported item goes (D2, D4, D17, O7, O8, O9, O15, O19), and the
// ledger of what an import created. Everything is written through Projects'
// import writer; a rerun finds its own items again by the import identity
// stored with them, so nothing is created twice and nothing of the owner's is
// ever adopted by name.
import { createHash } from "node:crypto";
import uiText from "../../../config/ui-text.json" with { type: "json" };
import { ATTACHMENT_FORMATS } from "../../lib/attachment-formats.mjs";

const names = uiText.chatImport.name;
const fill = (text, values) => Object.entries(values).reduce((out, [key, value]) => out.replace(`<${key}>`, value), text);
const digest = (...parts) => createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 24);
const TEXTUAL = new Set(["application/json", "application/x-ndjson", "application/xml", "application/yaml", "application/toml"]);
// The common model carries text, so a file is indexed as text whatever its extension says.
function formatOf(name) {
  const dot = name.lastIndexOf(".");
  const known = dot > 0 ? ATTACHMENT_FORMATS.get(name.slice(dot).toLowerCase()) : undefined;
  return known && (known.startsWith("text/") || TEXTUAL.has(known)) ? known : "text/plain";
}
const now = () => new Date().toISOString();

export function createPlacement({ ledger, writer }) {
  const modeOf = (choices) => (choices?.mode === "newPortfolio" ? "newPortfolio" : "straight");
  // The identity an import runs under: an unfinished one for the same source and choice, else the new job's.
  const jobFor = ({ app, fingerprint, choices, jobId }) => ledger.unfinished(app, fingerprint, modeOf(choices))?.id ?? jobId;

  // `restored` (a MIRA backup, O28): the backup's projects already restored by projects-rag, as
  // `{ chats: { [conversationId]: { projectIds, personas } } }` in MIRA's ids, in place of projects this would create.
  async function commit({ jobId, app, appName, fingerprint, source, choices = {}, restored = null, signal }) {
    const mode = modeOf(choices);
    const copy = mode === "newPortfolio";
    const id = jobFor({ app, fingerprint, choices, jobId });
    await ledger.begin({ id, app, fingerprint, mode });
    const identity = (sourceId, asCopy = copy) => ({ app, sourceId, ...(asCopy ? { jobId: id } : {}) });
    const result = { jobId: id, mode, portfolioId: null, appChatsId: null, projects: {}, merged: [], chats: [], skipped: [], replaced: [], emptyFiles: [], moved: [], movedSince: [] };

    // Items made or found again are listed once, under the job that first made them.
    const note = async (kind, row, add) => { if (!row.adopted || !ledger.knows(kind, row.id)) await ledger.record(id, add); };

    let portfolioId = null;
    if (copy) {
      const origin = identity("portfolio");
      portfolioId = writer.findByImportOrigin("portfolios", origin)?.id ?? null;
      if (!portfolioId) {
        const base = (choices.portfolioName ?? "").trim() || appName;
        const taken = (name) => writer.findByName("portfolios", name) !== null;
        let name = base;
        for (let number = 2; taken(name); number += 1) name = fill(names.second, { name: base.slice(0, 70).trim(), n: number });
        signal?.throwIfAborted();
        portfolioId = (await writer.createPortfolio({ name, importOrigin: origin })).id;
      }
      result.portfolioId = portfolioId;
      const row = writer.row("portfolios", portfolioId);
      await ledger.record(id, (job) => { job.portfolio = portfolioId; job.portfolioExpect = { name: row.name, text: row.description }; });
    }

    // Text is indexed as text; a file the assistant produced as bytes (an image) keeps its own format when MIRA knows it.
    const put = async (owner, key, name, content, typedMemory = null) => {
      const binary = Buffer.isBuffer(content);
      if (binary ? !content.length : !content || !content.trim()) { result.emptyFiles.push({ name, reason: "reason.empty" }); return null; }
      const format = binary ? ATTACHMENT_FORMATS.get(name.slice(name.lastIndexOf(".")).toLowerCase()) : formatOf(name);
      if (!format) { result.emptyFiles.push({ name, reason: "reason.unsupported" }); return null; }
      signal?.throwIfAborted();
      const made = await writer.publishSource({ ownerKind: owner.kind, ownerId: owner.id, name, body: binary ? content : Buffer.from(content, "utf8"),
        format, importOrigin: identity(key), typedMemory }, signal);
      await note("sources", { id: made.record.id, adopted: made.adopted }, (job) => {
        if (!job.sources.some((row) => row.id === made.record.id)) job.sources.push({ id: made.record.id, key, ownerKind: owner.kind, ownerId: owner.id, name: made.record.name,
          revision: made.record.revision, contentHash: made.record.contentHash, at: now() });
      });
      return made.record;
    };
    const expect = (target) => { const row = target.merged ? null : writer.row("projects", target.id); return row ? { name: row.name, text: row.summary } : {}; };
    const fileKey = (file, kind) => `${kind}:${file.sourceId ?? digest(file.name, file.content)}`;

    // Projects: created, adopted by identity, or merged into the owner's project.
    const projectOf = new Map(), skippedProjects = new Set();
    for (const project of source.projects ?? []) {
      const choice = choices.projects?.[project.sourceId];
      if (project.starter && (copy || !["merge", "duplicate"].includes(choice))) continue;
      if (choice === "skip") { skippedProjects.add(project.sourceId); continue; }
      let target = null;
      if (!copy) {
        const earlier = ledger.merged(app, project.sourceId);
        if (earlier && writer.row("projects", earlier)) target = { id: earlier, merged: true };
        else if (choice === "merge" && !writer.findByImportOrigin("projects", identity(project.sourceId))) {
          const owners = writer.findByName("projects", project.name);
          if (owners && !owners.system) target = { id: owners.id, merged: true };
        }
      }
      if (!target) {
        signal?.throwIfAborted();
        const made = await writer.createProject({ name: project.name, summary: project.description,
          portfolioIds: copy ? [portfolioId] : [], importOrigin: identity(project.sourceId, copy || choice === "copy") });
        target = { id: made.id, merged: false, adopted: made.adopted };
      }
      projectOf.set(project.sourceId, target.id);
      result.projects[project.sourceId] = target.id;
      if (target.merged) { result.merged.push(project.sourceId); await ledger.setMerged(app, project.sourceId, target.id); }
      if (target.merged || !target.adopted || !ledger.knows("projects", target.id))
        await ledger.record(id, (job) => { job.projects[project.sourceId] = { id: target.id, merged: target.merged, ...expect(target), at: now() }; });
      const owner = { kind: "projects", id: target.id };
      // A fresh copy needs its own active instruction. A revision at an
      // occupied destination is an additional source, never a replacement.
      const origins=source.instructionOrigins?.get(project.sourceId);
      const slot=project.sourceId+"#instructions";
      const existing=origins&&writer.findSourceByOrigin(identity(slot),"projects",target.id);
      const variants=origins&&new Set(origins);
      const publishInstruction=async (content,version)=>{
        if(existing&&existing.contentHash!==createHash("sha256").update(content).digest("hex"))
          await put(owner,project.sourceId+"#doc:"+version,"instructions.md",content);
        else if(target.merged) await put(owner,slot,fill(names.mergedInstructions,{name:project.name}),content,"note");
        else await put(owner,slot,"instructions.md",content,"instruction");
      };
      if(project.instructions.trim()) await publishInstruction(project.instructions,origins?.[0]);
      if (!target.merged && project.description.length > 1000) await put(owner, `${project.sourceId}#description`, "description.md", project.description, "note");
      for (const file of project.documents) {
        if(existing&&variants.has(file.sourceId)) await publishInstruction(file.content,file.sourceId);
        else await put(owner, `${project.sourceId}#${fileKey(file, "doc")}`, file.name, file.content);
      }
      for (const file of project.memory) await put(owner, `${project.sourceId}#${fileKey(file, "memory")}`, file.name, file.content, "note");
    }

    // Where a chat or file with no project of its own goes: Unfiled chats, or
    // the app's own project inside the new portfolio (made only when needed).
    let appChats = result.appChatsId, copies = null;
    const unfiled = async () => {
      if (!copy) return { kind: "projects", id: "general" };
      if (!appChats) {
        signal?.throwIfAborted();
        const made = await writer.createProject({ name: fill(names.appChats, { App: appName }), portfolioIds: [portfolioId], importOrigin: identity("appChats") });
        appChats = made.id;
        await ledger.record(id, (job) => { job.appChats = made.id; job.projects["#appChats"] = { id: made.id, merged: false, ...expect({ id: made.id }), at: now() }; });
      }
      return { kind: "projects", id: appChats };
    };
    // A chat the owner chose to Duplicate goes into a project made for the copies (O26).
    const copiesProject = async () => {
      if (!copies) {
        signal?.throwIfAborted();
        const made = await writer.createProject({ name: fill(names.copies, { App: appName }), portfolioIds: copy ? [portfolioId] : [], importOrigin: identity("copies", true) });
        copies = made.id;
        await ledger.record(id, (job) => { job.projects["#copies"] = { id: made.id, merged: false, ...expect({ id: made.id }), at: now() }; });
      }
      return copies;
    };

    const stamp = now();
    const chatTargets = new Map(), entries = {};
    for (const moved of writer.movedBy?.(id) ?? []) {
      chatTargets.set(moved.sourceId, moved.projectIds);
      entries[moved.sourceId] = { conversationId: moved.conversationId, projectIds: moved.projectIds, state: "moved", awaitingMap: false, at: now() };
      result.moved.push(moved);
    }
    for (const chat of source.chats ?? []) {
      if (entries[chat.sourceId]?.state === "moved") continue;
      const ref = chat.projectRef, own = choices.chats?.[chat.sourceId];
      if (own === "skip" || (ref && skippedProjects.has(ref))) { result.skipped.push({ sourceId: chat.sourceId, reason: "skipped" }); continue; }
      // An overwritten chat keeps its name, pin and filing; nothing is placed for it.
      if (own === "overwrite") {
        chatTargets.set(chat.sourceId, writer.membership(chat.conversationId));
        result.replaced.push(chat.sourceId);
        continue;
      }
      // A provisionally placed chat goes to its mapped project only while the import's placement still stands,
      // checked inside the same catalog write; one the owner has filed, moved or unfiled since is left (O18).
      if (own === "movedSince") { result.movedSince.push({ sourceId: chat.sourceId, conversationId: chat.conversationId, reason: "reason.movedSince" }); continue; }
      if (own === "move") {
        const target = ref && projectOf.has(ref) ? [projectOf.get(ref)] : [];
        if (!target.length) continue;
        try {
          signal?.throwIfAborted();
          await writer.moveImportedChat(chat.conversationId, target, { app, sourceId: chat.sourceId, jobId: id });
          chatTargets.set(chat.sourceId, target);
          entries[chat.sourceId] = { conversationId: chat.conversationId, projectIds: target, awaitingMap: false, at: stamp, state: "moved" };
          result.moved.push({ sourceId: chat.sourceId, conversationId: chat.conversationId, projectIds: target });
        } catch (error) {
          if (error?.code !== "MIRA_IMPORT_MOVED_SINCE") throw error;
          result.movedSince.push({ sourceId: chat.sourceId, conversationId: chat.conversationId, reason: "reason.movedSince" });
        }
        continue;
      }
      // A backup chat travels with its projects: when none of them is restored, neither is it.
      const kept = restored ? restored.chats[chat.conversationId] ?? { projectIds: [], personas: {} } : null;
      if (kept && ref && !kept.projectIds.length && own !== "duplicate" && !restored.loose) { result.skipped.push({ sourceId: chat.sourceId, reason: "skipped" }); continue; }
      let projectIds;
      if (own === "duplicate") projectIds = [await copiesProject()];
      else if (kept?.projectIds.length) projectIds = [...kept.projectIds];
      else if (ref && projectOf.has(ref)) projectIds = [projectOf.get(ref)];
      else if (copy) projectIds = [(await unfiled()).id];
      else if (choices.unsorted === false) { result.skipped.push({ sourceId: chat.sourceId, reason: "unsorted" }); continue; }
      else projectIds = [];
      const awaitingMap = source.needsMap === true && !ref;
      const prior = ledger.job(id).chats[chat.sourceId];
      const same = prior && prior.conversationId === chat.conversationId && prior.projectIds.join() === projectIds.join();
      const personas = own !== "duplicate" && kept && Object.keys(kept.personas).length ? { personas: kept.personas } : {};
      entries[chat.sourceId] = same ? prior : { conversationId: chat.conversationId, title: chat.title, projectIds, awaitingMap, at: stamp,
        state: projectIds.length || personas.personas ? "pending" : awaitingMap ? "awaiting map" : "assigned", ...personas };
      chatTargets.set(chat.sourceId, projectIds);
      result.chats.push({ sourceId: chat.sourceId, conversationId: chat.conversationId, projectIds, state: entries[chat.sourceId].state });
    }
    await ledger.record(id, (job) => { Object.assign(job.chats, entries); });
    if (appChats) result.appChatsId = appChats;

    // Files that belong to a chat go with it; the rest with their project or the unfiled owner.
    const published=new Set();
    for (const file of source.files ?? []) {
      let owner;
      if (file.chatRef) {
        if (!chatTargets.has(file.chatRef)) continue;
        const ids = chatTargets.get(file.chatRef);
        owner = ids.length ? { kind: "projects", id: ids[0] } : await unfiled();
      } else if (file.projectRef && skippedProjects.has(file.projectRef)) continue;
      else if (!file.projectRef && copy && source.groupsInPortfolio) owner={kind:"portfolios",id:portfolioId};
      else owner = file.projectRef && projectOf.has(file.projectRef) ? { kind: "projects", id: projectOf.get(file.projectRef) } : await unfiled();
      let key = fileKey(file, "file");
      // A project-owned item may also be referenced by several messages.
      // Only an admitted overwrite authorises the linked revision, not a skip.
      const linked=file.chatRef?[file.chatRef]:file.linkedChats;
      if (linked?.some(ref=>chatTargets.has(ref) && choices.chats?.[ref] === "overwrite")) {
        // A changed body at the same message ID is a new source, not permission to replace one.
        const existing = writer.findSourceByOrigin(identity(key), owner.kind, owner.id);
        const hash = createHash("sha256").update(file.bytes ?? file.content).digest("hex");
        if (existing && existing.contentHash !== hash) key = "file:revision:" + digest(key,hash);
      }
      // Different chats can resolve to the same destination after choices.
      const destination=JSON.stringify([owner.kind,owner.id,key]);
      if (published.has(destination)) continue;
      published.add(destination);
      await put(owner, key, file.name, file.bytes ?? file.content);
    }
    // Account memory: Unfiled chats' sources, or the portfolio's own.
    if (choices.memory !== false) for (const file of source.memory ?? []) {
      if (file.projectRef && skippedProjects.has(file.projectRef)) continue;
      const ref = file.projectRef;
      const earlier = ref && !copy && (ledger.merged(app, ref) ?? writer.findByImportOrigin("projects", identity(ref))?.id);
      const project = projectOf.get(ref) ?? (earlier && writer.row("projects", earlier) ? earlier : null);
      const owner = project ? { kind:"projects", id:project }
        : copy ? { kind: "portfolios", id: portfolioId } : { kind: "projects", id: "general" };
      await put(owner, (project ? ref + "#" : "") + fileKey(file, "memory"), file.name, file.content, "note");
    }
    return result;
  }

  // Membership only for chats the browser confirms carry this import's
  // receipt, and only while the ledger still says pending.
  async function confirm({ jobId, conversationIds, signal }) {
    const job = ledger.job(jobId);
    if (!job) { const error = new Error("MIRA_CHAT_IMPORT_LEDGER_UNKNOWN_JOB"); error.code = error.message; throw error; }
    const wanted = new Set(conversationIds), seen = new Set(), assigned = [], refused = [], states = {};
    for (const [sourceId, entry] of Object.entries(job.chats)) {
      if (!wanted.has(entry.conversationId)) continue;
      seen.add(entry.conversationId);
      // A chat waiting for a map is confirmed too, so its provisional placement is recorded and guarded (O18).
      if (entry.state !== "pending" && entry.state !== "awaiting map") { refused.push({ sourceId, reason: "notPending" }); continue; }
      try {
        signal?.throwIfAborted();
        // Filing and restored personas share one catalogue publication.
        await writer.placeImportedChat(entry.conversationId, entry.projectIds, { app: job.app, sourceId, jobId }, entry.personas);
        states[sourceId] = entry.awaitingMap ? "awaiting map" : "assigned";
        assigned.push(sourceId);
      } catch (error) {
        if (error?.code !== "MIRA_IMPORT_CHAT_FILED") throw error;
        states[sourceId] = "filed elsewhere";
        refused.push({ sourceId, reason: "reason.movedSince" });
      }
    }
    for (const conversationId of wanted) if (!seen.has(conversationId)) refused.push({ conversationId, reason: "notInLedger" });
    await ledger.record(jobId, (entry) => { for (const [sourceId, state] of Object.entries(states)) entry.chats[sourceId].state = state; });
    return { assigned, refused };
  }

  return Object.freeze({ commit, confirm, jobFor, finish: ledger.finish, ledger });
}
