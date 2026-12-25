import { createHash } from "node:crypto";

// All export destinations receive only the expected artifact, and may
// commit only after this completes and the action is still authorised.
const fail = () => Object.assign(Error("MIRA_EXPORT_DENIED"), {code:"MIRA_EXPORT_DENIED"});

export async function copyVerified(source,consume,check) {
  const hash = createHash("sha256"),
    buffer = Buffer.alloc(65536);
  let offset = 0;
  while (offset < source.bytes) {
    check();
    const { bytesRead } = await source.handle.read(
      buffer,
      0,
      Math.min(buffer.length, source.bytes - offset),
      offset,
    );
    if (!bytesRead) throw fail();
    hash.update(buffer.subarray(0, bytesRead));
    await consume(buffer.subarray(0,bytesRead), offset);
    offset += bytesRead;
  }
  const tail = await source.handle.read(Buffer.alloc(1), 0, 1, offset);
  if (tail.bytesRead || hash.digest("hex") !== source.sha256) throw fail();
}
