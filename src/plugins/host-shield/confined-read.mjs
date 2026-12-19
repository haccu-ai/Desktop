import { createReadToolDefinition, DEFAULT_MAX_BYTES } from "@earendil-works/pi-coding-agent";

export const HOST_READ_MAXIMUM_BYTES = 4 * 1024 * 1024;
const invalid = () => Object.assign(new Error("MIRA_HOST_READ_INVALID"), {code:"MIRA_HOST_READ_INVALID",status:403});

// The location-policy owner transfers one already admitted/opened descriptor.
// Its current assertion retains scope/epoch checks; a pathname is never authority.
export async function readConfinedFile(claim, maximumBytes = 1024 * 1024, { offset, limit } = {}) {
  const handle=claim?.handle;
  if(typeof handle?.close!=="function") throw invalid();
  let primary;
  try {
    if(typeof claim.assertCurrent!=="function" || !(claim.signal instanceof AbortSignal) ||
      claim.kind!=="read" || typeof claim.path!=="string" ||
      typeof claim.identity?.dev!=="bigint" || typeof claim.identity?.ino!=="bigint" ||
      !Number.isSafeInteger(maximumBytes) || maximumBytes<1 || maximumBytes>HOST_READ_MAXIMUM_BYTES) throw invalid();
    if ([offset, limit].some(n => n !== undefined && (!Number.isSafeInteger(n) || n < 1))) throw invalid();
    const current=()=>{claim.signal.throwIfAborted();claim.assertCurrent();};
    current();const stat=await handle.stat({bigint:true});current();
    if(!stat.isFile() || stat.dev!==claim.identity.dev || stat.ino!==claim.identity.ino) throw invalid();
    if (offset !== undefined || limit !== undefined) {
      const result = await readPiRange(handle, stat.size, current, offset, limit, maximumBytes);
      current();
      const final = await handle.stat({bigint:true});
      current();
      if (!final.isFile() || final.dev !== stat.dev || final.ino !== stat.ino) throw invalid();
      return Object.freeze({...result, path:claim.path});
    }
    const length=Number(stat.size<BigInt(maximumBytes)?stat.size:BigInt(maximumBytes));
    const buffer=Buffer.alloc(length);let position=0;
    while(position<length) {
      current();const {bytesRead}=await handle.read(buffer,position,length-position,position);current();
      if(!Number.isSafeInteger(bytesRead) || bytesRead<0 || bytesRead>length-position) throw invalid();
      if(bytesRead===0) break;
      position+=bytesRead;
    }
    const final=await handle.stat({bigint:true});current();
    if(!final.isFile() || final.dev!==stat.dev || final.ino!==stat.ino) throw invalid();
    return Object.freeze({text:buffer.subarray(0,position).toString("utf8"),path:claim.path,
      truncated:stat.size>BigInt(position) || final.size>BigInt(position)});
  } catch(error) {primary=error;throw error;}
  finally {
    try {await handle.close();}
    catch(cleanup) {
      // Physical settlement is uncertain. Preserve every failure and let the
      // Host effect owner retain the lease rather than report a false release.
      throw Object.assign(new AggregateError(primary ? [primary,cleanup] : [cleanup],
        "MIRA_HOST_READ_CLEANUP_FAILED", {cause:primary ?? cleanup}),
        {code:"MIRA_HOST_READ_CLEANUP_FAILED"});
    }
  }
}

async function readPiRange(handle, size, current, offset, limit, byteLimit) {
  // Pi resolves its input path before invoking ReadOperations. Use only a
  // fixed, harmless root alias; neither Pi nor these operations reopens a user path.
  const alias = "/";
  const authorize = path => { if (path !== alias) throw invalid(); current(); };
  const reader = createReadToolDefinition(alias, {operations:{
    access: async path => authorize(path),
    readFile: async () => { throw invalid(); }, // Never fall back to a pathname or whole-file buffer.
    async *createReadStream(path, {signal} = {}) {
      authorize(path);
      for (let cursor = 0; BigInt(cursor) < size;) {
        // Pi stops consuming when its own signal aborts; stop reading too.
        signal?.throwIfAborted();
        current();
        const length = Number(size - BigInt(cursor) < 65536n ? size - BigInt(cursor) : 65536n);
        const chunk = Buffer.alloc(length);
        const {bytesRead} = await handle.read(chunk, 0, length, cursor);
        current();
        if (!Number.isSafeInteger(bytesRead) || bytesRead < 0 || bytesRead > length) throw invalid();
        if (bytesRead === 0) break;
        cursor += bytesRead;
        yield chunk.subarray(0, bytesRead);
      }
    },
  }});
  // The claim checks abort on every read. Do not let Pi's eager abort promise
  // settle before the descriptor's pending read has finished and been joined.
  let result;
  try { result = await reader.execute("host_read", {path:alias, offset, limit}); }
  catch (error) {
    current();
    // Only the pinned vendor's numeric range diagnostic is safe to expose.
    if (error instanceof Error && /^Offset \d+ is beyond end of file \(\d+ lines total\)$/.test(error.message))
      throw Object.assign(new Error(error.message, {cause:error}), {
        code:"HOST_READ_RANGE_OUTSIDE", publicRangeMessage:error.message,
      });
    throw error;
  }
  const truncation = result.details?.truncation;
  // Pi's oversized-line diagnostic recommends a shell command using its path.
  // Suppress that command: the alias is not the admitted filename.
  const text = truncation?.firstLineExceedsLimit
    ? `[Requested line exceeds Pi's ${DEFAULT_MAX_BYTES} byte read limit.]`
    : result.structuredContent;
  if (typeof text !== "string") throw invalid();
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length > byteLimit) {
    // Do not publish a misleading partial continuation notice or partial line.
    // The caller can retry the same range with a larger byte allowance.
    throw Object.assign(new Error("Requested range exceeds maxBytes. Increase maxBytes or request fewer lines."), {code:"HOST_READ_RANGE_BYTES"});
  }
  return {text, truncated:truncation?.truncated === true};
}
