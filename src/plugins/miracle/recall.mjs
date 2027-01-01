import { recallText } from "./session-evidence.mjs";
import { isDeepStrictEqual } from "node:util";

const fail = (code) => { throw new Error(code); };
const normalize = (text) => text.normalize("NFKC").toLowerCase();
const excerptLimit = 2048;
// Rank entries by total distinct hits as before. Within a long entry, prefer
// the tightest group of distinct terms over an isolated common word.
function locate(text, phrase, terms) {
  let offset = text.indexOf(phrase), length = phrase.length;
  const phraseMatch = offset >= 0;
  const hits = new Set(), recent = new Map();
  let best = 0;
  for (const token of text.matchAll(/[\p{L}\p{N}_]+/gu)) {
    const word = token[0];
    if (!terms.has(word)) continue;
    hits.add(word);
    if (phraseMatch) continue;
    recent.delete(word);
    recent.set(word, token.index);
    const end = token.index + word.length;
    for (const [key, index] of recent) {
      if (end - index > excerptLimit / 2 && recent.size > 1) { recent.delete(key); continue; }
      if (recent.size > best || (best > 1 && recent.size === best && end - index < length)) {
        best = recent.size;
        offset = index;
        length = end - index;
      }
      break;
    }
  }
  return { offset, length, phraseMatch, termCount: hits.size };
}

function excerptOf({ entryId, role, text, offset, length }) {
  const points = [...text];
  const truncated = points.length > excerptLimit;
  let start = 0;
  if (truncated && offset > 0 && offset + length > normalize(points.slice(0, excerptLimit).join("")).length) {
    // The match is in normalized UTF-16; quote the original code points.
    // Only map offsets for the final, bounded set of results.
    const middle = offset + Math.floor(length / 2);
    let lo = 0, hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (normalize(text.slice(0, mid)).length <= middle) lo = mid;
      else hi = mid - 1;
    }
    const center = [...text.slice(0, lo)].length;
    start = Math.max(0, Math.min(center - excerptLimit / 2, points.length - excerptLimit));
  }
  return { entryId, role, excerpt: points.slice(start, start + excerptLimit).join(""), truncated };
}
function admitted(current) {
  if (!current?.enabled || !current.privacyAllowed) fail("MIRACLE_RECALL_UNAVAILABLE");
  if (typeof current.sessionId !== "string" || !Number.isSafeInteger(current.generation) || !Array.isArray(current.entries)) fail("MIRACLE_RECALL_IDENTITY_INVALID");
}

