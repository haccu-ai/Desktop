const fail = (code) => Object.assign(new Error(code), { code });
const pause = (ms, signal) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(fail("MIRA_AUXILIARY_HEALTH_INVALID"));
      },
      { once: true },
    );
  });

async function responseJson(response, signal) {
  const reader = response.body?.getReader();
  let size = 0;
  const parts = [];
  try {
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 262144) throw fail("MIRA_AUXILIARY_HEALTH_INVALID");
      parts.push(value);
    }
    const bytes = Buffer.concat(parts.map((part) => Buffer.from(part)));
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } finally {
    try {
      await reader?.cancel();
    } catch {}
  }
}

export async function awaitAuxiliaryHealth({
  origin,
  bearer,
  signal,
  fetchFn = fetch,
  deadlineMs = 120000,
} = {}) {
  if (
    typeof origin !== "string" ||
    !/^http:\/\/127\.0\.0\.1:[1-9][0-9]*$/.test(origin) ||
    typeof bearer !== "string" ||
    !bearer ||
    !Number.isSafeInteger(deadlineMs) ||
    deadlineMs < 1
  )
    throw fail("MIRA_AUXILIARY_HEALTH_INVALID");
  const controller = new AbortController(),
    deadline = Date.now() + deadlineMs;
  const timer = setTimeout(() => controller.abort(), deadlineMs);
  const scoped = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const headers = { Authorization: `Bearer ${bearer}` };
  const remaining = () => {
    if (Date.now() >= deadline || scoped.aborted) throw fail("MIRA_AUXILIARY_HEALTH_INVALID");
  };
  try {
    for (;;) {
      remaining();
      const response = await fetchFn(`${origin}/health`, {
        method: "GET",
        headers,
        redirect: "error",
        signal: scoped,
      });
      const body = await responseJson(response, scoped);
      if (
        response.status === 200 &&
        body &&
        typeof body === "object" &&
        !Array.isArray(body) &&
        body.status === "ok"
      )
        break;
      if (
        response.status !== 503 ||
        !body ||
        body.status !== "loading" ||
        Date.now() + 100 >= deadline
      )
        throw fail("MIRA_AUXILIARY_HEALTH_INVALID");
      await pause(100, scoped);
    }
    remaining();
    const models = await fetchFn(`${origin}/v1/models`, {
      method: "GET",
      headers,
      redirect: "error",
      signal: scoped,
    });
    const body = await responseJson(models, scoped);
    if (
      models.status !== 200 ||
      !body ||
      typeof body !== "object" ||
      !Array.isArray(body.data) ||
      body.data.length !== 1 ||
      !body.data[0] ||
      typeof body.data[0].id !== "string" ||
      !body.data[0].id ||
      body.data[0].id.includes("\0") ||
      body.data[0].id.length > 4096
    )
      throw fail("MIRA_AUXILIARY_HEALTH_INVALID");
    return body.data[0].id;
  } catch (error) {
    throw error?.code === "MIRA_AUXILIARY_HEALTH_INVALID"
      ? error
      : fail("MIRA_AUXILIARY_HEALTH_INVALID");
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
