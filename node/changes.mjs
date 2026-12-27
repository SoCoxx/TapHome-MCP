// Changes on the Core. Nothing here happens on Claude's word alone: a change is prepared and checked (probe/change.mjs
// plan), shown on a page in the user's own browser, and carried out only when the user clicks a button there. Claude gets
// neither the address of that page nor a tool that approves.
//
// The page is served by this process on 127.0.0.1 only, on a random port, under a random address that works for one
// change, and only while a change is waiting. The one exception from asking: devices the user marked "always allow".
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { clean, probe } from './core.mjs';
import { DATA, loadSettings } from './settings.mjs';
import { decisionPage, language, resultPage } from './page.mjs';

const WAIT = 45000;            // how long a tool call waits for the user; clients give up on a call after about a minute
const VALID = 15 * 60000;      // how long a change can be approved
const APPLY_TIMEOUT = 120000;  // storing a rule, reading its errors and putting the previous version back

const FILES = () => join(DATA, 'changes');
const ALLOWED = () => join(DATA, 'allowed-devices.json');
const json = (f, otherwise) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return otherwise; } };
const save = (f, o) => { mkdirSync(DATA, { recursive: true }); writeFileSync(f, `${JSON.stringify(o, null, 2)}\n`, { mode: 0o600 }); };
const host = () => loadSettings().settings?.host ?? '';

// ---------- devices the user always allows ----------
// by Core and id; the name has to fit too, because an id can later belong to another device
const isAllowed = ({ id, name }) => json(ALLOWED(), {})[host()]?.[id] === name;
function allow(targets) {
  const all = json(ALLOWED(), {});
  for (const { id, name } of targets) (all[host()] ??= {})[id] = name;
  save(ALLOWED(), all);
}

// ---------- the changes of this process, by id ----------
// state: waiting -> applying -> done | failed, or denied | expired
const changes = new Map();
const waiting = () => [...changes.values()].filter((c) => c.state === 'waiting');
function settle(c, state, result = null) {
  clearTimeout(c.timer);
  Object.assign(c, { state, result });
  c.settled();
}
async function apply(c) {
  c.state = 'applying';
  clearTimeout(c.timer);
  const r = await parts.probe('change', ['apply', '-'], { input: JSON.stringify(c.plan), timeout: APPLY_TIMEOUT });
  let result;
  try { result = r.ok ? JSON.parse(r.text) : { ok: false, error: r.text }; } catch { result = { ok: false, error: 'no readable answer' }; }
  if (result.ok && c.plan.kind !== 'control') {
    try { // for undo, also after a restart
      mkdirSync(FILES(), { recursive: true });
      save(join(FILES(), `${c.id}.json`), { id: c.id, at: new Date().toISOString(), host: host(), reason: c.reason, plan: c.plan, result });
    } catch (e) { console.error(e); }
  }
  settle(c, result.ok ? 'done' : 'failed', result);
}

// ---------- the page ----------
let server = null, port = 0;
function listen() {
  server ??= new Promise((resolve, reject) => {
    const s = createServer((req, res) => handle(req, res).catch((e) => { console.error(e); res.destroy(); }));
    s.on('connection', (c) => c.unref());
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { port = s.address().port; s.unref(); resolve(s); });
  });
  return server;
}
function close() { // once nobody can approve anything any more
  if (!server || waiting().length) return;
  const s = server;
  server = null;
  s.then((x) => { x.close(); setTimeout(() => x.closeAllConnections(), 5000).unref(); });
}
async function handle(req, res) {
  const answer = (code, html = '') => {
    res.writeHead(code, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'", 'X-Frame-Options': 'DENY',
    });
    res.end(html);
  };
  // Host: against another website whose name was pointed at 127.0.0.1. Origin: the form has to come from this page.
  const here = `127.0.0.1:${port}`;
  if (req.headers.host !== here) return answer(403);
  const c = [...changes.values()].find((x) => req.url === `/${x.token}`);
  if (!c) return answer(404);
  const lang = language(req.headers['accept-language']);
  if (req.method === 'GET') return answer(200, c.state === 'waiting' ? decisionPage(c, lang) : resultPage(c, lang));
  if (req.method !== 'POST' || req.headers.origin !== `http://${here}`) return answer(403);
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > 1000) return answer(413); }
  const choice = new URLSearchParams(body).get('choice');
  if (c.state === 'waiting') {
    if (choice === 'deny') settle(c, 'denied');
    else if (choice === 'once' || (choice === 'always' && c.plan.kind === 'control')) {
      if (choice === 'always') allow(c.plan.actions.map((a) => a.target));
      apply(c);
    } else return answer(400);
  }
  await c.decided;
  answer(200, resultPage(c, lang));
  close();
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  return new Promise((resolve, reject) => execFile(cmd, args, { windowsHide: true, timeout: 10000 }, (e) => (e ? reject(e) : resolve())));
}
export const parts = { probe, openBrowser }; // the tests put their own in

