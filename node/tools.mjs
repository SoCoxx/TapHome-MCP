// The tools the MCP server offers. All of them only read. Each live tool runs one of the read-only command-line tools
// in probe/ (a fixed list, no shell), so the server itself holds no connection to the Core and no
// credentials reach the client. There is no tool that sends an arbitrary request, on purpose.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { APP_DLL, WHERE, loadSettings, probeEnv } from './settings.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHARED = join(HERE, '..', 'shared'); // what doesn't depend on the programming language
const DOCS = join(SHARED, 'docs');
const TIMEOUT = 60000;    // ms per tool run
const MAX_TEXT = 60000;   // characters per reply; clients refuse or cut much longer ones
const DOC_WHOLE = 16000;  // a longer document is answered with its outline, and read by section

export const INSTRUCTIONS = readFileSync(join(SHARED, 'instructions.md'), 'utf8').trim();

// lower case, no diacritics
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// ---------- secrets ----------
// Rule scripts can carry credentials (URLs, HTTP headers), so every live reply passes through this.
const MASK = '•••';
export function redact(text, secrets = []) {
  let s = text;
  for (const x of secrets) if (x && x.length >= 6) s = s.split(x).join(MASK);
  return s
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9+/=._~-]{8,}/gi, `$1 ${MASK}`)
    .replace(/(:\/\/[^\s/:@"']*:)[^\s/@"']+@/g, `$1${MASK}@`)
    .replace(/((?:token|passw(?:or)?d|pwd|passphrase|heslo|secret|api[_-]?key)["']?\s*(?::=|[:=])\s*["']?)[^\s"'&,;)]+/gi, `$1${MASK}`);
}

// ---------- running a probe tool ----------
// In a worker thread, not a new process: inside Claude Desktop the server runs in the Node.js built into that app, which
// can't be started a second time. A tool's process.exit() ends only its thread.
function runTool(tool, args) {
  return new Promise((resolve) => {
    const w = new Worker(join(HERE, 'probe', `${tool}.mjs`), { argv: args, env: probeEnv(), stdout: true, stderr: true });
    const all = async (stream) => { let t = ''; stream.setEncoding('utf8'); for await (const c of stream) t += c; return t; };
    const out = all(w.stdout), err = all(w.stderr);
    let thrown = null, late = false;
    const timer = setTimeout(() => { late = true; w.terminate(); }, TIMEOUT);
    w.on('error', (e) => { thrown = e; });
    w.on('exit', async (code) => {
      clearTimeout(timer);
      const stderr = await err;
      if (late) resolve({ ok: false, text: `the Core did not answer within ${TIMEOUT / 1000} s` });
      else if (thrown) resolve({ ok: false, text: thrown.message });
      else if (code) resolve({ ok: false, text: stderr || `${tool} failed (exit code ${code})` });
      else resolve({ ok: true, text: [(await out).trim(), stderr.trim()].filter(Boolean).join('\n\n') });
    });
  });
}

// After a refused login nothing more is tried with the same settings: repeated failures could lock the user.
let refused = null;
async function run(tool, args) {
  const { settings, problem } = loadSettings();
  if (problem) return fail(problem);
  const key = JSON.stringify([settings.host, settings.username, settings.password]);
  const refusal = () => fail(`The Core refused the login. The user has to check the user name and the password in ${WHERE}. It must be a local Core user with admin rights, not a TapHome cloud account.`);
  if (refused === key) return refusal();
  const secrets = [settings.password, settings.passwordSalt, settings.cloud?.password];
  const answer = (r) => {
    if (!r.ok && /login failed/i.test(r.text)) { refused = key; return refusal(); }
    if (!r.ok && /E(TIMEDOUT|HOSTUNREACH|NETUNREACH|CONNREFUSED|NOTFOUND)/.test(r.text)) return fail(`The Core does not answer at ${settings.host}. The address is set in ${WHERE}. This computer has to be in the same network as the Core. (${redact(r.text, secrets).trim()})`);
    const text = redact(r.text, secrets).trim();
    return r.ok ? reply(text) : fail(text);
  };
  if (!settings.passwordSalt) { // the first call: read the salt from the TapHome app and check the login
    const r = await runTool('auth', APP_DLL ? [APP_DLL] : []);
    if (!r.ok && /TapHome app not found|^no TapHome\.Core/.test(r.text)) return fail(`The TapHome Windows app was not found on this computer. The server reads a constant from it that the login needs. The user has to install "TapHome" from the Microsoft Store, or give the path of a copied TapHome.Core.Lib.Common.dll in ${WHERE}.`);
    if (!r.ok) return answer(r);
  }
  return answer(await runTool(tool, args));
}
// One at a time: the tools share the stored session file, and the Core should not get a burst of sessions.
let queue = Promise.resolve();
function probe(tool, args) {
  const p = queue.then(() => run(tool, args));
  queue = p.catch(() => {});
  return p;
}
const reply = (text) => ({ content: [{ type: 'text', text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n… (cut at ${MAX_TEXT} characters, ask for less)` : text }] });
export const fail = (text) => ({ ...reply(text), isError: true });

// ---------- documentation ----------
const topics = () => readdirSync(DOCS).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort();
const DOC_NOTE = '(Reference notes. They mention command-line tools and requests such as ask.mjs or rule-edit.mjs, which are not available here: use the text as knowledge.)\n\n';

// a file split at its ## and ### headings (not inside code blocks); a section includes its subsections
export function sections(md) {
  const lines = md.split(/\r?\n/), heads = [];
  let code = false;
  lines.forEach((l, i) => {
    if (/^\s*```/.test(l)) code = !code;
    const m = !code && /^(#{2,3}) (.+)$/.exec(l);
    if (m) heads.push({ level: m[1].length, title: m[2], start: i });
  });
  for (const [i, h] of heads.entries()) h.text = lines.slice(h.start, heads.slice(i + 1).find((x) => x.level <= h.level)?.start).join('\n').trim();
  return { intro: lines.slice(0, heads[0]?.start).join('\n').trim(), heads };
}
function readDocs({ topic, section }) {
  const all = topics();
  if (!topic) {
    return reply(all.map((t) => {
      const { intro, heads } = sections(readFileSync(join(DOCS, `${t}.md`), 'utf8'));
      return `${t}: ${intro.split('\n')[0].replace(/^# /, '')}\n${heads.filter((h) => h.level === 2).map((h) => `  - ${h.title}`).join('\n')}`;
    }).join('\n\n'));
  }
  if (!all.includes(topic)) return fail(`no topic "${topic}". Topics: ${all.join(', ')}`);
  const md = readFileSync(join(DOCS, `${topic}.md`), 'utf8');
  const { intro, heads } = sections(md);
  const outline = () => heads.map((h) => `${'  '.repeat(h.level - 2)}- ${h.title} (${h.text.length} characters)`).join('\n');
  if (section) {
    const hits = heads.filter((h) => fold(h.title).includes(fold(section)));
    if (!hits.length) return fail(`no section "${section}" in ${topic}. Sections:\n${outline()}`);
    const exact = hits.filter((h) => fold(h.title) === fold(section));
    const pick = exact.length ? exact : hits.filter((h) => !hits.some((o) => o !== h && o.text.includes(h.text))); // not a subsection twice
    return reply(DOC_NOTE + pick.map((h) => h.text).join('\n\n'));
  }
  if (md.length <= DOC_WHOLE) return reply(DOC_NOTE + md);
  return reply(`${DOC_NOTE}${intro}\n\nThis document is long. Call read_docs again with one of its sections:\n${outline()}`);
}

// ---------- the tools ----------
// Names, descriptions and argument schemas are in shared/tools.json, as tools/list sends them. Here is what each runs.
const RUN = {
  find: (a) => probe('find', [...a.queries, ...(a.include_rules ? ['--rules'] : [])]),
  explain_device: (a) => probe('why', [a.device, ...(a.log_lines ? ['--log', String(a.log_lines)] : []), ...(a.brief ? ['--brief'] : [])]),
  get_rule: (a) => probe('rule', [a.rule]),
  history: (a) => probe('history', [a.device, ...(a.value_type ? [a.value_type] : []), ...(a.hours ? ['--hours', String(a.hours)] : []),
    ...(a.resolution ? ['--agg', a.resolution] : []), ...(a.function ? ['--fn', a.function] : [])]),
  read_docs: async (a) => readDocs(a),
};
export const TOOL_LIST = JSON.parse(readFileSync(join(SHARED, 'tools.json'), 'utf8'));
export const TOOLS = TOOL_LIST.map((t) => {
  if (!RUN[t.name]) throw new Error(`shared/tools.json: nothing implements "${t.name}"`);
  return { ...t, run: RUN[t.name] };
});

// Checks arguments against the schema keywords used in shared/tools.json; returns the first problem or null. Strings starting with
// "-" are refused so that no argument can become an option of a command-line tool.
export function checkArgs(tool, args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return 'arguments must be an object';
  for (const k of tool.inputSchema.required) if (args[k] === undefined) return `"${k}" is required`;
  const check = (v, p, at) => {
    if (p.type === 'array') {
      if (!Array.isArray(v)) return `${at} must be a list`;
      if (v.length < p.minItems || v.length > p.maxItems) return `${at} must have ${p.minItems} to ${p.maxItems} items`;
      for (const x of v) { const e = check(x, p.items, `each item of ${at}`); if (e) return e; }
      return null;
    }
    if (p.type === 'integer' ? !Number.isInteger(v) : p.type === 'number' ? !Number.isFinite(v) : typeof v !== p.type) return `${at} must be of type ${p.type}`;
    if (p.type === 'string') {
      if (p.minLength && !v.trim()) return `${at} is empty`;
      if (p.maxLength && v.length > p.maxLength) return `${at} is too long`;
      if (/^\s*-/.test(v)) return `${at} must not start with "-"`;
      if (v.includes('\0')) return `${at} contains an invalid character`;
      if (p.pattern && !new RegExp(p.pattern).test(v)) return `${at} has a wrong format`;
    }
    if (p.enum && !p.enum.includes(v)) return `${at} must be one of ${p.enum.join(', ')}`;
    if (p.minimum !== undefined && v < p.minimum) return `${at} must be at least ${p.minimum}`;
    if (p.maximum !== undefined && v > p.maximum) return `${at} must be at most ${p.maximum}`;
    return null;
  };
  for (const [k, v] of Object.entries(args)) {
    if (!Object.hasOwn(tool.inputSchema.properties, k)) return `unknown argument "${k}"`;
    const e = check(v, tool.inputSchema.properties[k], `"${k}"`);
    if (e) return e;
  }
  return null;
}
