import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
const root = resolve(import.meta.dirname, ".."); const output = resolve(root, "build/phase4-native-ui/mira-process-supervisor.exe");
await mkdir(dirname(output), { recursive: true });
const args = ["-std=c++17", "-O2", "-D_WIN32_WINNT=0x0A00", "-municode", "-static", "-static-libgcc", "-static-libstdc++", "-Wl,--no-insert-timestamp", "native/process-supervisor/main.cpp", "-o", output];
const child = spawn("x86_64-w64-mingw32-g++", args, { cwd: root, shell: false, stdio: "inherit" });
const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); }); if (code !== 0) process.exitCode = code || 1;
