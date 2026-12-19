import { terms } from "./chunks.mjs";
import { projectSearchToolDefinition } from "./tool-schema.mjs";

export { projectSearchToolDefinition as toolDefinition };

const vector = (value) => Array.isArray(value) && value.length === 384 &&
  value.every((number) => Number.isFinite(number));
const dot = (left, right) => left.reduce((sum, value, index) => sum + value * right[index], 0);
const limitOf = (value) => Number.isSafeInteger(value) && value >= 1 && value <= 20 ? value : 8;

// The caller supplies only its already visibility-filtered, current chunks.
// This function never resolves a project/source by a model-provided name.
export function scoreVisibleChunks({ query, queryEmbedding, chunks, limit } = {}) {
  if (typeof query !== "string" || !query.trim() || !vector(queryEmbedding) || !Array.isArray(chunks))
    throw new Error("MIRA_PROJECT_SEARCH_INVALID");
  const queryTerms = terms(query);
  if (!queryTerms.length || chunks.some((chunk) => !chunk || !Array.isArray(chunk.terms) || !vector(chunk.embedding)))
    throw new Error("MIRA_PROJECT_SEARCH_INVALID");
  if (!chunks.length) return Object.freeze([]);
  const documentFrequency = new Map();
  for (const chunk of chunks) for (const term of new Set(chunk.terms))
    documentFrequency.set(term, (documentFrequency.get(term) || 0) + 1);
  const averageLength = chunks.reduce((sum, chunk) => sum + chunk.terms.length, 0) / chunks.length || 1;
  const scored = chunks.map((chunk) => {
    const frequency = new Map();
    for (const term of chunk.terms) frequency.set(term, (frequency.get(term) || 0) + 1);
    let lexical = 0;
    for (const term of queryTerms) {
      const tf = frequency.get(term) || 0;
      if (!tf) continue;
      const df = documentFrequency.get(term) || 0;
      const idf = Math.log(1 + (chunks.length - df + .5) / (df + .5));
      lexical += idf * (tf * 2.2) / (tf + 1.2 * (.25 + .75 * chunk.terms.length / averageLength));
    }
    return { chunk, lexical, semantic: dot(queryEmbedding, chunk.embedding) };
  });
  const maximumLexical = Math.max(...scored.map((item) => item.lexical), .0001);
  return Object.freeze(scored.map((item) => Object.freeze({
    ...item,
    score: .65 * Math.max(0, item.semantic) + .35 * item.lexical / maximumLexical,
  })).filter((item) => item.score >= .15).sort((left, right) => right.score - left.score)
    .slice(0, limitOf(limit)).map(({ chunk, score, semantic, lexical }) => Object.freeze({
      source: chunk.source, location: chunk.location, text: chunk.text, score, semantic, lexical, origin: chunk.origin,
    })));
}
