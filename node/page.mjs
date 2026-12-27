// The pages on which the user decides about a change, in the browser's language (shared/page-texts.json). Everything shown
// about the change comes from the plan the server made from the live Core; only the marked explanation is Claude's.
import { readFileSync } from 'node:fs';

const TEXTS = JSON.parse(readFileSync(new URL('../shared/page-texts.json', import.meta.url), 'utf8'));
export const language = (header = '') => header.toLowerCase().split(',').map((l) => l.trim().slice(0, 2)).find((l) => Object.hasOwn(TEXTS, l)) ?? 'en';

const ENTITY = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
// invisible and direction-changing characters are shown as a mark, so that a text can't look different from what it is
const h = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000e-\u001f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '\ufffd').replace(/[&<>"']/g, (c) => ENTITY[c]);

const CSS = `:root{color-scheme:light dark;--bg:#f4f5f7;--card:#fff;--fg:#1c1e21;--dim:#5f6670;--line:#d9dce1;--add:#e2f5e6;--del:#fde8e8;--warn:#fff4d6;--main:#1d5fc4}
@media(prefers-color-scheme:dark){:root{--bg:#16181b;--card:#212429;--fg:#e8eaed;--dim:#a0a7b1;--line:#3a3f47;--add:#173a22;--del:#4a1f22;--warn:#443812;--main:#4c8df0}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}main{max-width:860px;margin:32px auto;padding:28px;background:var(--card);border:1px solid var(--line);border-radius:12px}
h1{font-size:24px;line-height:1.3;margin:0 0 4px}h2{font-size:16px;margin:24px 0 8px}.dim{color:var(--dim)}.name{font-size:19px;font-weight:600;overflow-wrap:anywhere}
blockquote{margin:8px 0 0;padding:4px 14px;border-left:3px solid var(--line);white-space:pre-wrap;overflow-wrap:anywhere}.warn{background:var(--warn);padding:10px 14px;border-radius:8px;margin:12px 0}
table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:8px 10px;border-bottom:1px solid var(--line);overflow-wrap:anywhere}th{color:var(--dim);font-weight:500;font-size:14px}
pre{margin:0;border:1px solid var(--line);border-radius:8px;padding:8px 0;font:14px/1.5 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}pre span{display:block;padding:0 12px;min-height:1.5em}.add{background:var(--add)}.del{background:var(--del)}
td.code{font:14px/1.5 ui-monospace,Consolas,monospace;white-space:pre-wrap}details{margin-top:20px}summary{cursor:pointer}form{display:flex;flex-wrap:wrap;gap:12px;margin-top:28px}
button{font:inherit;padding:10px 20px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--fg);cursor:pointer}button.main{background:var(--main);border-color:var(--main);color:#fff}button:focus-visible{outline:3px solid var(--main);outline-offset:2px}`;
const html = (lang, title, body) => `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${h(title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;

// Core 2026.1 has longer names for the same: HueBrightnessSwitchState is the switch of a light
const plainType = (type) => (type === 'MultiValueSwitchState' ? type : type.replace(/^\w+SwitchState$/, 'SwitchState').replace(/^RealTemperatureSetPoint$/, 'TemperatureSetPoint'));
// what a value means to the user: 1 -> on, 0.3 -> 30 %
function meaning(t, fullType, v, label) {
  const type = plainType(fullType);
  if (type === 'SwitchState') return Number(v) ? t.on : t.off;
  if (type === 'ButtonPressed') return t.press[v] ?? v;
  if (/Level|Slope|AnalogOutput|Brightness/.test(type) && Number.isFinite(Number(v))) return `${+(Number(v) * 100).toFixed(1)} %`;
  if (type === 'TemperatureSetPoint') return `${v} °C`;
  return label ? `${v} (${label})` : v;
}
// lines of a that are missing in b, and the other way round
function lineDiff(a, b) {
  const n = a.length, m = b.length, len = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) len[i][j] = a[i] === b[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { out.push(['', '  ', a[i]]); i++; j++; }
    else if (i < n && (j === m || len[i + 1][j] >= len[i][j + 1])) out.push(['del', '− ', a[i++]]);
    else out.push(['add', '+ ', b[j++]]);
  }
  return out;
}
const lines = (s) => (s ? s.split('\n') : []);
const show = (t, v) => (v === undefined ? `<span class="dim">${h(t.nothing)}</span>` : h(typeof v === 'string' ? v : JSON.stringify(v, null, 2)));

function details(plan, t) {
  if (plan.kind === 'control')
    return `<table><tr><th>${h(t.device)}</th><th>${h(t.what)}</th><th>${h(t.now)}</th><th>${h(t.after)}</th></tr>${plan.actions.map(({ target: d, value: v }) =>
      `<tr><td><span class="name">${h(d.name)}</span>${d.where ? `<br><span class="dim">${h(d.where)}</span>` : ''}</td><td>${h(t.types[plainType(v.type)] ?? v.type)}</td><td>${v.type === 'ButtonPressed' ? '' : h(meaning(t, v.type, v.now))}</td><td><b>${h(meaning(t, v.type, v.to, v.label))}</b></td></tr>`).join('')}</table>`;
  const diff = lineDiff(lines(plan.before), lines(plan.after)).map(([c, sign, l]) => `<span class="${c}">${sign}${h(l)}</span>`).join('');
  const fields = plan.fields.length ? `<table><tr><th>${h(t.field)}</th>${plan.kind === 'update_rule' ? `<th>${h(t.now)}</th>` : ''}<th>${h(t.after)}</th></tr>${plan.fields.map((f) =>
    `<tr><td class="code">${h(f.path)}</td>${plan.kind === 'update_rule' ? `<td class="code">${show(t, f.from)}</td>` : ''}<td class="code">${show(t, f.to)}</td></tr>`).join('')}</table>` : '';
  return `<p class="name">${h(plan.target.name)}</p>${plan.warnings.map((w) => `<div class="warn">${h(t.warnings[w])}</div>`).join('')}<h2>${h(t.rule)}</h2><pre>${diff}</pre>${
    fields && `<details${plan.kind === 'update_rule' ? ' open' : ''}><summary>${h(t.fields)}</summary>${fields}</details>`}`;
}
export function decisionPage({ plan, reason }, lang) {
  const t = TEXTS[lang], button = (choice, label, main) => `<button name="choice" value="${choice}"${main ? ' class="main"' : ''}>${h(label)}</button>`;
  const control = plan.kind === 'control';
  return html(lang, t.titles[plan.kind], `<p class="dim">${h(t.intro)}</p><h1>${h(t.titles[plan.kind])}</h1>${details(plan, t)}
<h2>${h(t.reason)}</h2><blockquote>${h(reason)}</blockquote>${control ? '' : `<p class="dim">${h(t.safety)}</p>`}
<form method="post">${button('once', control ? t.once : t.approve, true)}${button('deny', t.deny)}${control ? button('always', plan.actions.length > 1 ? t.alwaysMany : t.always) : ''}</form>${control ? `<p class="dim">${h(t.alwaysNote)}</p>` : ''}`);
}
export function resultPage({ state, plan, result }, lang) {
  const t = TEXTS[lang];
  const errors = result?.results ? result.results.filter((r) => !r.ok).map((r) => `${r.name}: ${r.error}`) : [result?.error, ...(result?.errors ?? [])].filter(Boolean);
  return html(lang, t.states[state], `<h1>${h(t.states[state])}</h1><p class="name">${h(plan.kind === 'control' ? plan.actions.map((a) => a.target.name).join(', ') : plan.target.name)}</p>${
    errors.length ? `<div class="warn">${errors.map(h).join('<br>')}</div>` : ''}<p class="dim">${h(t.close)}</p>`);
}
