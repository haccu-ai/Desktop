export function completionToolCalls(text, contentType, managedHostToolNames) {
  const calls = new Map();
  const absorb = (items) => {
    for (const item of Array.isArray(items) ? items : []) {
      const index = Number.isInteger(item?.index) ? item.index : calls.size;
      const previous = calls.get(index) || { id: "", name: "", argumentsText: "", argumentsValue: null };
      const fn = item?.function || {};
      if (item?.id) previous.id = String(item.id);
      if (fn.name) previous.name = String(fn.name);
      if (typeof fn.arguments === "string") previous.argumentsText += fn.arguments;
      else if (fn.arguments && typeof fn.arguments === "object") previous.argumentsValue = fn.arguments;
      calls.set(index, previous);
    }
  };
  if (contentType.includes("text/event-stream")) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
      try { absorb(JSON.parse(line.slice(6))?.choices?.[0]?.delta?.tool_calls); } catch {}
    }
  } else {
    try { absorb(JSON.parse(text)?.choices?.[0]?.message?.tool_calls); } catch {}
  }
  return [...calls.values()].map((call) => {
    let argumentsValue = call.argumentsValue;
    if (!argumentsValue) {
      try { argumentsValue = JSON.parse(call.argumentsText || "{}"); } catch { argumentsValue = null; }
    }
    return { id: call.id, name: call.name, arguments: argumentsValue };
  }).filter((call) => managedHostToolNames.has(call.name) && call.arguments && typeof call.arguments === "object");
}