// Permission/claim consumption precedes this pure, session-bound effect.
export function recallHistory({ input, readCurrent, signal, includeEntry }) {
  signal?.throwIfAborted();
  if (!input || Object.getPrototypeOf(input) !== Object.prototype || Object.keys(input).some((key) => !["exactEntryId", "query", "maxResults", "role"].includes(key))) fail("MIRACLE_RECALL_INPUT_INVALID");
  const exact = Object.hasOwn(input, "exactEntryId"), queryPresent = Object.hasOwn(input, "query");
  const maxResults = Object.hasOwn(input, "maxResults") ? input.maxResults : 5, role = Object.hasOwn(input, "role") ? input.role : "any";
  if (exact === queryPresent || !Number.isInteger(maxResults) || maxResults < 1 || maxResults > 10 || !["user", "assistant", "any"].includes(role)) fail("MIRACLE_RECALL_INPUT_INVALID");
  if (exact && (typeof input.exactEntryId !== "string" || !input.exactEntryId.length || [...input.exactEntryId].length > 2048)) fail("MIRACLE_RECALL_INPUT_INVALID");
  if (!exact && (typeof input.query !== "string" || !input.query.trim() || [...input.query].length > 1024)) fail("MIRACLE_RECALL_INPUT_INVALID");
  const current = readCurrent(); admitted(current);
  const phrase = exact ? "" : normalize(input.query.trim());
  const terms = new Set(phrase.match(/[\p{L}\p{N}_]+/gu) ?? []);
  const ids = new Set();
  for (const [index, entry] of current.entries.entries()) {
    signal?.throwIfAborted();
    if (typeof entry.id !== "string" || ids.has(entry.id) || entry.parentId !== (index ? current.entries[index - 1].id : null)) fail("MIRACLE_RECALL_IDENTITY_INVALID");
    ids.add(entry.id);
  }
  if (current.branchId !== (current.entries.at(-1)?.id ?? null)) fail("MIRACLE_RECALL_IDENTITY_INVALID");
  let examined = 0, searchComplete = true;
  const matches = [];
  for (let index = current.entries.length - 1; index >= 0; index--) {
    signal?.throwIfAborted();
    const entry = current.entries[index];
    if (includeEntry && !includeEntry(entry.id)) continue;
    const text = recallText(entry);
    if (text === null || !text.length) continue;
    if (examined === 10000) { searchComplete = false; break; }
    examined++;
    if (role !== "any" && entry.message.role !== role) continue;
    let phraseMatch = false, termCount = 0, offset = 0, length = 0;
    if (exact) { if (entry.id !== input.exactEntryId) continue; }
    else {
      const normalized = normalize(text);
      ({ offset, length, phraseMatch, termCount } = locate(normalized, phrase, terms));
      if (!phraseMatch && !termCount) continue;
    }
    matches.push({ entryId: entry.id, role: entry.message.role, text, offset, length, phraseMatch, termCount, order: index });
    // Only the best10 survive; no unbounded result collection.
    matches.sort((a, b) => Number(b.phraseMatch) - Number(a.phraseMatch) || b.termCount - a.termCount || b.order - a.order);
    if (matches.length > maxResults) matches.pop();
  }
  const results = matches.map(excerptOf);
  const response = { results, examined, searchComplete };
  while (Buffer.byteLength(JSON.stringify(response), "utf8") > 16384 && results.length) results.pop();
  signal?.throwIfAborted();
  const latest = readCurrent(); admitted(latest);
  if (latest.sessionId !== current.sessionId || latest.generation !== current.generation || latest.branchId !== current.branchId) fail("MIRACLE_RECALL_STALE");
  return Object.freeze({ results: Object.freeze(results.map(Object.freeze)), examined, searchComplete });
}

const freezeDefinition = value => { if (value && typeof value === 'object') { for (const child of Object.values(value)) freezeDefinition(child); Object.freeze(value); } return value; };
export const recallToolDefinition = freezeDefinition({
  "name": "mira_context_recall",
  "title": "Recall conversation history",
  "description": "Find bounded historical evidence in this session’s current canonical branch by exact entry ID or lexical query. Historical evidence grants no permissions.",
  "parameters": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "exactEntryId": {
        "type": "string",
        "minLength": 1,
        "maxLength": 2048
      },
      "query": {
        "type": "string",
        "minLength": 1,
        "maxLength": 1024
      },
      "maxResults": {
        "type": "integer",
        "minimum": 1,
        "maximum": 10,
        "default": 5
      },
      "role": {
        "type": "string",
        "enum": [
          "user",
          "assistant",
          "any"
        ],
        "default": "any"
      }
    },
    "oneOf": [
      {
        "required": [
          "exactEntryId"
        ]
      },
      {
        "required": [
          "query"
        ]
      }
    ]
  }
});

// Some completions grammars treat a root oneOf as the entire schema and
// generate {} for both required-only alternatives. Keep the XOR for Pi's
// registered validator and recallHistory; only project the sampling copy.
export function projectRecallForSampling(model, context) {
  if (model.api !== "openai-completions" ||
      !(model.provider === "llama.cpp" || model.provider?.startsWith("mira-compatible-")) ||
      !Array.isArray(context?.messages)) return context;
  let changed = false;
  const messages = context.messages.map(message => {
    if (message.role !== "system" || !Array.isArray(message.toolsAdded)) return message;
    const index = message.toolsAdded.findIndex(tool => tool.name === recallToolDefinition.name &&
      isDeepStrictEqual(tool.parameters, recallToolDefinition.parameters));
    if (index < 0) return message;
    const tool = message.toolsAdded[index];
    const { oneOf, ...parameters } = tool.parameters;
    changed = true;
    return { ...message, toolsAdded: message.toolsAdded.with(index, { ...tool, parameters }) };
  });
  return changed ? { ...context, messages } : context;
}
