import { gzipSync } from "node:zlib";
const fail = code => Object.assign(new Error(code),{code});
// Also used by the chat import's own Windows requests (import-desktop.mjs).
export const encodedRequest = (script, request) => {
  if (typeof script !== "string" || !script.length) throw fail("MIRA_NATIVE_DIALOG_INVALID");
  const requestBytes = Buffer.from(JSON.stringify(request), "utf8").toString("base64");
  // Suppress PowerShell module-import progress before the decoder autoloads
  // ConvertFrom-Json. The supervisor preserves both native output streams.
  const source = "$ProgressPreference = 'SilentlyContinue'; $miraRequest = ConvertFrom-Json -InputObject " +
    `([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${requestBytes}')));${script}`;
  // Keep the packaged helper within the supervisor command budget. The request
  // remains JSON data, separate from the compressed, trusted script.
  const packed = Buffer.byteLength(source, "utf16le") > 18432
    ? source.slice(0, -script.length) +
      "$stream = [IO.MemoryStream]::new([Convert]::FromBase64String('" +
      gzipSync(Buffer.from(script)).toString("base64") +
      "'));$gzip = [IO.Compression.GZipStream]::new($stream,[IO.Compression.CompressionMode]::Decompress);" +
      "& ([ScriptBlock]::Create([IO.StreamReader]::new($gzip).ReadToEnd()))"
    : source;
  const encoded = Buffer.from(packed, "utf16le").toString("base64");
  if (!encoded || encoded.length > 24576) throw fail("MIRA_NATIVE_DIALOG_INVALID");
  return encoded;
};
export const decodeNativeResult = (bytes, operationId, mode) => {
  let value;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw fail("MIRA_NATIVE_DIALOG_INVALID");
  }
  const keys =
    mode === "ui"
      ? ["version", "operationId", "status", "path", "code"]
      : ["version", "operationId", "status", "code"];
  if (
    !value ||
    Object.keys(value).sort().join(",") !== [...keys].sort().join(",") ||
    value.version !== 1 ||
    value.operationId !== operationId ||
    value.code !== null
  )
    throw fail("MIRA_NATIVE_DIALOG_INVALID");
  if (
    mode === "ui" &&
    ![
      ["selected", true],
      ["cancelled", false],
    ].some(
      ([status, selected]) =>
        value.status === status &&
        (selected
          ? typeof value.path === "string" && /^[A-Za-z]:[\\/]/.test(value.path)
          : value.path === null),
    )
  )
    throw fail("MIRA_NATIVE_DIALOG_INVALID");
  if (mode === "desktop" && !["handed-off", "cancelled"].includes(value.status))
    throw fail("MIRA_NATIVE_DIALOG_INVALID");
  return Object.freeze(value);
};
