import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { basename } from "node:path";

const fail = (code = "MIRA_AUXILIARY_PROCESS_INVALID") => Object.assign(new Error(code), { code });
const roles = Object.freeze({
  embedding: ["model"],
  image: ["model", "projector"],
  asr: ["model", "projector"],
  "audio-conversion": ["input", "output"],
});
const inputKeys = ["role", "path", "bytes", "sha256", "handle", "assertCurrent", "release"];
const outputKeys = ["role", "path", "handle", "assertCurrent", "release"];
export const CP_BASIS_ARGS = Object.freeze([
  "--parallel",
  "1",
  "--batch-size",
  "2048",
  "--ubatch-size",
  "512",
  "--flash-attn",
  "auto",
  "--split-mode",
  "layer",
  "--main-gpu",
  "0",
]);

const exactKeys = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(",") === [...keys].sort().join(",");
const absolute = (value) =>
  typeof value === "string" && value.startsWith("/") && !value.includes("\0");
const digest = (tokens) => createHash("sha256").update(JSON.stringify(tokens)).digest("hex");

function validateFile(file, role) {
  const keys = role === "output" ? outputKeys : inputKeys;
  if (
    !Object.isFrozen(file) ||
    !exactKeys(file, keys) ||
    file.role !== role ||
    !absolute(file.path) ||
    !file.handle ||
    typeof file.assertCurrent !== "function" ||
    typeof file.release !== "function"
  )
    throw fail();
  if (
    role !== "output" &&
    (!Number.isSafeInteger(file.bytes) || file.bytes < 0 || !/^[0-9a-f]{64}$/.test(file.sha256))
  )
    throw fail();
}

export function isImageFitBasis(kind, tokens) {
  const [contextFlag, context, deviceFlag, devices, marginFlag, margin] = tokens;
  return kind === "image" && tokens.length === 6 && contextFlag === "--ctx-size" &&
    /^[1-9][0-9]*$/.test(context) && Number.isSafeInteger(Number(context)) &&
    deviceFlag === "--device" && typeof devices === "string" &&
    /^[A-Za-z][A-Za-z0-9_.:-]*(,[A-Za-z][A-Za-z0-9_.:-]*)*$/.test(devices) &&
    marginFlag === "--fit-target" && typeof margin === "string" &&
    /^[1-9][0-9]*$/.test(margin) && Number.isSafeInteger(Number(margin));
}

function validateBasis(kind, basis) {
  if (
    !exactKeys(basis, ["class", "tokens", "digest"]) ||
    basis.class !== kind ||
    !Object.isFrozen(basis) ||
    !Array.isArray(basis.tokens) ||
    !Object.isFrozen(basis.tokens) ||
    basis.digest !== digest(basis.tokens)
  )
    throw fail();
  const [flag, value] = basis.tokens;
  if (["embedding", "image", "asr"].includes(kind)) {
    if (
      (basis.tokens.length !== 2 && !isImageFitBasis(kind, basis.tokens)) ||
      flag !== "--ctx-size" ||
      !/^[1-9][0-9]*$/.test(value) ||
      !Number.isSafeInteger(Number(value))
    )
      throw fail();
  } else if (basis.tokens.length !== 2 || flag !== "-f" || !["matroska", "wav", "auto", "m4a"].includes(value))
    throw fail();
}

export function validateAuxiliarySpec(app, spec) {
  if (
    !Object.isFrozen(spec) ||
    !spec ||
    typeof spec !== "object" ||
    !Object.hasOwn(roles, spec.class) ||
    !exactKeys(spec.verifiedArtifact, ["path", "sha256"]) ||
    !Array.isArray(spec.ownedFiles) ||
    !Object.isFrozen(spec.ownedFiles)
  )
    throw fail();
  if (
    spec.verifiedArtifact !==
    (spec.class === "audio-conversion" ? app.ffmpegArtifact : app.llamaArtifact)
  )
    throw fail();
  validateBasis(spec.class, spec.argvBasis);
  if (spec.ownedFiles.length !== roles[spec.class].length) throw fail();
  for (let index = 0; index < roles[spec.class].length; index += 1)
    validateFile(spec.ownedFiles[index], roles[spec.class][index]);
  return spec;
}

const assertAllCurrent = (files, assertIncarnation) => {
  assertIncarnation();
  for (const file of files) file.assertCurrent();
};

