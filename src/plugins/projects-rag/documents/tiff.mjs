// Shared rasterizer: validate every selected IFD before decoding any pixels.
// The reader selects one frame; OCR owns its independent multi-page limit.
const fail = code => { throw Object.assign(new Error(code), { code }); };
export function tiffFrames(arrayBuffer, UTIF, PNG, limit) {
  const frames = UTIF.decode(arrayBuffer);
  if (!frames.length) fail("DOCUMENT_INPUT_INVALID");
  const selected = frames.slice(0, limit);
  for (const frame of selected) {
    const width = Array.isArray(frame?.t256) && frame.t256[0];
    const height = Array.isArray(frame?.t257) && frame.t257[0];
    if (!Number.isInteger(width) || !Number.isInteger(height) ||
        width <= 0 || height <= 0 || width * height > 40_000_000) fail("DOCUMENT_LIMIT_EXCEEDED");
  }
  return {
    totalPages: frames.length, upper: selected.length,
    png(page, preflight) {
      const frame = selected[page];
      const width = frame.t256[0], height = frame.t257[0];
      preflight?.(frame);
      UTIF.decodeImage(arrayBuffer, frame);
      const data = UTIF.toRGBA8(frame);
      if (data.byteLength !== width * height * 4) fail("DOCUMENT_INPUT_INVALID");
      return PNG.sync.write({ width, height, data: Buffer.from(data) });
    }
  };
}
