import { BlockList, isIP } from "node:net";
import { createHash } from "node:crypto";
import { decodeTargetIdentity } from "../../lib/model-target-identity.mjs";

const local = new BlockList();
for (const [network,bits] of [["127.0.0.0",8],["10.0.0.0",8],["172.16.0.0",12],["192.168.0.0",16]])
  local.addSubnet(network,bits);
local.addAddress("::1","ipv6");
local.addSubnet("fc00::",7,"ipv6");

// No DNS lookup. This is ordering, never a trust decision.
function destination(profile, fixed) {
  if (fixed) return {rank:["openai-chatgpt","openai-codex"].includes(profile.id) ? -1 : 2, host:profile.name ?? profile.id};
  let url;
  try { url = new URL(profile.baseUrl); } catch { return; }
  const ip = url.hostname.replace(/^\[|\]$/g,"");
  const nearby = ip === "localhost" || (isIP(ip) && local.check(ip,isIP(ip) === 6 ? "ipv6" : "ipv4"));
  return {rank:nearby ? 0 : 1, host:url.host};
}

const digest = values => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const byChoice = (a,b) => a.rank - b.rank || a.label.localeCompare(b.label,"en") || a.id.localeCompare(b.id);

// Keep all sources reachable. Give each eligible connection one
// place before taking a second model from it, within its priority tier.
function shortlist(choices) {
  const result = [], seen = new Set();
  for (const rank of [-1,0,1,2]) {
    const rest = [];
    for (const choice of choices) {
      if (choice.rank !== rank) continue;
      if (seen.has(choice.profileId)) rest.push(choice);
      else { result.push(choice); seen.add(choice.profileId); }
    }
    result.push(...rest);
  }
  return result;
}

export function helperCandidates(projection, roleId, options) {
  const accounts = new Map();
  for (const fixed of [false,true]) {
    for (const profile of (fixed ? projection.fixed : projection.compatible) ?? []) {
      if (profile.available !== true || (!profile.auth?.configured && (fixed || profile.authMode !== "none"))) continue;
      const dest = destination(profile, fixed);
      if (dest) accounts.set(profile.id,{...dest,profile});
    }
  }
  const unique = new Map();
  for (const option of options) {
    const profileId = option.binding.credentialProfileId ?? decodeTargetIdentity(option.binding.identity)?.p;
    const account = accounts.get(profileId);
    if (!account || unique.has(option.id)) continue;
    const {profile, rank, host} = account;
    const scope = digest([roleId, profileId, profile.baseUrl, option.binding]);
    unique.set(option.id,{...option,profileId,revision:profile.revision,rank,host,scope});
  }
  return shortlist([...unique.values()].sort(byChoice));
}

// Restore the same provider/model pair only. Re-authorizing an endpoint
// must neither switch models nor promote session choices to permanent ones.
export function destinationChanged(saved,next) {
  if (!saved || !next?.account || next.account === saved.account) return false;
  return saved.kind === "connected" ? saved.identity === next.identity :
    !!saved.credentialProfileId && saved.credentialProfileId === next.credentialProfileId &&
      saved.imageProviderId === next.imageProviderId && saved.imageModelId === next.imageModelId;
}

export function reviews(primary,projection,captured,groups,available) {
  const result = [];
  const describe = (choices,changed) => {
    const proposal = describeGaps(primary,choices,captured.revision,projection.review,changed);
    if (proposal) result.push({proposal,groups:choices});
  };
  for (const profile of projection.compatible ?? []) {
    if (!profile.account || !profile.available) continue;
    const affected = new Map(), models = new Set();
    const unverified = new Set();
    for (const [role,options] of available) {
      const saved = captured.bindings[role];
      if (!saved || saved.account === profile.account) continue;
      const target = decodeTargetIdentity(saved.identity);
      if ((target?.p ?? saved.credentialProfileId) !== profile.id) continue;
      const match = options.find(({binding})=>binding.account === profile.account && destinationChanged(saved,binding));
      if (!match) continue;
      const choices = helperCandidates(projection,role,[match]);
      if (choices.length) {
        affected.set(role,choices);
        (saved.account ? models : unverified).add(target?.m ?? saved.imageModelId);
      }
    }
    if (affected.size) describe(affected,{profileId:profile.id,address:profile.baseUrl,models:[...models],
      ...(unverified.size ? {unverified:[...unverified]} : {})});
  }
  describe(groups);
  return result;
}