// ---------- what the tools answer ----------
const NOTES = {
  evaluated_now: 'The Core may run the rule once as soon as it is stored.',
  no_example: 'The house has no other rule of this type to compare the definition with.',
  nothing_read: 'The rule reads no device value, so the Core will show the error MissingVariable on it.',
  nothing_written: 'The rule lists no device value that it writes, so the Core will show the error MissingVariable on it.',
  new_id: 'The rule comes back as a new one: priorities and user permissions can differ from the deleted rule.',
  changed_since: 'The rule was changed again after that change; undoing also discards the later one.',
};
const short = (v) => (v === undefined ? '(nothing)' : JSON.stringify(v));
export function describe(plan) {
  if (plan.kind === 'control') return plan.actions.map(({ target: t, value: v }) => `"${t.name}": ${v.type} ${v.now} -> ${v.to}${v.label ? ` (${v.label})` : ''}`).join('\n');
  const what = { create_rule: 'new rule', update_rule: 'change of the rule', delete_rule: 'deletion of the rule' }[plan.kind];
  return [`${what} "${plan.target.name}"`, ...(plan.kind === 'create_rule' ? [plan.after] : plan.fields.map((f) => `  ${f.path}: ${short(f.from)} -> ${short(f.to)}`)), ...plan.warnings.map((w) => NOTES[w])].join('\n');
}
export function report(c) {
  const { plan, result } = c, undo = plan.kind !== 'control' ? `\nIt can be taken back: propose_rule_change with action "undo" and change_id "${c.id}".` : '';
  switch (c.state) {
    case 'waiting': return [true, `WAITING for the user's approval, nothing has been changed yet. A page just opened in the browser on the user's computer (it is valid for ${VALID / 60000} minutes). Tell the user what you propose and that they decide there, then call check_change with id "${c.id}".\n\n${describe(plan)}`];
    case 'applying': return [true, `The user approved, the change is being carried out. Call check_change with id "${c.id}".`];
    case 'denied': return [false, 'The user DECLINED this change. Nothing was changed. Ask what they would like instead, and do not propose the same again on your own.'];
    case 'expired': return [false, 'Nobody approved the change in time. Nothing was changed. Propose it again only if the user still wants it.'];
    case 'failed': case 'done': {
      if (plan.kind === 'control' && result.results) return [result.ok, `${c.asked ? 'The user approved. ' : ''}${result.results.map((r) => `"${r.name}": ${r.ok ? `done${Object.keys(r.values).length ? `, now ${Object.entries(r.values).map(([k, v]) => `${k}=${v}`).join(' ')}` : ' (no new value was reported, it may already have been in this state)'}` : `FAILED: ${r.error}`}`).join('\n')}`];
      if (!result.ok) return [false, `The user approved, but it FAILED: ${result.error}${result.errors?.length ? `\n${result.errors.join('\n')}` : ''}`];
      return [true, [`DONE, the user approved: ${describe(plan)}`,
        ...(result.differs?.length ? [`The Core stored something else than what was sent:\n${result.differs.map((f) => `  ${f.path}: sent ${short(f.from)}, stored ${short(f.to)}`).join('\n')}`] : []),
        ...(result.errors?.length ? [`The Core reports errors of this rule:\n${result.errors.join('\n')}`] : [])].join('\n') + undo];
    }
  }
}
// waits until the change is decided and carried out, but not longer than a client waits
async function outcome(c) {
  let timer;
  await Promise.race([c.decided, new Promise((r) => { timer = setTimeout(r, WAIT); })]);
  clearTimeout(timer);
  return report(c);
}