export function prepareAuxiliaryLaunch(spec, { assertIncarnation = () => {} } = {}) {
  validateAuxiliarySpec(this, spec);
  assertAllCurrent(spec.ownedFiles, assertIncarnation);
  const context = spec.argvBasis.tokens[1];
  if (spec.class === "audio-conversion") {
    const [input, output] = spec.ownedFiles;
    return Object.freeze({
      payloadKind: "ffmpeg",
      argv: Object.freeze([
        "-nostdin",
        "-hide_banner",
        "-loglevel", "error",
        "-n",
        "-protocol_whitelist", "file",
        // Native interpretation, confined to the admitted audio containers.
        "-format_whitelist", context === "m4a" ? "mov" : "wav,matroska,webm,mp3",
        "-probesize", "16777216",
        "-analyzeduration", "5000000",
        "-max_alloc", "67108864",
        // Draft-only AAC/ALAC: never follow external tracks or absolute aliases.
        ...(context === "m4a"
          ? ["-f", "mov", "-enable_drefs", "0", "-use_absolute_path", "0", "-codec_whitelist", "aac,alac"]
          : context === "auto" ? [] : ["-f", context]),
        "-i",
        input.path,
        "-map",
        "0:a:0",
        "-vn",
        "-sn",
        "-dn",
        "-threads",
        "1",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        // Decode past the 120s acceptance limit: the output validator rejects
        // the sentinel, so an overlong recording cannot succeed truncated.
        "-t", "120.1",
        "-fs", "4000000",
        "-f",
        "wav",
        output.path,
      ]),
      files: spec.ownedFiles,
      output,
    });
  }
  const [model, projector] = spec.ownedFiles;
  const placement = spec.argvBasis.tokens.slice(2);
  const common = [
    "--host",
    "127.0.0.1",
    "--port",
    "0",
    "--no-agent",
    "--no-ui-mcp-proxy",
    "--jinja",
    "--offline",
    ...(placement.length ? [...placement, "--fit", "on", "--fit-ctx", context] : ["--device", "none", "--n-gpu-layers", "0"]),
    "--model",
    model.path,
    "--ctx-size",
    context,
  ];
  const argv =
    spec.class === "embedding"
      ? [...common, "--embedding", "--pooling", "mean", "--parallel", "1"]
      : [
          ...common,
          "--mmproj",
          projector.path,
          ...(placement.length ? [] : ["--no-mmproj-offload"]),
          "--cache-type-k",
          "q8_0",
          "--cache-type-v",
          "q8_0",
          ...CP_BASIS_ARGS,
        ];
  return Object.freeze({
    payloadKind: "llama",
    argv: Object.freeze(argv),
    files: spec.ownedFiles,
    context: Number(context),
  });
}

export const checkAuxiliaryCurrent = assertAllCurrent;

const outputDescriptorPath = (output) => {
  const leaf = basename(output?.path || "");
  if (
    !leaf ||
    leaf === "." ||
    leaf === ".." ||
    !Number.isSafeInteger(output?.handle?.fd) ||
    output.handle.fd < 0
  )
    throw fail("MIRA_AUXILIARY_OUTPUT_INVALID");
  return `/proc/self/fd/${output.handle.fd}/${leaf}`;
};

// FFmpeg receives an already-admitted path, while verification is rooted in the
// held parent descriptor.  The destination must still be absent at dispatch.
export async function assertAbsentOutput(output) {
  output?.assertCurrent?.();
  const path = outputDescriptorPath(output);
  try {
    await lstat(path);
    throw fail("MIRA_AUXILIARY_OUTPUT_INVALID");
  } catch (error) {
    if (error?.code !== "ENOENT")
      throw error?.code === "MIRA_AUXILIARY_OUTPUT_INVALID"
        ? error
        : fail("MIRA_AUXILIARY_OUTPUT_INVALID");
  }
  output.assertCurrent();
}

export async function validateWavOutput(output, fsOps = { open }) {
  const handle = await fsOps.open(
    outputDescriptorPath(output),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  let primary;
  try {
    output.assertCurrent();
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.size < 44n || stat.size > 4194304n)
      throw fail("MIRA_AUXILIARY_OUTPUT_INVALID");
    const bytes = Buffer.alloc(Number(stat.size));
    // A positional read may legally complete short without EOF: read the
    // complete retained descriptor with the same bounded offset loop the
    // other native input paths use; a zero-byte read below the declared size
    // means the file changed and the output is invalid.
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await handle.read(bytes, at, bytes.length - at, at);
      if (!bytesRead) throw fail("MIRA_AUXILIARY_OUTPUT_INVALID");
      at += bytesRead;
    }
    if (
      bytes.subarray(0, 4).toString() !== "RIFF" ||
      bytes.readUInt32LE(4) !== bytes.length - 8 ||
      bytes.subarray(8, 12).toString() !== "WAVE"
    )
      throw fail("MIRA_AUXILIARY_OUTPUT_INVALID");
    let offset = 12,
      format,
      data;
    while (offset + 8 <= bytes.length) {
      const id = bytes.subarray(offset, offset + 4).toString(),
        length = bytes.readUInt32LE(offset + 4);
      offset += 8;
      if (length > bytes.length - offset) throw fail("MIRA_AUXILIARY_OUTPUT_INVALID");
      const value = bytes.subarray(offset, offset + length);
      offset += length + (length & 1);
      if (offset > bytes.length) throw fail("MIRA_AUXILIARY_OUTPUT_INVALID");
      if (id === "fmt ") {
        if (format) throw fail("MIRA_AUXILIARY_OUTPUT_INVALID");
        format = value;
      }
      if (id === "data") {
        if (data) throw fail("MIRA_AUXILIARY_OUTPUT_INVALID");
        data = value;
      }
    }
    if (
      offset !== bytes.length ||
      !format ||
      !data ||
      format.length < 16 ||
      format.readUInt16LE(0) !== 1 ||
      format.readUInt16LE(2) !== 1 ||
      format.readUInt32LE(4) !== 16000 ||
      format.readUInt16LE(12) !== 2 ||
      format.readUInt16LE(14) !== 16 ||
      format.readUInt32LE(8) !== 32000 ||
      !data.length ||
      data.length % 2 ||
      data.length / 32000 > 120
    )
      throw fail("MIRA_AUXILIARY_OUTPUT_INVALID");
    output.assertCurrent();
    return Object.freeze({
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  } catch (error) {
    primary = error;
    throw error;
  } finally {
    try {
      await handle.close();
    } catch (error) {
      throw Object.assign(
        new AggregateError(
          primary ? [primary, error] : [error],
          "MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT",
        ),
        { code: "MIRA_AUXILIARY_PROCESS_CLEANUP_DEBT" },
      );
    }
  }
}
