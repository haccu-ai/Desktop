import { appleHost, hostStream } from "./apple/bridge.mjs";
import { resolveDesktopBrowser } from "./desktop-window.mjs";

// The host runs only the bundled browser. Don't send an executable, a
// profile, the capture script, the local broker URL or its token across.
export const resolveSearchBrowser = () => appleHost ? null : resolveDesktopBrowser();
export const hostedSearch = appleHost ? communicate : null;
async function communicate(login,post) {
  const stream = await hostStream([login ? "search-login" : "search"]);
  let buffer = "";
  stream.setEncoding("utf8");
  try {
    for await (const data of stream) {
      buffer += data;
      if (buffer.length > 524288) break;
      if (!buffer.endsWith("\n")) continue;
      const message = JSON.parse(buffer);
      buffer = "";
      if (typeof message.done === "boolean") return message.done;
      if (login || !["/next","/alive","/result","/challenge"].includes(message.path) ||
          (message.id !== undefined && !/^[a-zA-Z0-9_-]{1,128}$/.test(message.id))) break;
      const result = await post(message.path,message.id,message.body);
      stream.write(JSON.stringify(result)+"\n");
    }
    throw Error("MIRA_SEARCH_BROWSER_CLOSED");
  } finally { stream.destroy(); }
}
