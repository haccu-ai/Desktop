export const ARCHIVE_LIMITS = Object.freeze({ entries: 2_000, bytes: 512 * 1024 * 1024, nameBytes: 512 });

export function archiveSafePart(value, fallback = "item") {
  const clean = String(value || "").normalize("NFKC").replace(/[\\/<>:"|?*\0-\x1f\x7f]+/g, "-").replace(/^\.+$|^\s+|[ .]+$/g, "").slice(0, 160).replace(/[ .]+$/g, "");
  return clean || fallback;
}
export function safeArchivePath(value) {
  const rawParts = String(value || "").split(/[\\/]+/).filter(Boolean);
  if (rawParts.some((part) => part === "." || part === "..")) throw new Error("MIRA_ARCHIVE_PATH_INVALID");
  const name = rawParts.map((part) => archiveSafePart(part)).join("/");
  if (!name || Buffer.byteLength(name) > ARCHIVE_LIMITS.nameBytes) throw new Error("MIRA_ARCHIVE_PATH_INVALID");
  return name;
}
const uniqueName = (name, used, names) => {
  const key = (value) => value.toLocaleLowerCase("en-US");
  const admitted = (candidate) => {
    // Exact (case-insensitive) duplicates are renamed above; a file/directory
    // path-prefix collision is structural: one entry cannot be a path
    // component ancestor of another.
    for (const existing of names) if (existing !== candidate && (candidate.startsWith(`${existing}/`) || existing.startsWith(`${candidate}/`))) throw new Error("MIRA_ARCHIVE_NAME_COLLISION");
    used.add(key(candidate)); names.add(candidate);
  };
  if (!used.has(key(name))) { admitted(name); return name; }
  const slash = name.lastIndexOf("/"), directory = slash >= 0 ? name.slice(0, slash + 1) : "", leaf = slash >= 0 ? name.slice(slash + 1) : name;
  const dot = leaf.lastIndexOf("."), stem = dot > 0 ? leaf.slice(0, dot) : leaf, extension = dot > 0 ? leaf.slice(dot) : "";
  for (let index = 2; index <= 10000; index += 1) { const candidate = `${directory}${stem}-${index}${extension}`; if (Buffer.byteLength(candidate) <= ARCHIVE_LIMITS.nameBytes && !used.has(key(candidate))) { admitted(candidate); return candidate; } }
  throw new Error("MIRA_ARCHIVE_NAME_COLLISION");
};
const normalizedEntries = (entries, limits) => {
  if (!Array.isArray(entries) || !entries.length || entries.length > limits.entries) throw new Error("MIRA_ARCHIVE_SELECTION_INVALID");
  const used = new Set(), names = new Set(); let total = 0;
  return entries.map((entry) => { if (!entry || typeof entry.name !== "string") throw new Error("MIRA_ARCHIVE_SELECTION_INVALID"); const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data || ""); total += data.length; if (total > limits.bytes) throw new Error("MIRA_ARCHIVE_TOO_LARGE"); return { name: uniqueName(safeArchivePath(entry.name), used, names), data }; });
};

// JSZip/tar-stream/zlib are injected from the verified Documents payload; no
// archive dependency is resolved from ambient cwd or a new package graph.
export function createArchiveFormat({ JSZip, tar, zlib } = {}) {
  if (typeof JSZip !== "function" || !tar || typeof tar.pack !== "function" || !zlib || typeof zlib.createGzip !== "function" || !zlib.constants) throw new Error("MIRA_ARCHIVE_DEPENDENCY_INVALID");
  // One settlement covers entry writes, gzip output and finalize: the first
  // failure destroys both streams, their settlement is awaited implicitly by
  // the destruction, and the original error rejects the single Promise.  The
  // accumulated compressed output is bounded to the selected 512MiB + 16MiB
  // ceiling; a later oversized chunk never buffers past the guard.
  const tarGzip = (entries, limits) => new Promise((resolve, reject) => {
    const pack = tar.pack();
    const output = pack.pipe(zlib.createGzip({ level: zlib.constants.Z_BEST_SPEED, mtime: 0 }));
    const chunks = [];
    let size = 0, settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      try { pack.destroy(error); } catch { /* already destroyed */ }
      try { output.destroy(error); } catch { /* already destroyed */ }
      reject(error);
    };
    output.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limits.bytes + 16 * 1024 * 1024) fail(Object.assign(new Error("MIRA_ARCHIVE_TOO_LARGE"), { code: "MIRA_ARCHIVE_TOO_LARGE" }));
      else chunks.push(chunk);
    });
    output.on("end", () => { if (!settled) { settled = true; resolve(Buffer.concat(chunks, size)); } });
    output.on("error", (error) => fail(error));
    pack.on("error", (error) => fail(error));
    (async () => {
      for (const entry of entries) {
        if (settled) return;
        await new Promise((resolveEntry, rejectEntry) => pack.entry({ name: entry.name, size: entry.data.length, mode: 0o644, mtime: new Date(0) }, entry.data, (error) => (error ? rejectEntry(error) : resolveEntry())));
      }
      if (!settled) pack.finalize();
    })().catch((error) => fail(error));
  });
  return Object.freeze({
    async buildSelectiveArchive({ format, entries, limits = ARCHIVE_LIMITS } = {}) {
      if (!new Set(["zip", "tar.gz"]).has(format)) throw new Error("MIRA_ARCHIVE_FORMAT_INVALID"); const normalized = normalizedEntries(entries, limits);
      if (format === "tar.gz") return tarGzip(normalized, limits);
      const zip = new JSZip(); for (const entry of normalized) zip.file(entry.name, entry.data, { date: new Date("1980-01-01T00:00:00Z"), unixPermissions: 0o644 });
      const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 3 }, platform: "UNIX" });
      if (bytes.byteLength > limits.bytes + 16 * 1024 * 1024) throw new Error("MIRA_ARCHIVE_TOO_LARGE");
      return bytes;
    },
  });
}
