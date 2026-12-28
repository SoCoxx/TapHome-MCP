// For maintainers: node/probe/, shared/schema/ and shared/docs/ are unchanged copies from TapHome-Core-WS, so that this
// repository works on its own. Make changes there, then copy them here with this script.
//
// Usage: node sync.mjs [folder of the TapHome-Core-WS clone]           copy (default: next to this repository)
//        node sync.mjs --check [folder of the TapHome-Core-WS clone]   only compare; exit code 1 when something differs
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), check = args.includes('--check');
const from = resolve(args.find((a) => a !== '--check') ?? join(REPO, '..', 'TapHome-Core-WS'));
const REFS = '.claude/skills/th/references';
if (!existsSync(join(from, REFS))) { console.error(`no TapHome-Core-WS clone at ${from}`); process.exit(2); }

const PROBE = ['action', 'appdir', 'auth', 'change', 'cloud-history', 'config', 'device', 'find', 'history', 'lib', 'light', 'lossless', 'modbus-health', 'problems', 'proto', 'rawws', 'rule', 'schema', 'script-parser', 'session', 'version', 'why'];
const NOT_DOCS = ['protocol.md', 'writing.md']; // about requests of the command-line tools, which are not available here
const files = [
  ...PROBE.map((f) => [`probe/${f}.mjs`, `node/probe/${f}.mjs`]),
  ...['taphome-schema.json', 'script-language.json', 'tested.json', 'NOTICE.md'].map((f) => [`schema/${f}`, `shared/schema/${f}`]),
  ...readdirSync(join(from, REFS)).filter((f) => f.endsWith('.md') && !NOT_DOCS.includes(f)).map((f) => [`${REFS}/${f}`, `shared/docs/${f}`]),
];
const text = (f) => (existsSync(f) ? readFileSync(f, 'utf8').replace(/\r\n/g, '\n') : null);
let n = 0;
for (const [a, b] of files) {
  const src = text(join(from, a)), to = join(REPO, b);
  if (src === null) { console.error(`missing in TapHome-Core-WS: ${a}`); process.exit(2); }
  if (src === text(to)) continue;
  n++;
  console.log(`${check ? 'differs' : 'copied'}  ${b}`);
  if (!check) { mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, src); }
}
console.log(n ? `${n} of ${files.length} files ${check ? 'differ' : 'copied'}` : `all ${files.length} files are the same`);
process.exit(check && n ? 1 : 0);
