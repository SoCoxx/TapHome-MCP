// Runs the command-line tools in probe/ against the Core: one at a time, with the login check and readable errors.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { APP_DLL, WHERE, loadSettings, probeEnv } from './settings.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TIMEOUT = 60000; // ms per tool run

// ---------- secrets ----------
// Rule scripts can carry credentials (URLs, HTTP headers), so everything that goes to the client passes through this.
// A script can also be part of JSON, with \n and \" in it.
export const MASK = '•••';
export function redact(text, secrets = []) {
  let s = text;
  for (const x of secrets) if (x && x.length >= 6) s = s.split(x).join(MASK);
  return s
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9+/=._~-]{8,}/gi, `$1 ${MASK}`)
    .replace(/(:\/\/[^\s/:@"']*:)[^\s/@"']+@/g, `$1${MASK}@`)
    .replace(/((?:token|passw(?:or)?d|pwd|passphrase|heslo|secret|api[_-]?key)["']?\s*(?::=|[:=])\s*(?:\\?["'])?)(?:\\(?![nrt"])|[^\s"'&,;)\\])+/gi, `$1${MASK}`);
}
const secrets = (s) => [s?.password, s?.passwordSalt, s?.cloud?.password];
export const clean = (text) => redact(text, secrets(loadSettings().settings)).trim();

// ---------- running a probe tool ----------
// In a worker thread, not a new process: inside Claude Desktop the server runs in the Node.js built into that app, which
// can't be started a second time. A tool's process.exit() ends only its thread.
function runTool(tool, args, { input, timeout = TIMEOUT } = {}) {
  return new Promise((resolve) => {
    const w = new Worker(join(HERE, 'probe', `${tool}.mjs`), { argv: args, env: probeEnv(), stdin: input !== undefined, stdout: true, stderr: true });
    if (input !== undefined) w.stdin.end(input);
    const all = async (stream) => { let t = ''; stream.setEncoding('utf8'); for await (const c of stream) t += c; return t; };
    const out = all(w.stdout), err = all(w.stderr);
    let thrown = null, late = false;
    const timer = setTimeout(() => { late = true; w.terminate(); }, timeout);
    w.on('error', (e) => { thrown = e; });
    w.on('exit', async (code) => {
      clearTimeout(timer);
      const note = (await err).trim();
      if (late) resolve({ ok: false, text: `the Core did not answer within ${timeout / 1000} s` });
      else if (thrown) resolve({ ok: false, text: thrown.message });
      else if (code) resolve({ ok: false, text: note || `${tool} failed (exit code ${code})` });
      else resolve({ ok: true, text: (await out).trim(), note });
    });
  });
}

// After a refused login nothing more is tried with the same settings: a client would otherwise repeat it with every call.
let refused = null; // { key, reason }
const REASONS = { // by the Core's LoginResult
  2: 'The password is wrong.',
  3: 'The Core has no local user with this name.',
  5: 'This user was deleted on the Core.',
};
async function run(tool, args, options) {
  const { settings, problem } = loadSettings();
  const failed = (text) => ({ ok: false, text });
  if (problem) return failed(problem);
  const key = JSON.stringify([settings.host, settings.username, settings.password]);
  const refusal = () => failed(`The Core refused the login. ${refused.reason} The user has to correct it in ${WHERE}, then start a new conversation. The login must be a local Core user with admin rights, not a TapHome cloud account. No further attempt is made with these settings.`);
  if (refused?.key === key) return refusal();
  const answer = (r) => {
    if (r.ok) return r;
    if (/login failed/i.test(r.text)) { refused = { key, reason: REASONS[/LoginResult=(\d+)/.exec(r.text)?.[1]] ?? 'The user name or the password is wrong.' }; return refusal(); }
    const text = redact(r.text, secrets(settings)).trim();
    if (/E(TIMEDOUT|HOSTUNREACH|NETUNREACH|CONNREFUSED|NOTFOUND)/.test(text)) return failed(`The Core does not answer at ${settings.host}. The address is set in ${WHERE}. This computer has to be in the same network as the Core. (${text})`);
    return failed(text);
  };
  if (!settings.passwordSalt) { // the first call: read the salt from the TapHome app and check the login
    const r = await runTool('auth', APP_DLL ? [APP_DLL] : []);
    if (!r.ok && /TapHome app not found|^no TapHome\.Core/.test(r.text)) return failed(`The TapHome Windows app was not found on this computer. The server reads a constant from it that the login needs. The user has to install "TapHome" from the Microsoft Store, or give the path of a copied TapHome.Core.Lib.Common.dll in ${WHERE}.`);
    if (!r.ok) return answer(r);
  }
  return answer(await runTool(tool, args, options));
}
// -> { ok, text, note }: text is the tool's output, not masked yet, or the error (masked)
// One at a time: the tools share the stored session file, and the Core should not get a burst of sessions.
let queue = Promise.resolve();
export function probe(tool, args, options) {
  const p = queue.then(() => run(tool, args, options));
  queue = p.catch(() => {});
  return p;
}
