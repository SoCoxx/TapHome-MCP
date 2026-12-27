// First-time setup: asks for the Core's address and a local user, checks them with one login, and connects Claude Code.
// Run it again to change something. The answers are stored only in config.json in this folder.
//
// Usage: node setup.mjs [path to TapHome.Core.Lib.Common.dll]
//          The path is needed only if TapHome ever changes the constant in the login (see probe/auth.mjs).
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostProblem } from './settings.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = join(HERE, 'config.json');
const SERVER = join(HERE, 'server.mjs').replaceAll('\\', '/');
if (Number(process.versions.node.split('.')[0]) < 20) { console.error(`Node.js 20 or newer is needed, this is ${process.versions.node}`); process.exit(1); }

let hide = false;
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
const write = rl._writeToOutput?.bind(rl);
if (write) rl._writeToOutput = (s) => { if (!hide) write(s); }; // a password is not echoed
rl.on('SIGINT', () => process.exit(130));
const lines = rl[Symbol.asyncIterator]();
async function ask(question, { fallback = '', secret = false } = {}) {
  for (;;) {
    process.stdout.write(`${question}${secret ? (fallback ? ' [keep]' : '') : fallback ? ` [${fallback}]` : ''}: `);
    hide = secret;
    const { value, done } = await lines.next();
    hide = false;
    if (secret) process.stdout.write('\n');
    if (done) { console.error('\ncancelled'); process.exit(1); }
    const v = (secret ? value : value.trim()) || fallback;
    if (v) return v;
  }
}

// can the Core be reached at all? Answers within seconds, where the login would wait much longer
const reachable = (host) => new Promise((done) => {
  const s = connect({ host, port: 80, timeout: 4000 });
  const end = (ok) => { s.destroy(); done(ok); };
  s.on('connect', () => end(true)).on('timeout', () => end(false)).on('error', () => end(false));
});

const old = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {};
console.log(`TapHome MCP setup

You need the IP address of your Core and a local Core user with admin rights, that is,
a user created in the TapHome app who doesn't sign in with a TapHome cloud account.
`);
let host;
for (;;) {
  host = await ask('IP address of the Core', { fallback: old.host });
  const wrong = hostProblem(host);
  if (wrong) { console.log(wrong); continue; }
  if (await reachable(host)) break;
  console.log(`Nothing answers at ${host}. Is it the Core's address, and is this computer in the same network?`);
}
const username = await ask('User name', { fallback: old.username });
const password = await ask('Password', { fallback: old.password, secret: true });
const yes = (s) => /^(y|a)/i.test(s);
const allowChanges = yes(await ask(`
Claude can only read, or also propose to control devices and change smart rules.
You would approve each change on a page in your browser.
Allow changes? (y/n)`, { fallback: old.allowChanges ? 'y' : 'n' }));
writeFileSync(FILE, `${JSON.stringify({ ...old, host, username, password, allowChanges, passwordSalt: old.passwordSalt ?? '' }, null, 2)}\n`, { mode: 0o600 });

console.log('\nChecking the login ...');
const env = { ...process.env };
for (const k of ['TAPHOME_CONFIG', 'CORE_IP', 'MODE', 'NO_SESSION']) delete env[k]; // check what was just written
const auth = spawnSync(process.execPath, [join(HERE, 'probe', 'auth.mjs'), ...process.argv.slice(2, 3)], { cwd: HERE, env, stdio: ['ignore', 'inherit', 'inherit'] });
if (auth.status !== 0) {
  console.error('\nSetup is not finished. Fix the problem above and run node setup.mjs again; it remembers your answers.');
  process.exit(1);
}

const command = `claude mcp add --scope user taphome -- node "${SERVER}"`;
const run = (c) => spawnSync(c, { shell: true, stdio: 'ignore' }).status === 0;
let added = false;
if (run('claude --version') && !/^n/i.test(await ask('\nAdd it to Claude Code on this computer? (y/n)', { fallback: 'y' }))) {
  run('claude mcp remove --scope user taphome'); // an older entry
  added = run(command);
}
console.log(`
${added ? 'Done. Open a new Claude Code session and ask about your home.' : `The Core connection works. To add the server to Claude Code, run:\n  ${command}`}

For Claude Desktop: Settings > Desktop app > Extensions > Local MCP servers > Edit config, add this, and restart the app:
  ${JSON.stringify({ mcpServers: { taphome: { command: 'node', args: [SERVER] } } })}`);
process.exit(0);
