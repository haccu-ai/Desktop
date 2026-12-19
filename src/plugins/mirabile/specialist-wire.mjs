// Pure request/response helpers. The job owner supplies admitted immutable inputs.
// Vendor: pinned Pi 1.5 public openai-completions stream; llama-server /v1/audio/transcriptions.
const fail = (code) => { throw new Error(code); };
const nonempty = (value, code) => {
  if (typeof value !== "string" || !value.trim()) fail(code);
  return value;
};

export function imageContext({ text, imageBase64, mimeType, timestamp }) {
  nonempty(text, "SPECIALIST_IMAGE_TEXT_INVALID");
  nonempty(imageBase64, "SPECIALIST_IMAGE_BYTES_INVALID");
  if (typeof mimeType !== "string" || !/^image\/[a-z0-9.+-]+$/.test(mimeType)) {
    fail("SPECIALIST_IMAGE_FORMAT_UNSUPPORTED");
  }
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) fail("SPECIALIST_TIMESTAMP_INVALID");
  return {
    messages: [{
      role: "user",
      content: [
        { type: "text", text },
        { type: "image", data: imageBase64, mimeType },
      ],
      timestamp,
    }],
  };
}

export function transcriptionForm(wavBytes) {
  if (!(wavBytes instanceof Uint8Array) || wavBytes.byteLength === 0 ||
      wavBytes.byteLength > 4 * 1024 * 1024) fail("SPECIALIST_WAV_BYTES_INVALID");
  // Full RIFF/PCM/duration admission is required upstream; MIME is not validation.
  const form = new FormData();
  form.set("file", new Blob([wavBytes], { type: "audio/wav" }), "input.wav");
  form.set("response_format", "json");
  form.set("stream", "false");
  // Omit prompt/language so llama selects the model-native ASR prompt.
  return form;
}

// The selected 1MiB output-text bound for the image-understanding handoff:
// overflow fails the result, never truncates a successful specialist result.
const MAX_IMAGE_TEXT_BYTES = 1048576;

export function normalizeImageResult(message) {
  if (!message || message.role !== "assistant" || message.stopReason !== "stop" ||
      !Array.isArray(message.content)) fail("SPECIALIST_IMAGE_INCOMPLETE");
  if (message.content.some((part) => part.type !== "text" && part.type !== "thinking")) {
    fail("SPECIALIST_IMAGE_UNEXPECTED_RESULT");
  }
  const text = message.content.filter((part) => part.type === "text")
    .map((part) => {
      if (typeof part.text !== "string") fail("SPECIALIST_IMAGE_TEXT_INVALID");
      return part.text;
    }).join("");
  nonempty(text, "SPECIALIST_IMAGE_EMPTY");
  if (Buffer.byteLength(text, "utf8") > MAX_IMAGE_TEXT_BYTES) fail("SPECIALIST_IMAGE_TEXT_TOO_LARGE");
  return { text, usage: message.usage, vendorStopReason: message.stopReason };
}

export function normalizeTranscriptionResult(body) {
  if (!body || body.type !== "transcript.text.done") fail("SPECIALIST_ASR_RESPONSE_INVALID");
  const raw = nonempty(body.text, "SPECIALIST_ASR_EMPTY");
  // Some model-native llama ASR results retain Qwen's documented wire envelope.
  // Display only its text field; plain responses and literal tags elsewhere stay intact.
  // QwenLM/Qwen3-ASR qwen_asr/inference/utils.py::parse_asr_output.
  const envelope = /^language [^<]+<asr_text>([\s\S]*)$/i.exec(raw.trim());
  const text = nonempty(envelope ? envelope[1].trim() : raw, "SPECIALIST_ASR_EMPTY");
  const usage = body.usage;
  if (!usage || usage.type !== "tokens") fail("SPECIALIST_ASR_USAGE_INVALID");
  for (const key of ["input_tokens", "output_tokens", "total_tokens"]) {
    if (!Number.isSafeInteger(usage[key]) || usage[key] < 0) fail("SPECIALIST_ASR_USAGE_INVALID");
  }
  if (usage.total_tokens !== usage.input_tokens + usage.output_tokens) {
    fail("SPECIALIST_ASR_USAGE_INVALID");
  }
  return {
    text,
    usage: {
      inputTokens: usage.input_tokens,
      outputTokens: usage.output_tokens,
      totalTokens: usage.total_tokens,
    },
    vendorEvent: body.type,
    // The pinned endpoint does not expose EOS versus output/context-length stop.
    completeness: "not_reported_by_vendor",
  };
}
