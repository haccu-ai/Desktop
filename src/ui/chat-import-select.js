import {rowsOf,workCount,backupRows,shortDate,SLOTS,BACKUP_GROUPS} from "./chat-import-rows.js";
import { toggleBulkRows, reflectBulkChoice, buildDialogSummary, buildButton, buildEditorStack, buildChoice, buildChoiceGrid, buildFieldChoice, buildDropdownChevron, buildLineItemCard, buildList, buildStatus } from "./style-central.js";

// The select panel (D4, D14, D17, O20, O26): what the source holds, what is already in MIRA, and the owner's choices.
// Replaces <token> placeholders; a list of values fills the same token in order (<n> of <n>).
export const fillText = (text, values = {}) => {
  const used = {};
  // Inflect the template, never a filename or app name inserted into it.
  return text.replace(/<([A-Za-z]+)>( (?:[A-Za-z]+ )?(?:workspaces|accounts|chats|projects|portfolios|libraries|personas|files|documents|notes|items|conflicts|folders)\b)?/g, (token, name, noun = "") => {
    if (!Object.hasOwn(values, name)) return token;
    const supplied = values[name];
    used[name] = (used[name] ?? -1) + 1;
    const value = Array.isArray(supplied) ? supplied[Math.min(used[name], supplied.length - 1)] : supplied;
    if (name !== "n" || !Number.isSafeInteger(value)) return String(value) + noun;
    const suffix = value === 1 ? noun.replace(/ies$/, "y").replace(/s$/, "") : noun;
    return (noun ? value.toLocaleString("en-GB") : String(value)) + suffix;
  });
};
export function identityOf(label, detail, line = false) {
  const name = document.createElement("strong"); name.className = "mira-card__label local-ui-pane-list-item-label"; name.textContent = label;
  const meta = document.createElement("span"); meta.className = "mira-card__meta local-ui-pane-item-meta"; meta.textContent = detail;
  const identity = document.createElement("span"); identity.className = `mira-card__identity mira-card__identity--columns ${line ? "mira-card__identity--line" : "mira-card__identity--multiline"} local-ui-provider-identity`; identity.append(name, meta);
  return identity;
}