// ---------- the tools ----------
// -> [ok, text]
async function propose(request, reason) {
  const r = await parts.probe('change', ['plan', '-'], { input: JSON.stringify(request) });
  if (!r.ok) return [false, r.text];
  const plan = JSON.parse(r.text);
  if (!plan.ok) return [false, `Refused, nothing was changed: ${plan.error}`];
  const id = `${new Date().toISOString().slice(0, 19).replace(/\D/g, '')}-${randomUUID().slice(0, 4)}`;
  const c = { id, plan, reason, state: 'waiting', token: randomBytes(24).toString('base64url'), asked: true };
  c.decided = new Promise((done) => { c.settled = done; });
  if (plan.kind === 'control' && plan.actions.every((a) => isAllowed(a.target))) {
    c.asked = false;
    changes.set(id, c);
    apply(c);
    return outcome(c);
  }
  const other = waiting()[0]; // one page at a time, so that the user reads each
  if (other) return [false, `Nothing was changed: another change is still waiting for the user's decision in the browser (id "${other.id}"). Only one can wait at a time.`];
  changes.set(id, c);
  c.timer = setTimeout(() => { settle(c, 'expired'); close(); }, VALID);
  c.timer.unref();
  try {
    await listen();
    await parts.openBrowser(`http://127.0.0.1:${port}/${c.token}`);
  } catch (e) {
    console.error(e);
    settle(c, 'expired');
    close();
    return [false, 'Nothing was changed: the page on which the user approves changes could not be opened in a browser on this computer.'];
  }
  return outcome(c);
}
const mask = async (p) => { const [ok, text] = await p; return [ok, clean(text)]; };

export const controlDevices = ({ actions, reason }) => mask(propose({ kind: 'control', actions }, reason));

export function proposeRuleChange({ action, rule, definition, edits, change_id: changeId, reason }) {
  const no = (t) => Promise.resolve([false, t]);
  if (action === 'create') return definition ? mask(propose({ kind: 'create_rule', rule: definition }, reason)) : no('"definition" is required for a new rule');
  if (action === 'undo') {
    const c = changeId && json(join(FILES(), `${changeId}.json`));
    return !c || c.host !== host() ? no('no such change; check_change without an id lists the changes that can be undone') : mask(propose({ kind: 'undo', plan: c.plan, result: c.result }, reason));
  }
  if (!rule) return no('"rule" is required');
  if (action === 'delete') return mask(propose({ kind: 'delete_rule', rule }, reason));
  return edits ? mask(propose({ kind: 'update_rule', rule, edits }, reason)) : no('"edits" is required to change a rule');
}

export async function checkChange({ id }) {
  if (id) {
    const c = changes.get(id);
    if (c) return mask(outcome(c));
    const old = json(join(FILES(), `${id}.json`));
    return old ? [true, clean(report({ ...old, state: 'done' })[1])] : [false, 'no such change; changes that were not carried out are forgotten when the server restarts'];
  }
  let files = [];
  try { files = readdirSync(FILES()).filter((f) => f.endsWith('.json')).sort().reverse(); } catch { /* none yet */ }
  const list = files.map((f) => json(join(FILES(), f))).filter((c) => c?.host === host()).slice(0, 20);
  const open = waiting().map((c) => `${c.id}  WAITING for the user: ${describe(c.plan).split('\n')[0]}`);
  return [true, clean([...open, ...list.map((c) => `${c.id}  ${new Date(c.at).toLocaleString('sv-SE')}  ${describe(c.plan).split('\n')[0]}`)].join('\n')) || 'No rule change was carried out by this server yet.'];
}
