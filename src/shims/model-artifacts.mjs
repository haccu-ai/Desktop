import { runtime as runtimeTarget } from "../lib/runtime-target.mjs";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm, unlink } from "node:fs/promises";

const fail = (code, extra = {}) => Object.assign(new Error(code), { code, ...extra });
const assetError = (cause) =>
  cause?.code?.startsWith("MIRA_MODEL_ASSET_")
    ? cause
    : fail("MIRA_MODEL_ASSET_INTEGRITY", { cause });
const safeName = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value === value.normalize("NFKC") &&
  !/[\0/\\]/.test(value);
const hex = (value, length) =>
  typeof value === "string" && new RegExp(`^[0-9a-f]{${length}}$`).test(value);

function parseConfig(config) {
  if (
    !config ||
    typeof config !== "object" ||
    Array.isArray(config) ||
    Object.keys(config).join(",") !== "schema,assets" ||
    config.schema !== "mira-model-assets-v1" ||
    !Array.isArray(config.assets) ||
    config.assets.length !== 5
  )
    throw fail("MIRA_MODEL_ASSET_CONFIG_INVALID");
  const ids = new Set();
  return Object.freeze(
    config.assets.map((row) => {
      if (
        !row ||
        typeof row !== "object" ||
        Object.keys(row).join(",") !== "id,repository,revision,file,bytes,sha256,url" ||
        !safeName(row.id) ||
        !/^[-A-Za-z0-9]+\/[-A-Za-z0-9._]+$/.test(row.repository) ||
        !hex(row.revision, 40) ||
        !safeName(row.file) ||
        !Number.isSafeInteger(row.bytes) ||
        row.bytes < 1 ||
        !hex(row.sha256, 64) ||
        row.url !==
          `https://huggingface.co/${row.repository}/resolve/${row.revision}/${row.file}` ||
        ids.has(row.id) ||
        /-\d{5}-of-\d{5}\.gguf$/i.test(row.file)
      )
        throw fail("MIRA_MODEL_ASSET_CONFIG_INVALID");
      ids.add(row.id);
      return Object.freeze({ ...row });
    }),
  );
}

async function closeOrAggregate(primary, handle) {
  try {
    await handle?.close();
  } catch (cleanup) {
    if (primary) throw new AggregateError([primary, cleanup], primary.message);
    throw cleanup;
  }
  if (primary) throw primary;
}

async function verifyFile(path, row, signal) {
  let handle, primary;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.size !== BigInt(row.bytes)) throw fail("MIRA_MODEL_ASSET_INTEGRITY");
    const digest = createHash("sha256"),
      buffer = Buffer.alloc(65536);
    let offset = 0;
    while (offset < row.bytes) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, row.bytes - offset),
        offset,
      );
      if (!bytesRead) throw fail("MIRA_MODEL_ASSET_INTEGRITY");
      digest.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    if (digest.digest("hex") !== row.sha256) throw fail("MIRA_MODEL_ASSET_INTEGRITY");
  } catch (error) {
    primary = assetError(error);
    throw primary;
  } finally {
    if (handle) await closeOrAggregate(primary, handle);
  }
}

async function syncDirectory(path) {
  let handle, primary;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY);
    await handle.sync();
  } catch (error) {
    primary = assetError(error);
    throw primary;
  } finally {
    if (handle) await closeOrAggregate(primary, handle);
  }
}