export function createSelectPanel({ pendingFolders, ui, createRightPaneElement, createRightPaneField, createRightPaneAction, chooseFolder, onChange, page = null }) {
  const element = buildEditorStack(createRightPaneElement);
  const holdsLine = buildStatus({ className: "local-ui-import-holds" }), totalsLine = buildStatus({ className: "local-ui-import-totals" });
  let model = null;
  const text = (key, values) => fillText(ui(`chatImport.select.${key}`), values);

  const states = (chat) => model?.states?.[chat.sourceId]?.state;

  // "<n> chats · <n> projects · …" with the kinds this source holds and no zeros.
  const holdsText = (holds) => ui("chatImport.select.holds").split(" · ")
    .map((part, index) => [part, [holds.chats, holds.projects, holds.portfolios, holds.sources, holds.personas, holds.settings, holds.documents, holds.files, holds.memory][index]])
    .filter(([, count]) => count > 0).map(([part, count]) => fillText(part, { n: count })).join(" · ");

  function prepareRows(rows) {
    model.overwrites = new Set(model.preview.chats.filter(chat => chat.pendingOverwrite && states(chat) === "unassigned").map(chat => chat.sourceId));
    model.filing = new Set(model.preview.chats.filter(chat => chat.needsFiling || model.overwrites.has(chat.sourceId)).map(chat => chat.sourceId));
    const changed = new Map();
    for (const chat of model.preview.chats) {
      if (states(chat) !== "differs") continue;
      const mine = model.states[chat.sourceId].yours;
      changed.set(chat.sourceId, { id: "chat:" + chat.sourceId, name: chat.title || ui("chatImport.report.itemChat"), key: chat.sourceId,
        description: text("changed", { date: [mine ? shortDate(mine) : "", chat.at ? shortDate(chat.at) : ""] }),
        offers: ["duplicate", "overwrite", "skip"], choice: "skip" });
    }
    for (const row of rows) {
      if (row.backupKind === "projects" && page !== "chats") {
        row.chatKeys = model.preview.chats.filter(chat => (chat.projectRefs ?? [chat.projectRef]).includes(row.backupId)).map(chat => chat.sourceId);
      }
      if (page === "portfolios" && row.backupKind === "portfolios") {
        const projects = new Set(row.projects);
        row.chatKeys = model.preview.chats.filter(chat => (chat.projectRefs ?? [chat.projectRef]).some(id => projects.has(id))).map(chat => chat.sourceId);
      }
      row.children = row.chatKeys.map(key => changed.get(key)).filter(Boolean);
      row.inlineChat = row.children.length === 1 && !row.offers.length && row.kind !== "project" && row.backupKind !== "projects";
      if (row.inlineChat) row.description = row.children[0].description;
      row.conflict = Boolean(row.offers.length || row.children.length);
    }
    return rows.sort((a,b) => Number(b.conflict) - Number(a.conflict));
  }
  const selected = row => !row.disabled && !row.hidden && row.ticked;
  const active = row => selected(row) && row.choice !== "skip";
  function chatWork(row, review) {
    return row.chatKeys.some(key => {
      const state = model.states[key]?.state;
      if (state === "differs") return review || row.children.some(child => child.key === key && child.choice !== "skip");
      return !state || state === "collision" || (state === "unassigned" && model.filing.has(key));
    });
  }
  function backupWork(row, review = false) {
    if (row.disabled || row.hidden) return false;
    if (row.kind === "unsorted") return chatWork(row, review);
    if (row.backupKind === "indices") return model.rows.some(item => item.documents && !item.disabled && !item.hidden &&
      (review || active(item)) && (!item.applied || item.choice === "duplicate"));
    if (row.choice === "duplicate" || !row.applied || chatWork(row, review)) return true;
    return page === "portfolios" && row.projects.some(id => model.rows.some(child => child.backupKind === "projects" &&
      child.backupId === id && (!child.applied || chatWork(child, review))));
  }
  function update() {
    const copy = model.mode === "newPortfolio";
    const included = model.rows.filter(row => copy && row.kind !== "memory" ? !row.starter : selected(row));
    const work = included.filter(row => copy || (active(row) && (model.backup ? backupWork(row) : row.newFiles || (row.kind !== "unsorted" && !row.applied) || chatWork(row, false))));
    const conflicts = copy ? 0 : included.filter(row => row.conflict).length;
    const pattern = ui("chatImport.select.totals");
    totalsLine.textContent = fillText(conflicts ? pattern : pattern.split(" · ")[0], { n:[workCount(work,copy), conflicts] });
    model.hasWork = work.length > 0;
    for (const refresh of model.refresh) refresh();
    onChange?.();
  }
  function radioCells(id, label, targets, enabled, applicable) {
    return SLOTS.map(slot => {
      const holder = document.createElement("span");
      const eligible = targets.filter(target => target.offers.includes(slot));
      if (!eligible.length) return holder;
      const input = buildChoice({ type: "radio", attributes: { name: id, "aria-label": text(slot) + ": " + label } });
      input.addEventListener("change", () => {
        // Capture eligibility before a parent Skip disables its children.
        for (const target of eligible.filter(enabled)) target.choice = slot;
        update();
      });
      model.refresh.push(() => {
        input.disabled = !eligible.some(enabled);
        input.checked = !input.disabled && targets.every(target => !enabled(target) || target.choice === slot);
        // The cell stays so later columns keep their place; only the radio leaves it.
        if (applicable) {
          if (!eligible.some(applicable)) input.remove();
          else if (!input.parentNode) holder.append(input);
        }
      });
      holder.append(input);
      return holder;
    });
  }
  function controlCells(rows, label, id) {
    const usable = rows.filter(row => !row.disabled && !row.hidden);
    const box = buildChoice({ attributes: { "aria-label": label } });
    const holder = document.createElement("span");
    holder.append(box);
    box.disabled = !usable.length;
    box.addEventListener("change", () => {
      toggleBulkRows(usable, selected, (row, value) => { row.ticked = value; });
      update();
    });
    model.refresh.push(() => reflectBulkChoice(box, usable.filter(selected).length, usable.length, {preserveLabel:true}));
    const targets = new Set(), owners = new Map();
    for (const row of usable) {
      if (row.offers.length) targets.add(row);
      for (const child of row.children) {
        targets.add(child);
        if (!owners.has(child)) owners.set(child, []);
        owners.get(child).push(row);
      }
    }
    const owned = test => target => owners.has(target) ? owners.get(target).some(test) : selected(target);
    return [...radioCells(id, label, [...targets], owned(active), owned(selected)), holder];
  }
  function grid() {
    const grid = buildChoiceGrid(text("conflicts"), "", SLOTS.map(key => text(key)));
    const cells = controlCells(model.rows, text("select"), "all-choices");
    grid.captions.forEach((caption, index) => caption.append(cells[index]));
    model.refresh.push(() => grid.setConflictVisibility(model.rows.some(row => row.conflict && selected(row))));
    return grid;
  }
  function card(row, nested) {
    const depth = nested ? 1 : 0;
    const detail = row.listed && row.name ? [row.label, row.description].filter(Boolean).join(" · ") : row.description;
    const { heading, actions } = buildLineItemCard(createRightPaneElement, identityOf(row.name || row.label, detail, model.backup), { layout: "choice-grid", depth });
    const input = buildChoice({ attributes: { "aria-label": row.name || row.label } });
    input.disabled = Boolean(row.disabled);
    input.addEventListener("change", () => { row.ticked = input.checked; update(); });
    model.refresh.push(() => { input.checked = row.ticked; });
    const tick = document.createElement("span");
    tick.append(input);
    const own = row.offers.length ? [row] : row.inlineChat ? row.children : [];
    actions.append(...radioCells(row.id, row.name || row.label, own, () => selected(row), () => selected(row)), tick);
    if (!row.children.length || row.inlineChat) return heading;
    const block = document.createElement("div");
    block.append(heading);
    for (const child of row.children) {
      const sub = buildLineItemCard(createRightPaneElement, identityOf(child.name, child.description, model.backup), { layout: "choice-grid", depth: depth + 1 });
      sub.actions.append(...radioCells(JSON.stringify([row.id, child.id]), child.name, [child], () => active(row), () => selected(row)), document.createElement("span"));
      block.append(sub.heading);
    }
    return block;
  }
  function kindCard(projects, label = text("projects")) {
    const group = document.createElement("div");
    const expanded = model.expanded ??= new Set();
    group.hidden = !expanded.has(label);
    const open = buildButton("", { className: "local-ui-import-expand" });
    open.setAttribute("aria-expanded", String(!group.hidden)); open.setAttribute("aria-label", label);
    open.append(buildDropdownChevron(!group.hidden));
    open.addEventListener("click", () => {
      group.hidden = !group.hidden;
      if (group.hidden) expanded.delete(label); else expanded.add(label);
      open.setAttribute("aria-expanded", String(!group.hidden));
      open.replaceChildren(buildDropdownChevron(!group.hidden));
    });
    const lead = document.createElement("span"); lead.className = "mira-card__identity"; lead.append(open, identityOf(label, "", model.backup));
    const { heading, actions } = buildLineItemCard(createRightPaneElement, lead, { layout: "choice-grid" });
    actions.append(...controlCells(projects, label, "group-" + label));
    group.append(...projects.map((row) => card(row, true)));
    const block = document.createElement("div");
    block.append(heading, group);
    return block;
  }

  // A backup has no portfolio choice (D4): its groups, then Unsorted chats (O28).
  function preserve(previous) {
    if (!previous || Boolean(previous.backup) !== Boolean(model.backup)) return;
    model.expanded = previous.expanded;
    model.portfolioName = previous.portfolioName;
    model.mode = previous.mode;
    const former = new Map(previous.rows.map(row => [row.id, row]));
    for (const row of model.rows) {
      const old = former.get(row.id);
      if (!old || old.disabled || row.disabled || row.hidden !== old.hidden) continue;
      row.ticked = old.ticked;
      if (row.offers.includes(old.choice)) row.choice = old.choice;
      const conflicts = new Map(old.children.map(child => [child.key, child]));
      for (const child of row.children) {
        const action = conflicts.get(child.key)?.choice;
        if (child.offers.includes(action) && JSON.stringify(previous.states[child.key]) === JSON.stringify(model.states[child.key])) child.choice = action;
      }
    }
  }
  function renderBackup(preview, states, previous) {
    model = { preview, states, rows: [], mode: "straight", portfolioName: preview.appLabel, backup: true };
    model.refresh = [];
    model.rows = prepareRows(backupRows(preview, page, ui, text));
    preserve(previous);
    const { viewport, list } = grid();
    // Actionable conflicts lead, once each; the groups below show the rest.
    const conflicts = model.rows.filter(row => row.conflict && !row.hidden && !row.disabled && row.backupKind !== "indices");
    if (conflicts.length) {
      const heading = text("conflictingItems");
      model.expanded ??= new Set();
      if (!previous?.rows.some(row => row.listed)) model.expanded.add(heading);
      for (const row of conflicts) row.listed = true;
      list.append(kindCard(conflicts, heading));
    }
    for (const [group] of BACKUP_GROUPS) {
      if (group === "indices") for (const row of model.rows.filter(candidate => candidate.kind === "unsorted" && !candidate.listed)) list.append(card(row, false));
      const rows = model.rows.filter((row) => row.kind === "backup" && row.group === group && !row.hidden && !row.listed);
      if (rows.length) list.append(group === "indices" ? card(rows[0], false) : kindCard(rows, text(group)));
    }
    const shown = model.rows.filter(row => !row.hidden);
    const inventory = { chats: page && page !== "chats" ? 0 : preview.chats.length };
    for (const [group] of BACKUP_GROUPS) inventory[group] = shown.filter(row => row.group === group).length;
    inventory.documents = shown.reduce((total, row) => total + (row.documents ?? 0), 0);
    holdsLine.textContent = holdsText(inventory);
    element.replaceChildren(buildDialogSummary(holdsLine, totalsLine), viewport);
    update();
  }

  // This last group belongs to the preview, never to the item totals
  // or the header's bulk selection.
  function missingFiles(preview,base,restore) {
    const label = (key, values) => fillText(ui("chatImport.find." + key), values);
    const line = (identity, depth, box) => {
      const { heading, actions } = buildLineItemCard(createRightPaneElement, identity, {layout:"choice-grid",depth});
      if (identity.querySelector(".mira-card__meta")?.textContent) heading.classList.add("mira-card--stacked");
      const tick = document.createElement("span");
      if (box) tick.append(box);
      actions.append(...SLOTS.map(()=>document.createElement("span")),tick);
      return heading;
    };
    const enabled = buildChoice({ attributes:{"aria-label":label("switch")} });
    const choose = createRightPaneAction(label("choose"),{surface:"text"});
    const block = document.createElement("div");
    const results = document.createElement("div");
    const selected = new Map();
    const confirm = () => [...selected.values()].map(item=>item.id).sort();
    let reset = true;
    enabled.checked = restore.length > 0;
    block.hidden = !enabled.checked;
    const waiting = pendingFolders(restore,line,onChange);
    block.append(line(choose,1),waiting.element,results);
    const nodes = [line(identityOf(label("switch"),""),0,enabled),block];
    const refresh = async focus => {
      if (!Object.keys(base).length) return onChange();
      const ids = confirm();
      const effective = ids.length ? await chooseFolder(false,ids) : {};
      if (!effective) {
        for (const {input} of selected.values()) input.checked = false;
        selected.clear();
      }
      const next = {...base};
      for (const [key,state] of Object.entries(effective || {})) next[key] = {...state, selection:ids};
      render(preview,next,model.finder);
      focus.focus({preventScroll:true});
    };
    enabled.addEventListener("change",()=>{
      block.hidden = !enabled.checked;
      if (block.hidden) { selected.clear(); results.replaceChildren(); reset = true; waiting.keep(()=>false); void refresh(enabled); }
    });
    choose.addEventListener("click",async ()=>{
      const found = await chooseFolder(reset);
      if (!found) return;
      onChange();
      if (found.cancelled) return;
      if (typeof found.gone === "string") {
        waiting.keep(item=>item.root!==found.gone);
        onChange();
        results.append(line(identityOf(label("gone",{folder:found.gone}),""),1));
        return;
      }
      reset = false;
      const retained = new Set([...confirm(),...waiting.choices().map(item=>item.id)]);
      waiting.keep(item=>!found.roots.includes(item.root) && !found.candidates.some(c=>c.id===item.id));
      selected.clear();
      results.replaceChildren();
      for (const folder of found.gone) results.append(line(identityOf(label("gone",{folder}),""),1));
      const groups = new Map();
      for (const item of found.candidates) {
        if (!groups.has(item.key)) groups.set(item.key,[]);
        groups.get(item.key).push(item);
      }
      for (const [key,items] of groups) {
        const several = items.length>1;
        if (several) results.append(line(identityOf(items[0].name,label("several")),1));
        for (const {name,folder,id,root} of items) {
          const choice = {key,id,root};
          const input = buildChoice({ attributes:{"aria-label":name+" · "+folder} });
          if (retained.has(id)) { input.checked = true; selected.set(key,{...choice,input}); }
          input.addEventListener("change",()=>{
            const prior = selected.get(key);
            if (prior && prior.input !== input) prior.input.checked = false;
            waiting.keep(item=>item.key!==key);
            if (input.checked) selected.set(key,{...choice,input});
            else selected.delete(key);
            void refresh(input);
          });
          results.append(line(identityOf(name,folder),several?2:1,input));
        }
      }
      if (retained.size) await refresh(choose);
    });
    const pending = () => waiting.choices().length > 0;
    const resume = () => [...waiting.choices(),...[...selected.values()].map(({key,id,root})=>({key,id,root}))];
    return {confirm,nodes,pending,resume,searching:()=>enabled.checked};
  }

  function render(preview, states, finder) {
    const previous = model;
    if (preview.backup) return renderBackup(preview, states, previous);
    model = { preview, states, rows: rowsOf(preview, states, text), mode: "newPortfolio", portfolioName: preview.appLabel };
    model.refresh = [];
    model.rows = prepareRows(model.rows);
    preserve(previous);
    holdsLine.textContent = holdsText(preview.holds);
    const { viewport, list } = grid();
    const projects = model.rows.filter((row) => row.kind === "project");
    const hideable = [];
    if (projects.length) hideable.push(kindCard(projects));
    const sources=model.rows.filter(row=>row.kind==="source");
    if(sources.length) hideable.push(kindCard(sources,text("sources")));
    for (const row of model.rows.filter((candidate) => candidate.kind !== "project" && candidate.kind !== "source")) { const node = card(row, false); if (row.kind !== "memory") hideable.push(node); else list.append(node); }
    list.prepend(...hideable);
    if (preview.find) {
      model.finder = finder ?? missingFiles(preview,states,previous?.finder?.resume() ?? []);
      list.append(...model.finder.nodes);
    }
    // D4: copying into a new portfolio shows Memory and missing files; merging shows the whole grid.
    const sync = () => { for (const heading of viewport.querySelectorAll(".mira-row--heading")) heading.hidden = model.mode === "newPortfolio"; for (const node of hideable) node.hidden = model.mode === "newPortfolio"; viewport.hidden = model.mode === "newPortfolio" && !preview.find && !model.rows.some((row) => row.kind === "memory"); };
    const mode = (value, key) => {
      const input = buildChoice({ type: "radio", attributes: { name: "mode", "aria-label": text(key) } });
      input.checked = model.mode === value;
      input.addEventListener("change", () => { model.mode = value; sync(); update(); });
      return input;
    };
    const name = createRightPaneField(text("portfolioName"));
    name.value = model.portfolioName;
    name.addEventListener("input", () => { model.portfolioName = name.value; model.mode = "newPortfolio"; first.querySelector("input").checked = true; sync(); update(); });
    const first = buildFieldChoice(mode("newPortfolio", "newPortfolio"), text("newPortfolio"), name);
    const second = buildFieldChoice(mode("straight", "straight"), text("straight"));
    element.replaceChildren(buildDialogSummary(holdsLine, totalsLine), first, second, viewport);
    sync();
    update();
  }

  // The owner's grid, as the commit route takes it (D17, O26).
  function choices() {
    if (!model) return {};
    const present = Object.fromEntries(Object.entries(model.states).map(([key, value]) => [key, value.state]));
    const result = { mode: model.mode, portfolioName: model.portfolioName.trim() || model.preview.appLabel, present, projects: {}, chats: {}, kinds: {} };
    const ids = model.finder?.confirm();
    if (ids?.length) result.confirmed = ids;
    if (model.mode === "newPortfolio") {
      result.kinds.memory = model.rows.some(row => row.kind === "memory" && selected(row));
      return result;
    }
    for (const row of model.rows.filter(active)) {
      for (const child of row.children) result.chats[child.key] = child.choice;
      for (const key of row.chatKeys) if (model.overwrites.has(key)) result.chats[key] = "overwrite";
    }
    if (model.backup) {
      // Only portfolios contain projects (O29). A library link never selects a project.
      const within = new Set(model.rows.filter((row) => row.backupKind === "portfolios" && active(row)).flatMap((row) => row.projects));
      const chosen = model.rows.filter((row) => row.kind === "backup" && !row.disabled && (row.hidden ? row.backupKind === "projects" && within.has(row.backupId) : row.ticked));
      result.backup = chosen.flatMap(row => (row.parts ?? [row]).map(part => ({ part: part.part, kind: part.backupKind,
        id: part.backupId, action: row.choice === "skip" ? "skip" : part.offers.length ? row.choice : part.action })));
      if (page) result.page = page;
      result.kinds.unsorted = model.rows.some((row) => row.kind === "unsorted" && row.ticked);
      return result;
    }
    for (const row of model.rows) {
      if (row.kind==="source" && !row.ticked) (result.excludedGroups??=[]).push(row.sourceId);
      if (row.kind === "project") {
        if (!row.ticked) result.projects[row.sourceId] = "skip";
        else if (row.choice || row.starter) result.projects[row.sourceId] = row.choice ?? "duplicate";
      }
      if (row.kind === "unsorted") result.kinds.unsorted = row.ticked;
      if (row.kind === "memory") result.kinds.memory = row.ticked;
    }
    return result;
  }
  // Nothing at all would change: only Close is offered (O20).
  const nothingNew = () => model?.backup ? !model.rows.some(row => backupWork(row, true)) : Boolean(model) && !model.finder?.pending() && model.mode === "straight" && model.preview.news.projects === 0 && model.preview.news.sources === 0
    && model.preview.chats.every((chat) => !chat.conversationId || (model.states[chat.sourceId] && !["differs", "collision"].includes(states(chat)) && !(model.states[chat.sourceId].state === "unassigned" && model.filing.has(chat.sourceId))));
  return Object.freeze({ element, render, choices, searching: () => Boolean(model?.finder?.searching()), states: () => model.states, hasWork: () => model?.hasWork && !model.finder?.pending(), nothingNew, nothingText: () => ui("chatImport.select.nothingNew") });
}