export function describeGaps(primary, groups, revision, review, changed) {
  if (!primary?.identity || !groups.size) return;
  const gaps = Array.from(groups, ([role,options])=>({role,choices:options.map(({id,label,rank,host,scope})=>
    ({id,label,host,scope,external:rank !== 0}))}));
  // At most three roles: carry Skip across a partial acceptance, but never
  // dismiss a replacement provider, destination or newly available choice.
  // Suppression names the actual destinations and models, not volatile
  // revisions, labels, catalogue order or one-use selection IDs.
  const keyFor = rows => digest([primary.identity,rows.map(({role,choices})=>
    [role,choices.map(choice=>choice.scope ?? choice.id).sort()])]);
  const remainingKeys = {};
  for (let mask=1;mask < (1 << gaps.length)-1;mask++) {
    const rest = gaps.filter((_,i)=>mask & (1 << i));
    remainingKeys[rest.map(item=>item.role).join(",")] = keyFor(rest);
  }
  const key = changed ? digest([primary.identity,changed,[...groups.keys()]]) : keyFor(gaps);
  return {key, ...(changed ? {changed} : gaps.length>1 ? {remainingKeys} : {}),
    version:digest([primary.identity,gaps,revision,review,changed,
      [...groups.values()].map(options=>options.map(choice=>choice.revision))]), gaps};
}

const hex = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export function validGroup(body, ids) {
  const only = body && Object.hasOwn(body,"onlyHere");
  if (only && !(body.onlyHere === true && body.prefer && decodeTargetIdentity(body.modelIdentity)?.k === "l")) return false;
  return body && Object.keys(body).sort().join(",") === (only ? "choices,expectedRevision,modelIdentity,onlyHere,prefer,version" : "choices,expectedRevision,modelIdentity,prefer,version") && typeof body.prefer === "boolean" &&
    decodeTargetIdentity(body.modelIdentity) && hex(body.version) && Number.isSafeInteger(body.expectedRevision) &&
    body.expectedRevision >= 0 && body.choices && Object.getPrototypeOf(body.choices) === Object.prototype &&
    Object.keys(body.choices).length > 0 && Object.entries(body.choices).every(([role,id])=>ids.has(role) && hex(id));
}

// Validate the complete proposal, not just the selected IDs. A stale review
// cannot select a different account or override a newly available local path.
export async function holdChoices(body, inventory, acquireUse, assertCurrent) {
  const uses = new Map(), changes = {};
  const release = () => { for (const use of uses.values()) use.release(); };
  const stale = () => { throw Object.assign(new Error("MIRA_ROLE_STALE"), {code:"MIRA_ROLE_STALE"}); };
  try {
    const lookup = async () => {
      const {reviews,dto,groups} = await inventory();
      const found = (reviews ?? [{proposal:dto.proposal,groups}]).find(row=>row.proposal?.version === body.version);
      if (!found) stale();
      return found;
    };
    const {proposal,groups} = await lookup();
    if (proposal.changed && (body.prefer || groups.size !== Object.keys(body.choices).length)) stale();
    for (const [role,id] of Object.entries(body.choices)) {
      const choice = groups.get(role)?.find(option => option.id === id);
      if (!choice) stale();
      changes[role] = choice.binding;
      if (!uses.has(choice.profileId)) {
        uses.set(choice.profileId,await acquireUse(choice.profileId,choice.revision));
        assertCurrent();
      }
    }
    await lookup();
    assertCurrent();
    for (const use of uses.values()) use.assertCurrent();
    return {changes,release,renewal:!!proposal.changed};
  } catch (error) { release(); throw error; }
}

// Temporary selections are confined to this app run and chat model. Durable
// role writes never include the overlay, including unrelated settings saves.
export function temporaryHelpers() {
  const sessions = new Map();
  return {
    overlay(state, identity) {
      const bindings = sessions.get(identity);
      return {revision:state.revision,bindings:bindings ? {...state.bindings,...bindings} : state.bindings};
    },
    split(use,{prefer,modelIdentity}) {
      const saved = {}, session = {};
      for (const [role,binding] of Object.entries(use.changes)) {
        const persist = use.renewal ? !sessions.get(modelIdentity)?.[role] : prefer;
        (persist ? saved : session)[role] = binding;
      }
      return {saved,session};
    },
    changed(identity,role,next) {
      if (identity) return destinationChanged(sessions.get(identity)?.[role],next);
      // Older clients do not identify the reviewed chat model. Fail closed.
      return sessions.values().some(bindings => destinationChanged(bindings[role],next));
    },
    has: role => sessions.values().some(bindings => Object.hasOwn(bindings,role)),
    apply(identity,changes) {
      sessions.set(identity,{...sessions.get(identity),...changes});
    },
    remove(roles, only) {
      for (const [identity,bindings] of sessions) {
        if (only && identity !== only) continue;
        for (const role of roles) delete bindings[role];
        if (!Object.keys(bindings).length) sessions.delete(identity);
      }
    }
  };
}
