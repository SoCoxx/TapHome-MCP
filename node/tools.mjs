// The tools the MCP server offers. The reading ones run a read-only command-line tool from probe/ (a fixed list, no shell),
// so the server itself holds no connection to the Core and no credentials reach the client. The changing ones exist only
// when the user turned changes on, and need the user's approval outside the chat (see changes.mjs). There is no tool that
// sends an arbitrary request, on purpose.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkChange, controlDevices, proposeRuleChange } from './changes.mjs';
import { MASK, clean, probe } from './core.mjs';
import { ALLOW_CHANGES } from './settings.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHARED = join(HERE, '..', 'shared'); // what doesn't depend on the programming language
const DOCS = join(SHARED, 'docs');
const MAX_TEXT = 60000;   // characters per reply; clients refuse or cut much longer ones
const DOC_WHOLE = 16000;  // a longer document is answered with its outline, and read by section

export const CHANGES = ALLOW_CHANGES();
export const INSTRUCTIONS = ['instructions', CHANGES ? 'instructions-changes' : 'instructions-read-only'].map((f) => readFileSync(join(SHARED, `${f}.md`), 'utf8').trim()).join('\n');

// lower case, no diacritics
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// runs a read-only tool and answers with its output
async function live(tool, args) {
  const r = await probe(tool, args);
  return r.ok ? reply(clean([r.text, r.note].filter(Boolean).join('\n\n'))) : fail(r.text);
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
  find: (a) => live('find', [...a.queries, ...(a.include_rules ? ['--rules'] : [])]),
  explain_device: (a) => live('why', [a.device, ...(a.log_lines ? ['--log', String(a.log_lines)] : []), ...(a.brief ? ['--brief'] : [])]),
  device_setup: (a) => live('device', [a.device, ...(a.brief ? ['--no-runs'] : [])]),
  find_problems: (a) => live('problems', a.hours ? [String(a.hours)] : []),
  get_rule: (a) => live('rule', [a.rule, ...(a.definition ? ['--definition'] : [])]),
  history: (a) => live('history', [a.device, ...(a.value_type ? [a.value_type] : []), ...(a.hours ? ['--hours', String(a.hours)] : []),
    ...(a.resolution ? ['--agg', a.resolution] : []), ...(a.function ? ['--fn', a.function] : [])]),
  read_docs: async (a) => readDocs(a),
  control_devices: (a) => decided(controlDevices(a)),
  propose_rule_change: (a) => decided(proposeRuleChange(a)),
  check_change: (a) => decided(checkChange(a)),
};
const decided = async (p) => { const [ok, text] = await p; return ok ? reply(text) : fail(text); };
const CHANGING = ['control_devices', 'propose_rule_change', 'check_change'];
export const TOOL_LIST = JSON.parse(readFileSync(join(SHARED, 'tools.json'), 'utf8')).filter((t) => CHANGES || !CHANGING.includes(t.name));
export const TOOLS = TOOL_LIST.map((t) => {
  if (!RUN[t.name]) throw new Error(`shared/tools.json: nothing implements "${t.name}"`);
  return { ...t, run: RUN[t.name] };
});

// Checks arguments against the schema keywords used in shared/tools.json; returns the first problem or null. Direct
// arguments starting with "-" are refused so that none can become an option of a command-line tool; nested ones are passed as JSON.
export function checkArgs(tool, args) {
  const object = (o, schema, at, top) => {
    if (o === null || typeof o !== 'object' || Array.isArray(o)) return `${at || 'arguments'} must be an object`;
    if (!schema.properties) return null; // free form
    const name = (k) => (at ? `"${k}" of ${at}` : `"${k}"`);
    for (const k of schema.required ?? []) if (o[k] === undefined) return `${name(k)} is required`;
    for (const [k, v] of Object.entries(o)) {
      if (!Object.hasOwn(schema.properties, k)) return `unknown argument ${name(k)}`;
      const e = check(v, schema.properties[k], name(k), top);
      if (e) return e;
    }
    return null;
  };
  const check = (v, p, at, top) => {
    if (!p.type) return null;
    if (p.type === 'object') return object(v, p, at, false);
    if (p.type === 'array') {
      if (!Array.isArray(v)) return `${at} must be a list`;
      if (v.length < p.minItems || v.length > p.maxItems) return `${at} must have ${p.minItems} to ${p.maxItems} items`;
      for (const x of v) { const e = check(x, p.items, `each item of ${at}`, top); if (e) return e; }
      return null;
    }
    if (p.type === 'integer' ? !Number.isInteger(v) : p.type === 'number' ? !Number.isFinite(v) : typeof v !== p.type) return `${at} must be of type ${p.type}`;
    if (p.type === 'string') {
      if (p.minLength && !v.trim()) return `${at} is empty`;
      if (p.maxLength && v.length > p.maxLength) return `${at} is too long`;
      if (top && /^\s*-/.test(v)) return `${at} must not start with "-"`;
      if (v.includes('\0')) return `${at} contains an invalid character`;
      if (p.pattern && !new RegExp(p.pattern).test(v)) return `${at} has a wrong format`;
    }
    if (p.enum && !p.enum.includes(v)) return `${at} must be one of ${p.enum.join(', ')}`;
    if (p.minimum !== undefined && v < p.minimum) return `${at} must be at least ${p.minimum}`;
    if (p.maximum !== undefined && v > p.maximum) return `${at} must be at most ${p.maximum}`;
    return null;
  };
  if (JSON.stringify(args)?.includes(MASK)) return `the arguments contain "${MASK}", which stands for a masked password or token. Change only the parts around it, with small edits`;
  return object(args, tool.inputSchema, '', true);
}
