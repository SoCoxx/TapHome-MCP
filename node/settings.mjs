// Where the server gets the Core's address and the login from:
//   - config.json in this folder (or the file in $TAPHOME_CONFIG), written by setup.mjs
//   - as a Claude Desktop extension: the environment variables TAPHOME_HOST, TAPHOME_USERNAME and TAPHOME_PASSWORD, which
//     Claude Desktop fills in from the extension's settings. The password is never written to disk; the rest, the salt
//     and the stored session are kept in a folder of the user, because an update replaces the extension's own folder.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
// an optional setting left empty can arrive as "" or as the unreplaced "${user_config.…}"
const env = (k) => { const v = process.env[k]?.trim(); return v && !v.startsWith('${') ? v : undefined; };

export const EXTENSION = process.env.TAPHOME_EXTENSION === '1';
const dataDir = () => join(process.platform === 'win32' ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
  : process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support') : process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'TapHome-MCP');
export const DATA = EXTENSION ? env('TAPHOME_DATA_DIR') ?? dataDir() : HERE;
const FILE = EXTENSION ? join(DATA, 'config.json') : resolve(HERE, process.env.TAPHOME_CONFIG || 'config.json');
// Changing anything has to be turned on: "allowChanges": true in config.json, or the extension's setting. Read once at the start.
export const ALLOW_CHANGES = () => {
  const v = env('TAPHOME_ALLOW_CHANGES');
  return v !== undefined ? /^(1|true)$/i.test(v) : !EXTENSION && read()?.allowChanges === true;
};
export const APP_DLL = env('TAPHOME_APP_DLL');

// what is wrong with the form of the Core's address, or null
export function hostProblem(host) {
  const like = 'It has to look like 192.168.1.50: four numbers from 0 to 255 with dots between them, without "http://" and without a port.';
  if (/^[\d.\s]+$/.test(host)) {
    const parts = host.split('.'), wrong = parts.find((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255);
    if (parts.length === 4 && wrong === undefined) return null;
    return `"${host}" is not a valid IP address${wrong ? ` ("${wrong}" can't be a part of one)` : ''}. ${like}`;
  }
  const name = /^(?=.{1,253}$)[a-z\d]([a-z\d-]{0,61}[a-z\d])?(\.[a-z\d]([a-z\d-]{0,61}[a-z\d])?)*$/i; // a name in the home network works too
  return name.test(host) ? null : `"${host}" is not a valid address. ${like}`;
}

const read = () => { try { return JSON.parse(readFileSync(FILE, 'utf8')); } catch { return null; } };
// -> { settings } or { problem: what the user has to do }
export function loadSettings() {
  if (!EXTENSION) {
    if (!existsSync(FILE)) return { problem: `The server is not set up yet: the user has to run "node setup.mjs" in ${HERE}` };
    const settings = read(), wrong = settings && hostProblem(String(settings.host ?? ''));
    if (wrong) return { problem: `The address of the Core is wrong: ${wrong} The user has to correct it in ${WHERE}.` };
    return settings ? { settings } : { problem: `${FILE} is not valid JSON` };
  }
  const host = env('TAPHOME_HOST'), username = env('TAPHOME_USERNAME'), password = process.env.TAPHOME_PASSWORD;
  if (!host || !username || !password) return { problem: `Not set up yet: the user has to fill in the Core's address, the user name and the password in ${WHERE}.` };
  const wrong = hostProblem(host);
  if (wrong) return { problem: `The address of the Core is wrong: ${wrong} The user has to correct it in ${WHERE}, then start a new conversation.` };
  let c = read();
  if (c?.host !== host || c?.username !== username) { // the salt is the same for every Core and user
    c = { host, username, passwordSalt: c?.passwordSalt ?? '' };
    mkdirSync(DATA, { recursive: true });
    writeFileSync(FILE, `${JSON.stringify(c, null, 2)}\n`, { mode: 0o600 });
  }
  return { settings: { ...c, password } };
}
// what the tools in probe/ get
export function probeEnv() {
  const e = { ...process.env, TAPHOME_CONFIG: FILE };
  for (const k of ['OFFLINE', 'UNTESTED_OK', 'FRAMES']) delete e[k]; // always live, never an override
  if (EXTENSION) {
    e.TAPHOME_DEVICE_ID_FILE = join(DATA, 'device-id.txt');
    for (const k of ['CORE_IP', 'MODE', 'NO_SESSION']) delete e[k];
  } else delete e.TAPHOME_PASSWORD;
  return e;
}
export const WHERE = EXTENSION ? 'the settings of the TapHome extension (Claude Desktop: Settings > Desktop app > Extensions > TapHome > Configure)' : `${FILE} (or run "node setup.mjs" again)`;
