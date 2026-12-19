export function createApi(originalFetch) {
  return async function api(path, options) {
    const response = await originalFetch(path, options);
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(body.error?.message || `Request failed with HTTP ${response.status}`);
      error.status = response.status;
      if (typeof body.error?.code === "string") error.code = body.error.code;
      throw error;
    }
    return body;
  };
}