export function createModelArtifacts({ cacheRoot, config, downloader, appProcess } = {}) {
  const rows = parseConfig(config);
  if (
    typeof cacheRoot !== "string" ||
    !cacheRoot ||
    !downloader ||
    downloader.component !== runtimeTarget.components.downloader ||
    typeof downloader.root !== "string" ||
    !downloader.root.startsWith("/") ||
    typeof appProcess?.runModelDownload !== "function"
  )
    throw fail("MIRA_MODEL_ASSET_CONFIG_INVALID");
  const root = resolve(cacheRoot),
    byId = new Map(rows.map((row) => [row.id, row])),
    active = new Map();
  let retiring = false,
    retainedDebt = null;
  async function assertRoot() {
    let entry;
    try {
      entry = await lstat(root);
    } catch (error) {
      if (error?.code === "ENOENT") return false;
      throw fail("MIRA_MODEL_ASSET_INTEGRITY", { cause: error });
    }
    if (
      !entry.isDirectory() ||
      entry.isSymbolicLink() ||
      entry.mode & 0o077 ||
      entry.uid !== process.getuid()
    )
      throw fail("MIRA_MODEL_ASSET_INTEGRITY");
    return true;
  }
  async function verify(row, signal, selected = join(root, row.sha256)) {
    let entry;
    try {
      entry = await lstat(selected);
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      throw fail("MIRA_MODEL_ASSET_INTEGRITY", { cause: error });
    }
    if (!entry.isDirectory()) throw fail("MIRA_MODEL_ASSET_INTEGRITY");
    let names;
    try {
      names = await readdir(selected);
    } catch (error) {
      throw fail("MIRA_MODEL_ASSET_INTEGRITY", { cause: error });
    }
    if (names.length !== 1 || names[0] !== row.file) throw fail("MIRA_MODEL_ASSET_INTEGRITY");
    await verifyFile(join(selected, row.file), row, signal);
    // Facts always carry the canonical final path: by the time an acquire
    // resolves, the file is (or races to being) at root/<sha>/<file>, never
    // at the transient scratch location.
    return factsFor(row, join(root, row.sha256, row.file));
  }
  // One stable facts object per admitted model identity: the resident
  // embedding-use owner compares the presented artifact by reference
  // identity over these immutable facts, which is the structural tuple law
  // (id/path/bytes/sha256) — the same cached file always presents the same
  // retained object, so a second use of the same resident model is never
  // rejected on a fresh-but-equal artifact reference.
  const verifiedFacts = new Map();
  const factsFor = (row, path) => {
    const key = `${row.id}\u0000${row.sha256}`;
    let known = verifiedFacts.get(key);
    if (!known) {
      known = Object.freeze({ id: row.id, path, bytes: row.bytes, sha256: row.sha256 });
      verifiedFacts.set(key, known);
    }
    return known;
  };
  async function removeSidecar(path) {
    try {
      await unlink(path);
    } catch (error) {
      if (error?.code !== "ENOENT") throw assetError(error);
    }
  }
  async function cleanScratch(scratch, primary) {
    try {
      // mkdtemp created this exact private directory.  Never hand an
      // arbitrary caller-controlled path to recursive removal.
      const current = await lstat(scratch.path);
      if (
        !current.isDirectory() ||
        current.isSymbolicLink() ||
        current.dev !== scratch.dev ||
        current.ino !== scratch.ino ||
        dirname(scratch.path) !== root ||
        !basename(scratch.path).startsWith(".mira-model-")
      )
        throw fail("MIRA_MODEL_ASSET_INTEGRITY");
      await rm(scratch.path, { recursive: true, force: false });
    } catch (cleanup) {
      const wrapped = assetError(cleanup);
      retainedDebt ??= wrapped;
      if (primary) throw new AggregateError([primary, wrapped], primary.message);
      throw wrapped;
    }
    if (primary) throw primary;
  }
  function acquire(id, { provision = false, signal } = {}) {
    const row = byId.get(id);
    if (!row) return Promise.reject(fail("MIRA_MODEL_ASSET_UNKNOWN"));
    if (retiring || signal?.aborted) return Promise.reject(fail("MIRA_MODEL_ASSET_RETIRED"));
    if (active.has(id)) return Promise.reject(fail("MIRA_MODEL_ASSET_BUSY"));
    const controller = new AbortController(),
      joined = AbortSignal.any([controller.signal, ...(signal ? [signal] : [])]);
    const operation = (async () => {
      let scratch,
        renamed = false,
        primary;
      try {
        const rootExists = await assertRoot();
        const cached = rootExists ? await verify(row, joined) : null;
        if (cached) return cached;
        if (!provision) throw fail("MIRA_MODEL_ASSET_MISSING");
        if (!rootExists) await mkdir(root, { recursive: true, mode: 0o700 });
        await assertRoot();
        joined.throwIfAborted();
        const scratchPath = await mkdtemp(join(root, ".mira-model-"));
        const scratchStat = await lstat(scratchPath);
        if (!scratchStat.isDirectory() || scratchStat.isSymbolicLink())
          throw fail("MIRA_MODEL_ASSET_INTEGRITY");
        scratch = Object.freeze({ path: scratchPath, dev: scratchStat.dev, ino: scratchStat.ino });
        const staged = join(scratch.path, row.sha256);
        await mkdir(staged, { mode: 0o700 });
        const outputPath = join(staged, row.file);
        await appProcess.runModelDownload(downloader, { url: row.url, outputPath, signal: joined });
        await removeSidecar(`${outputPath}.etag`);
        await removeSidecar(`${outputPath}.lock`);
        await removeSidecar(`${outputPath}.downloadInProgress`);
        await verify(row, joined, staged);
        let source;
        try {
          source = await open(outputPath, constants.O_RDONLY | constants.O_NOFOLLOW);
          await source.sync();
        } catch (error) {
          throw assetError(error);
        } finally {
          if (source) await closeOrAggregate(undefined, source);
        }
        if (retiring || joined.aborted) throw fail("MIRA_MODEL_ASSET_RETIRED");
        await syncDirectory(staged);
        try {
          await rename(staged, join(root, row.sha256));
          renamed = true;
        } catch (error) {
          if (!["EEXIST", "ENOTEMPTY"].includes(error?.code)) throw assetError(error);
          const winner = await verify(row, joined);
          if (!winner) throw fail("MIRA_MODEL_ASSET_INTEGRITY", { cause: error });
          return winner;
        }
        try {
          await syncDirectory(root);
        } catch (error) {
          throw fail("MIRA_MODEL_ASSET_COMMIT_UNCERTAIN", { committed: true, cause: error });
        }
        if (retiring || joined.aborted)
          throw fail("MIRA_MODEL_ASSET_COMMIT_UNCERTAIN", { committed: true });
        return await verify(row, joined);
      } catch (error) {
        primary = error;
        if (renamed && error.code !== "MIRA_MODEL_ASSET_COMMIT_UNCERTAIN")
          primary = fail("MIRA_MODEL_ASSET_COMMIT_UNCERTAIN", { committed: true, cause: error });
        throw primary;
      } finally {
        if (scratch) await cleanScratch(scratch, primary);
      }
    })();
    active.set(id, { controller, operation });
    return operation.finally(() => active.delete(id));
  }
  function readMetadata(id, { signal } = {}) {
    const row = byId.get(id);
    if (!row) return Promise.reject(fail("MIRA_MODEL_ASSET_UNKNOWN"));
    if (retiring || signal?.aborted) return Promise.reject(fail("MIRA_MODEL_ASSET_RETIRED"));
    if (active.has(id)) return Promise.reject(fail("MIRA_MODEL_ASSET_BUSY"));
    const controller = new AbortController();
    const operation = (async () => {
      if (retiring || signal?.aborted) throw fail("MIRA_MODEL_ASSET_RETIRED");
      const rootExists = await assertRoot();
      signal?.throwIfAborted();
      const cached = rootExists ? await verify(row, signal) : null;
      if (retiring || signal?.aborted) throw fail("MIRA_MODEL_ASSET_RETIRED");
      return Object.freeze({ id: row.id, bytes: row.bytes, sha256: row.sha256, cached: cached !== null });
    })();
    active.set(id, { controller, operation });
    return operation.finally(() => {
      if (active.get(id)?.controller === controller) active.delete(id);
    });
  }
  return Object.freeze({
    acquire,
    readMetadata,
    beginRetire() {
      retiring = true;
      for (const { controller } of active.values())
        controller.abort(fail("MIRA_MODEL_ASSET_RETIRED"));
    },
    async quiesce() {
      await Promise.allSettled([...active.values()].map(({ operation }) => operation));
      if (retainedDebt) throw retainedDebt;
    },
  });
}
