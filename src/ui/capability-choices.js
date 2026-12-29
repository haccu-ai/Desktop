import { buildStatus, buildChoice, buildDialog, buildDialogActions, buildDropdown, buildHeading, buildLineItemCard } from "./style-central.js";

const preferenceKey = "mira-helper-choices-v1", connectionKey = "mira-provider-changes-v1";
function preferences(storageKey) {
  try {
    const keys = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(keys)) return new Set(keys.filter(key => typeof key === "string").slice(-128));
  } catch { /* Browser storage may be disabled. */ }
  return new Set();
}
function remember(storageKey,set,keys,checked) {
  for (const key of keys) {
    if (checked) set.add(key); else set.delete(key);
  }
  try { localStorage.setItem(storageKey,JSON.stringify([...set].slice(-128))); } catch { /* session only */ }
}

export function capabilityChoices({ui,api,createRightPaneElement,createHouseSelect,features,current,refresh}) {
  const muted = preferences(preferenceKey), dismissed = new Set();
  const connections = preferences(connectionKey), reviewedChanges = new Map(), failed = new Set();
  let pending, dialog, writing;
  const copy = (key,values) => ui("roleManager." + key,values);
  function forget() {
    pending = null;
    document.removeEventListener("close",resume,true);
    writing?.abort();
    writing = null;
    dialog?.close();
    dialog = null;
  }
  function resume() {
    if (!pending || dialog || document.querySelector("dialog[open]")) return;
    const {snapshot,manual} = pending;
    pending = null;
    document.removeEventListener("close",resume,true);
    if (current() === snapshot.rows[0].primary.identity) show(snapshot,manual);
  }
  function offer(snapshot, manual = false) {
    const [proposal,...remaining] = [snapshot?.proposal,...(snapshot?.additionalProposals ?? [])]
      .filter(item=>item && (manual || (item.changed ? reviewedChanges.get(item.changed.profileId) !== item.key
        : !dismissed.has(item.key) && !muted.has(item.key))));
    if ((dialog?.open || writing) && dialog.dataset.version === proposal?.version) return;
    forget();
    if (!proposal) return;
    pending = {snapshot:{...snapshot,proposal,additionalProposals:remaining},manual};
    document.addEventListener("close",resume,true);
    resume();
  }
  function show(snapshot,manual) {
    const {proposal:{gaps,key,version,changed},revision} = snapshot;
    const {identity:modelIdentity,label:model} = snapshot.rows[0].primary;
    const missing = changed?.unverified?.join(", ");
    const title = copy(missing && !changed.models.length ? "confirmProvider" : changed ? "providerChanged" : "helperTitle");
    const view = buildDialog(changed ? {label:title,surface:"provider"} : {label:title,size:"large"});
    view.dataset.version = version;
    dialog = view;
    const body = document.createElement("section");
    body.className = "mira-dialog__body mira-stack";
    const heading = buildHeading("panel",{className:"mira-heading--strong"});
    heading.textContent = title;
    const intro = document.createElement("div");
    if (changed) {
      const models = changed.models.join(", "), address = changed.address;
      const earlier = missing && models ? copy("missingProviderAddress",{models:missing}) + " " : "";
      intro.textContent = earlier + (models ? copy("providerChangedBody",{models,address})
        : copy("confirmProviderBody",{models:missing,address}));
    }
    body.append(heading,intro);
    const inputs = new Map();
    const describe = () => {
      const names = gaps.map(({role}) => role === "image-understanding" ? copy("imageReading") : copy(features[role][0]).toLowerCase());
      const providers = gaps.map(({role,choices}) => {
        const choice = choices[inputs.get(role).select.selectedIndex] ?? choices[0];
        return choice.provider || (choice.label.includes(" — ") ? choice.label.split(" — ")[0] : choice.host);
      });
      const count = gaps.length === 1 ? "One" : "Many";
      intro.textContent = copy("helper"+count,{model,
        features:new Intl.ListFormat("en-GB",{type:"disjunction"}).format(names),
        providers:new Intl.ListFormat("en-GB").format([...new Set(providers)])});
      intro.append(" " + copy((snapshot.rows[0].primary.local ? "helperLocal" : "helperHosted")+count));
    };
    for (const {role,choices} of changed ? [] : gaps) {
      const label = document.createElement("span");
      label.textContent = copy(features[role][0]);
      const {heading:line,actions} = buildLineItemCard(createRightPaneElement,label);
      const options = choices.map(({label,id,host})=>[label + " (" + host + ")",id]);
      const picker = buildDropdown(createHouseSelect,{label:label.textContent,variant:"bounded",
        options});
      const hint = () => { picker.trigger.title = picker.select.selectedOptions[0]?.textContent || ""; };
      picker.select.addEventListener("change",hint); hint();
      const enabled = buildChoice({attributes:{"aria-label":label.textContent},flush:true});
      enabled.checked = true;
      enabled.addEventListener("change", () => { picker.select.disabled = picker.trigger.disabled = !enabled.checked; });
      picker.select.addEventListener("change",describe);
      inputs.set(role,{select:picker.select,get value(){return enabled.checked ? picker.select.value : "";}});
      actions.append(picker.control,enabled);
      body.append(line);
    }
    if (!changed) {
      describe();
      const warning = document.createElement("div");
      warning.className = "mira-status__help";
      warning.textContent = copy("usageWarning");
      body.append(warning);
    }
    const checks = document.createElement("div");
    checks.className = "mira-choice-list";
    const check = name => {
      const label = buildChoice({row:"option"});
      label.append(copy(name)); checks.append(label);
      return label.querySelector("input");
    };
    const silence = check("muteHelpers"), prefer = changed ? null : check("preferHelpers");
    let onlyHere;
    if (!changed) {
      silence.parentElement.classList.add("mira-choice-row--small");
      silence.parentElement.append(" " + copy("revisit"));
      if (snapshot.rows[0].primary.local) {
        const pair = document.createElement("div");
        pair.className = "mira-choice-list--inline";
        onlyHere = check("onlyHere");
        onlyHere.disabled = true;
        prefer.onchange = () => {
          onlyHere.disabled = !prefer.checked;
          if (!prefer.checked) onlyHere.checked = false;
        };
        pair.append(prefer.parentElement,onlyHere.parentElement);
        checks.append(pair);
      }
    }
    silence.checked = changed ? connections.has(changed.profileId) : muted.has(key);
    const automatic = changed && !changed.unverified && !manual && silence.checked && !failed.has(changed.profileId);
    const {row,cancel,confirm} = buildDialogActions(ui("common.cancel"),ui(changed ? "common.continue" : "common.ok"));
    if (changed) row.classList.add("mira-dialog-actions--end");
    else {
      row.classList.add("mira-dialog-actions--spread");
      const buttons = document.createElement("div");
      buttons.className = "mira-dialog__optional-actions";
      buttons.append(cancel,confirm);
      row.append(silence.parentElement,buttons);
    }
    const status = buildStatus({tone:"error",collapse:true});
    body.append(checks,status,row); view.append(body);
    const finish = accepted => {
      if (changed) {
        // A return to an earlier address is a new decision, not a replay.
        reviewedChanges.set(changed.profileId,key);
        if (accepted) {
          failed.delete(changed.profileId);
          if (!automatic) remember(connectionKey,connections,[changed.profileId],silence.checked);
        }
      } else if (accepted) {
        const skipped = [...inputs].filter(([,select])=>!select.value).map(([role])=>role);
        const remaining = snapshot.proposal.remainingKeys?.[skipped.join(",")];
        const reviewed = remaining ? [key,remaining] : [key];
        for (const item of reviewed) dismissed.add(item);
        remember(preferenceKey,muted,reviewed,silence.checked);
      } else dismissed.add(key);
      forget();
      if (!accepted && snapshot.additionalProposals.length) {
        const [proposal,...additionalProposals] = snapshot.additionalProposals;
        offer({...snapshot,proposal,additionalProposals},manual);
      }
    };
    cancel.onclick = () => finish(false);
    view.oncancel = event => { event.preventDefault(); if (!writing) finish(false); };
    view.onclose = () => {
      if (dialog === view) forget();
      view.remove();
    };
    async function submit() {
      if (writing || dialog !== view || current() !== modelIdentity) return;
      if (changed && (!gaps.length || gaps.some(gap=>!gap.choices[0]?.id))) return forget();
      const choices = Object.fromEntries(changed ? gaps.map(gap=>[gap.role,gap.choices[0].id]) :
        [...inputs].filter(([,select])=>select.value).map(([role,select])=>[role,select.value]));
      if (!Object.keys(choices).length) return finish(true);
      const controller = writing = new AbortController();
      const page = globalThis.__miraPlanningPage;
      const enabledControls = view.querySelectorAll("button:enabled,input:enabled,select:enabled");
      for (const control of enabledControls) control.disabled = true;
      let applied = false, stale = false;
      try {
        await api("/_runtime/roles/helpers",{method:"PUT",signal:controller.signal,headers:{"content-type":"application/json",
          "x-mira-incarnation":page.incarnationId,"x-mira-ui-revision":page.uiRevision},
          body:JSON.stringify({choices,modelIdentity,version,expectedRevision:revision,prefer:prefer?.checked ?? false,...(onlyHere?.checked ? {onlyHere:true} : {})})});
        applied = true;
      } catch (error) { stale = error?.code === "MIRA_ROLE_STALE"; }
      finally { if (writing === controller) writing = null; }
      if (controller.signal.aborted || view !== dialog) {
        if (applied) await globalThis.__miraMediaCapabilities?.invalidate();
        return;
      }
      if (!applied && changed) failed.add(changed.profileId);
      if (!applied && !stale && !automatic) {
        for (const control of enabledControls) control.disabled = false;
        status.textContent = ui("startup.saveFailure");
        confirm.focus();
        return;
      }
      if (applied) finish(true); else forget();
      if (applied) await globalThis.__miraMediaCapabilities?.invalidate();
      await refresh(!applied && manual);
    }
    if (automatic) return void submit();
    confirm.onclick = submit;
    document.body.append(view); view.showModal();
  }
  return {offer,forget};
}
