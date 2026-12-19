// Regenerate the packaged UI helpers when the llama.cpp submodule changes.
import { readFile, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { createHash } from 'node:crypto';
const root = new URL('../third_party/llama.cpp/ui/apps/chat/src/lib/', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');
const detector = await read('utils/chat-template-thinking-detector.ts');
const enums = await read('enums/reasoning-effort.enums.ts');
const constants = await read('constants/reasoning-effort.constants.ts');
const source = [enums, constants.replace(/^import .*?;$/gm, ''), detector].join('\n');
const js = stripTypeScriptTypes(source, {mode: 'transform'});
const hash = createHash('sha256').update(source).digest('hex');
await writeFile(new URL('../src/plugins/local-runtime/llama-reasoning.generated.mjs', import.meta.url),
  '// Generated from the pinned llama.cpp UI by scripts/generate-llama-reasoning.mjs (MIT).\n' +
  'export const SOURCE_HASH = ' + JSON.stringify(hash) + ';\n' + js);
