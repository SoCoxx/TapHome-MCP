// Builds the Claude Desktop extension dist/taphome-mcp-<version>.mcpb: the manifest and icon from desktop/, this folder
// without the developer scripts, and shared/. The version comes from package.json, the tool list from shared/tools.json.
//
// Usage: node build-mcpb.mjs     (downloads Anthropic's packer with npx the first time)
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), REPO = join(HERE, '..');
const DIST = join(REPO, 'dist'), STAGE = join(DIST, 'stage');
const PACKER = '@anthropic-ai/mcpb@2';
const json = (f) => JSON.parse(readFileSync(f, 'utf8'));
const { version } = json(join(HERE, 'package.json'));

rmSync(STAGE, { recursive: true, force: true });
mkdirSync(join(STAGE, 'node', 'probe'), { recursive: true });
// named one by one, so that config.json, a session or another local file can never get into the package
for (const f of ['server.mjs', 'tools.mjs', 'core.mjs', 'changes.mjs', 'page.mjs', 'settings.mjs', 'package.json']) cpSync(join(HERE, f), join(STAGE, 'node', f));
for (const f of ['action', 'appdir', 'auth', 'change', 'cloud-history', 'config', 'device', 'find', 'history', 'lib', 'light', 'lossless', 'modbus-health', 'problems', 'proto', 'rawws', 'rule', 'schema', 'script-parser', 'session', 'why'])
  cpSync(join(HERE, 'probe', `${f}.mjs`), join(STAGE, 'node', 'probe', `${f}.mjs`));
cpSync(join(REPO, 'shared'), join(STAGE, 'shared'), { recursive: true });
for (const f of ['LICENSE', 'README.md']) cpSync(join(REPO, f), join(STAGE, f));
cpSync(join(REPO, 'desktop', 'icon.png'), join(STAGE, 'icon.png'));
const tools = json(join(REPO, 'shared', 'tools.json')).map((t) => ({ name: t.name, description: t.description }));
writeFileSync(join(STAGE, 'manifest.json'), `${JSON.stringify({ ...json(join(REPO, 'desktop', 'manifest.json')), version, tools }, null, 2)}\n`);

const out = join(DIST, `taphome-mcp-${version}.mcpb`);
rmSync(out, { force: true });
execSync(`npx --yes ${PACKER} pack "${STAGE}" "${out}"`, { stdio: 'inherit' });
rmSync(STAGE, { recursive: true });
console.log(`\n${out}`);
