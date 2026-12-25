import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { serveSearchPipe } from "./search-pipe.mjs";
import { login } from "./landing.mjs";

const [, , kind, executable, profile] = process.argv;
if (!["search","search-login"].includes(kind)) throw Error("Unknown browser job");
const signingIn = kind === "search-login";
const child = spawn(executable,[
  "--user-data-dir="+profile, "--no-first-run","--no-default-browser-check",
  "--disable-background-mode","--disable-session-crashed-bubble","--remote-debugging-pipe",
  ...(signingIn ? [] : ["--start-minimized"]), "--app=about:blank"
],{stdio:["ignore","ignore","ignore","pipe","pipe"]});

let pending, buffer = "";
function retire() {
  if (child.exitCode === null && !child.signalCode) child.kill();
  pending?.reject(Error("Search ended"));
  pending = undefined;
  process.stdin.destroy();
}
process.once("SIGTERM",retire);
process.stdout.on("error",retire);
process.stdin.once("end",retire);
process.stdin.on("error",retire);
process.stdin.setEncoding("utf8");
process.stdin.on("data",data => {
  buffer += data;
  if (!pending || buffer.length > 65536) return retire();
  if (!buffer.endsWith("\n")) return;
  try {
    const result = JSON.parse(buffer);
    if (result.id && (typeof result.query !== "string" || !Number.isInteger(result.maxResults))) return retire();
    pending.resolve(result);
    pending = undefined;
    buffer = "";
  } catch { retire(); }
});
function post(path,id,body) {
  return new Promise((resolve,reject) => {
    if (process.stdin.destroyed || pending) return reject(Error("Search unavailable"));
    pending = {resolve,reject};
    process.stdout.write(JSON.stringify({path,id,body})+"\n");
  });
}
try {
  let done = true;
  if (signingIn) done = await login(child);
  else {
    const captureExpression = await readFile(new URL("./inspect-google.js",import.meta.url),"utf8");
    await serveSearchPipe({child,captureExpression,post,presentBrowser:async()=>{}});
  }
  process.stdout.write(JSON.stringify({done})+"\n");
} finally {retire();}
