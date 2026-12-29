// R06-C2: the shared sized JSON reader.  Returns the frozen {value,bytes}
// pair so the decoder can apply the per-action byte law after parsing;
// readJson stays a thin value-only wrapper for the existing callers.
export async function readSizedJson(req, hardLimit, invalid) {
  if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? ""))
    throw invalid(415);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > hardLimit) throw invalid(413);
    chunks.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw invalid(400);
  }
  return Object.freeze({ value, bytes: size });
}
