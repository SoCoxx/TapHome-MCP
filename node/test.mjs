// Tests the MCP server. Without options it needs no Core: masking, argument checks, documentation, protocol.
// --live also calls every reading tool on the Core from config.json and prints only sizes, no house data.
//
// Usage: node test.mjs [--live]
process.env.TAPHOME_ALLOW_CHANGES = '1'; // the whole tool list; the server without it is tested below
process.env.TAPHOME_EXTENSION = '1';     // so that a file of the user is neither read nor changed
process.env.TAPHOME_HOST = '192.0.2.1'; process.env.TAPHOME_USERNAME = 'test'; process.env.TAPHOME_PASSWORD = 'test-password';
process.env.TAPHOME_DATA_DIR = mkdtempSync(join(tmpdir(), 'taphome-mcp-test-'));
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
const DATA = process.env.TAPHOME_DATA_DIR;
const { redact } = await import('./core.mjs');
const { checkArgs, sections, TOOLS } = await import('./tools.mjs');
const { checkChange, controlDevices, parts, proposeRuleChange } = await import('./changes.mjs');
const { decisionPage } = await import('./page.mjs');
const { applyEdits, checkScripts, diff, hiddenPath } = await import('./probe/change.mjs');
const { hideSecrets, historyNotes, historyPoints, makeRuleDescriber } = await import('./probe/lib.mjs');
const { checkScript } = await import('./probe/script-parser.mjs');
const { loadSchema, makeDecoder, makeEncoder, writeDayUnit } = await import('./probe/schema.mjs');
const { readsLosslessly } = await import('./probe/lossless.mjs');

// ---------- masking ----------
const hidden = (text, secret, secrets) => { const r = redact(text, secrets); assert(!r.includes(secret), `not masked: ${r}`); };
hidden('GET http://x/api?token=abc123&value=1', 'abc123');
hidden('http://admin:s3cret@192.168.1.60/x', 's3cret');
hidden('Authorization: Basic YWRtaW46aGVzbG8=', 'YWRtaW46');
hidden('Authorization: Bearer abcdefgh.ijk', 'abcdefgh');
hidden('VAR password := "hunter2";', 'hunter2');
hidden('{"apiKey": "k-998877"}', 'k-998877');
hidden(JSON.stringify('VAR password := "hunter2";'), 'hunter2');
hidden(JSON.stringify({ token: 'k-998877' }), 'k-998877');
assert.equal(redact(JSON.stringify('# token=abc123\r\nVa > 5;')), JSON.stringify('# token=•••\r\nVa > 5;'));
hidden('the text has MyLongPass inside', 'MyLongPass', ['MyLongPass']);
for (const same of ['RealTemperature=21 since 12-26 20:11', 'http://192.168.1.60:8080/x', 'IF Te + 2 < Se THEN 1 ELSE 0 END'])
  assert.equal(redact(same, ['1', '', undefined]), same);

// ---------- the code of an alarm rule and the PIN hash of a device are not shown, and what stands for them is not stored ----------
{
  const rule = { Id: 1, Name: 'x', TriggerParameters: { $type: 'AlarmSmartRuleParameters', PasswordOnArm: true, Password: '4711' } };
  const text = makeRuleDescriber(String)(rule);
  assert(!text.includes('4711') && text.includes('PasswordOnArm: true'), text);
  assert.equal(rule.TriggerParameters.Password, '4711');
  assert.deepEqual(hideSecrets({ Type: 2, PinHash: 'ab12', PinCodeLength: 4, Password: '' }), { Type: 2, PinHash: '•••', PinCodeLength: 4, Password: '' });
  assert.equal(hiddenPath(rule), undefined);
  assert.equal(hiddenPath(hideSecrets(rule)), '/TriggerParameters/Password');
}

// ---------- times of whole days: Core 2026.1 needs the unit, 2025.2 leaves it out ----------
{
  const schema = loadSchema(), enc = makeEncoder(schema, { strict: true }), dec = makeDecoder(schema), base = 'SmartRuleParametersBase';
  for (const [unit, bytes] of [[true, '08021000'], [false, '0802']]) {
    writeDayUnit(unit);
    const b = Buffer.from(enc.message({ $type: 'OpenBlindsOnSensorSmartRuleParameters', RolldownDelay: '86400s' }, base));
    assert(b.toString('hex').endsWith(bytes), `one day: ${b.toString('hex')}`);
    assert.equal(dec.message(b, base).RolldownDelay, '86400s');
  }
  writeDayUnit(true);
}

// ---------- maps whose key is a message: the key must not be lost, on any level ----------
{
  const schema = loadSchema(), enc = makeEncoder(schema, { strict: true }), dec = makeDecoder(schema);
  const avg = JSON.stringify({ StatisticsFunction: 'Avg' }), max = JSON.stringify({ StatisticsFunction: 'Max' });
  for (const [cls, o] of [
    ['IftttAggregatedConnection', { Connections: { 5: { [avg]: [11, 12], [max]: [13] } } }],
    ['BaseSchemeObjectModel', { PropertyDefinitions: { [JSON.stringify({ PropertyTypeId: 1 })]: {}, [JSON.stringify({ PropertyTypeId: 2 })]: {} } }],
  ]) {
    const b = enc.message(o, cls), back = dec.message(b, cls);
    assert.equal(JSON.stringify(back), JSON.stringify(o));
    assert(enc.message(back, cls).equals(b));
  }
}

// ---------- value history: points after a missing value (NaN) are kept, and a gap is reported (more tests: TapHome-Core-WS) ----------
{
  // 20, NaN, 20 in 1/10000: NaN is int.MinValue, and the differences wrap around in 32 bits
  const pts = historyPoints({ HistoryItemsSessions: [{ StartedOn: 0, TimeDifferences: [3, 3], FirstIntValue: 200000, RelativeInt10000Values: [2147283648, -2147283648] }] });
  assert.deepEqual(pts.map((p) => p[1]), [20, NaN, 20]);
  assert.match(historyNotes(pts, { live: { value: 20, since: 0 } }).join(), /^3 points, 1 of them without a value/);
  assert.match(historyNotes(pts.slice(0, 1), { live: { value: 30, since: 0 } }).join(), /^! the last recorded value 20 .* live value 30/);
}

// ---------- a rule that can't be read completely is not changed ----------
{
  const schema = loadSchema(), rule = makeEncoder(schema, { strict: true }).message({ Id: 1, Name: 'Test', TriggerTypeId: 45 }, 'TriggerModel');
  assert(readsLosslessly(schema, rule));
  assert(!readsLosslessly(schema, Buffer.concat([rule, Buffer.from([0xfa, 0x3f, 1, 0])]))); // a field the schema doesn't know
}

// ---------- arguments ----------
const tool = (n) => TOOLS.find((t) => t.name === n);
for (const [n, a, ok] of [
  ['find', { queries: ['kitchen'] }, true], ['find', {}, false], ['find', { queries: [] }, false], ['find', { queries: ['--json'] }, false],
  ['find', { queries: [5] }, false], ['find', { queries: ['a'], x: 1 }, false], ['find', { queries: ['a'], toString: 1 }, false],
  ['explain_device', { device: '12', log_lines: 5 }, true], ['explain_device', { device: '12', log_lines: 0 }, false], ['explain_device', { device: ' -x' }, false],
  ['history', { device: '12', value_type: 'RealTemperature', hours: 24, resolution: '1h' }, true],
  ['history', { device: '12', value_type: '--cloud' }, false], ['history', { device: '12', resolution: '2h' }, false], ['history', { device: '12', hours: '5' }, false],
  ['read_docs', {}, true], ['read_docs', [], false], ['find_problems', {}, true], ['find_problems', { hours: 0 }, false], ['device_setup', { device: '--no-runs' }, false],
  ['control_devices', { actions: [{ device: '12', value: -5 }], reason: 'x' }, true], ['control_devices', { actions: [{ device: '12' }], reason: 'x' }, false],
  ['control_devices', { actions: [], reason: 'x' }, false], ['control_devices', { actions: [{ device: '12', value: '1' }], reason: 'x' }, false],
  ['control_devices', { actions: [{ device: '12', value: 1, x: 1 }], reason: 'x' }, false], ['control_devices', { actions: [{ device: '12', value: 1 }] }, false],
  ['control_devices', { actions: [{ device: '12', value: 1, value_type: 'AlarmMode' }], reason: 'x' }, false],
  ['propose_rule_change', { action: 'update', rule: '5', edits: [{ op: 'replace_text', path: '/Name', old_text: '- a', new_text: '-b' }], reason: 'x' }, true],
  ['propose_rule_change', { action: 'update', rule: '5', edits: [{ op: 'set', path: '/Name', value: 'token=•••' }], reason: 'x' }, false],
  ['propose_rule_change', { action: 'create', definition: { a: { b: 1 } }, reason: 'x' }, true], ['propose_rule_change', { action: 'create', definition: [], reason: 'x' }, false],
  ['propose_rule_change', { action: 'undo', change_id: '../config', reason: 'x' }, false], ['check_change', { id: '../config' }, false],
]) assert.equal(checkArgs(tool(n), a) === null, ok, `${n} ${JSON.stringify(a)}: ${checkArgs(tool(n), a)}`);

// ---------- documents ----------
const s = sections('# T\nintro\n## A\na\n### A1\na1\n```\n## not a heading\n```\n## B\nb');
assert.deepEqual(s.heads.map((h) => h.title), ['A', 'A1', 'B']);
assert(s.heads[0].text.includes('a1') && !s.heads[0].text.includes('## B') && s.intro === '# T\nintro');

// ---------- the Core's address ----------
const { hostProblem } = await import('./settings.mjs');
for (const ok of ['192.168.1.50', '10.0.0.1', 'taphome', 'taphome-core.local']) assert.equal(hostProblem(ok), null, ok);
for (const bad of ['192.168.1000.50', '192.168.1', '192.168.1.50.', '192.168.1.1.50', '192.168. 1.50', '192.168,1.50', 'http://192.168.1.50', '192.168.1.50:80', '192.168.1.50/', '', 'a b']) assert(hostProblem(bad), bad);
assert.match(hostProblem('192.168.1000.50'), /"1000" can't be a part/);

// ---------- edits of a rule ----------
const rule = { Id: 5, Name: 'R', TriggerParameters: { Script: 'a := 1;\r\nb := 2;', OnActions: [{ x: 1 }, { x: 2 }] }, LimitingConditionTypeId: 1, LimitingConditionParameters: {}, LimitingConditionInputs: {} };
const edited = applyEdits(rule, [{ op: 'replace_text', path: '/TriggerParameters/Script', old_text: '1;\nb', new_text: '3;\nc' }, { op: 'remove', path: '/TriggerParameters/OnActions/0' },
  { op: 'set', path: '/TriggerParameters/OnActions/-', value: { x: 3 } }, { op: 'remove', path: '/LimitingConditionParameters' }]);
assert.deepEqual(edited, { Id: 5, Name: 'R', TriggerParameters: { Script: 'a := 3;\r\nc := 2;', OnActions: [{ x: 2 }, { x: 3 }] } });
assert.equal(rule.TriggerParameters.OnActions.length, 2);
for (const e of [{ op: 'set', path: '/Id', value: 1 }, { op: 'set', path: '/Priorities/5', value: 1 }, { op: 'set', path: 'Name', value: 'x' }, { op: 'set', path: '/a/b', value: 1 }, { op: 'remove', path: '/Nope' },
  { op: 'set', path: '/__proto__/x', value: 1 }, { op: 'set', path: '/TriggerParameters/OnActions/9', value: 1 }, { op: 'replace_text', path: '/TriggerParameters/Script', old_text: ':=', new_text: '' }, { op: 'set', path: '/Name' }])
  assert.throws(() => applyEdits(rule, [e]), undefined, JSON.stringify(e));
assert.deepEqual(diff({ a: 1, b: [1, 2] }, { a: 1, b: [1, 3] }), [{ path: '/b/1', from: 2, to: 3 }]);

// ---------- scripts ----------
for (const [t, line, o] of [ // line: where the error is, 0 = the Core can read it
  ['VAR a := 1;\r\nIF a > 0 AND x < 2\r\n  x := MAX(a, 2.5);\r\nELSE\r\n  x := -a;\r\nEND\r\nRETURN(x);', 0, { vars: ['x'] }],
  ['VAR t := NOW();\nWHILE t.SECOND < 5\n  t := NOW();\nLOOP\n# done', 0], ['VAR c := {1, 0x1F, 0b10};\nMODBUSR(H, 100, Int16) / 10;', 0],
  ['a := 1;', 1], ['VAR a := 1;\nb;', 2], ['b;', 0, { assume: true }], ['NOW().SECOND;', 1], ['MAX(1;', 1], ['FOO(1);', 1], ['"abc', 1], ['1 +;', 1], ['VAR a := 1\nVAR b := 2;', 2],
  ['IF 1 = 1\n  2;', 2], ['WHILE 1 = 1\n  IF 2 = 2\n    3;\n  END;\nLOOP', 4], // the Core would read that one forever
  ['CRC16("a");', 1], ['CRC16("a");', 0, { protocol: 95 }], ['SLEEP(5);', 0], ['SLEEP(5);', 1, { sleep: false }], ['ADDERROR("a");', 1, { customErrors: false }],
  ['Te := 1;', 1, { constants: ['Te'] }], ['Te + 1;', 0, { deviceVars: ['Te'] }],
]) { const r = checkScript(t, { protocol: 89, ...o }); assert.equal(r.ok ? 0 : r.line, line, `${JSON.stringify(t)}: ${JSON.stringify(r)}`); }
const script = (Script, vars = ['Te', 'Sw']) => ({ TriggerParameters: { $type: 'ScriptSmartRuleParametersV11', Script, ReadWriteVariables: vars.map((Abbreviation) => ({ Abbreviation })) } });
checkScripts(89, script('Sw := Te > 20;'));
assert.throws(() => checkScripts(89, script('Sw := 1;\r\nSw := Te >;')), /Script: line 2 \("Sw := Te >;"\): Missing value/);
assert.throws(() => checkScripts(89, script('Sw := Te > 20;', ['Sw']), script('Sw := Te > 20;')), /'Te'/); // a variable was removed
checkScripts(89, script('Sw := Te >'), script('Sw := Te > ;')); // it couldn't be read before either
const script26 = (Script) => ({ TriggerParameters: { $type: 'ScriptSmartRuleParameters', Script, ReadWriteVariables: [{ Abbreviation: 'Te' }, { Abbreviation: 'Sw' }] } });
checkScripts(104, script26('Sw := Te > 20;'));
for (const v of ['Tx', 'TriggerVariable', 'LastState']) assert.throws(() => checkScripts(104, script26(`Sw := ${v} > 20;`)), new RegExp(`'${v}'`));
const formula = (EvaluationFormula, InputVariables = [{ Abbreviation: 'Te' }]) => ({ LimitingConditionParameters: { EvaluationFormula, InputVariables } });
checkScripts(89, formula('Te < 5;'));
assert.throws(() => checkScripts(89, formula('Hu < 5;')), /the condition's formula.*'Hu'/);

// a rule with an empty list of variables: only a warning, the Core stores it and reports an error
const { missingVariables } = await import('./probe/change.mjs');
const gaps = ($type, p) => missingVariables({ TriggerParameters: { $type, ...p } }).join(' ');
const v = [{ DeviceId: 1, Abbreviation: 'V' }];
assert.equal(gaps('ScriptSmartRuleParameters', { ReadOnlyVariables: v, ReadWriteVariables: v }), '');
assert.equal(gaps('ScriptSmartRuleParameters', { ReadOnlyVariables: v }), 'nothing_written');
assert.equal(gaps('ScriptSmartRuleParameters', { EvaluationMode: 'OnUniversalTrigger' }), '');
assert.equal(gaps('ScriptSmartRuleParametersV11', { ReadWriteVariables: v }), 'nothing_read');
assert.equal(gaps('ScriptSmartRuleParametersV11', { PushButtonId: 4 }), '');
assert.equal(gaps('FormulaSmartRuleParametersV11', { InputVariables: v, OutputVariable: v[0] }), '');
assert.equal(gaps('FormulaSmartRuleParametersV13', {}), 'nothing_read nothing_written');
assert.equal(gaps('EquationSmartRuleParameters', {}), 'nothing_read');
assert.equal(gaps('DelaySmartRuleParameters', {}), '');

// ---------- requests for both kinds of Core ----------
const { valueRequest, commandRequest } = await import('./probe/action.mjs');
const { dec, enc } = await import('./probe/lib.mjs');
const wire = (r) => dec.message(enc.message({ ...r, RequestsId: 2 }, 'MessageBase'), 'MessageBase');
const dimmer = (...types) => ({ ID: 7, Name: 'x', CurrentValues: Object.fromEntries(types.map((t) => [t, { Value: 0 }])) });
const old = wire(valueRequest({}, dimmer('AnalogOutputValue', 'SwitchState'), 'SwitchState', 1));
assert.deepEqual([old.$type, old.Action, old.ProtoParameters[0].GenericValue], ['MessageDeviceAction', 'switch', true]);
const NEW = { DeviceAffectingObjects: [] }, newDimmer = dimmer('AnalogOutputValue', 'AnalogOutputValueSwitchState');
const asked = (r) => { const m = wire(r); assert.equal(m.$type, 'MessageExecuteActions'); const a = m.Actions[0].DeviceActionParameters; assert.deepEqual([a.OutputDeviceId, a.ActionOperationMode], [7, 'Manual']); return a.ValueTypeValueRequests[0]; };
assert.deepEqual(asked(valueRequest(NEW, newDimmer, 'SwitchState', 0)), { ActionType: 'Off', ValueTypeId: 8234 });
assert.deepEqual(JSON.parse(JSON.stringify(asked(valueRequest(NEW, newDimmer, 'AnalogOutputValue', 0.5)))), { ActionType: 'SetValue', ValueTypeId: 42, Parameters: { Parameters: { Value: { DoubleAsFloatValue: 0.5 } } } });
assert.equal(asked(commandRequest(newDimmer, 'Toggle')).ActionType, 'Toggle');
assert.throws(() => valueRequest(NEW, newDimmer, 'VariableState', 1), /no VariableState/);

// ---------- the device log: what caused a change ----------
const { logLines, makeIndex } = await import('./probe/lib.mjs');
const variable = (DeviceId) => ({ DeviceId, ValueTypeId: 48, Abbreviation: `V${DeviceId}` });
const model = (Id, Name, input, output) => Buffer.from(enc.message({ Id, Name, TriggerTypeId: 45, IsEnabled: true, TriggerParameters: { $type: 'ScriptSmartRuleParameters', ReadOnlyVariables: [variable(input)], ReadWriteVariables: [variable(output)], Script: '' } }, 'TriggerModel')).toString('base64');
const LONG = 'A long name, of which only the very end tells it from another rule';
const home = makeIndex({ Devices: [[5, 'Button'], [6, 'Other button'], [7, 'Light'], [8, 'Lamp']].map(([ID, Name]) => ({ ID, Name, Model: 'x' })), Ccus: [], SmartRules: [model(1, 'Press', 5, 7), model(2, 'Elsewhere', 5, 8), model(3, LONG, 5, 7)], DeviceAffectingObjects: [[1, 7], [2, 8], [3, 7]].map(([AffectingObjectId, DeviceId]) => ({ AffectingObjectId, DeviceId, AffectingObjectTypeId: 1 })) });
const by = (id, SourceDeviceId) => ({ SourceDeviceId, AffectingObjectId: { AffectingObjectId: id, AffectingObjectType: 'SmartRule' } });
const entry = (DataTypeProtobuf, HandlingStatus, Key = 48) => ({ $type: 'ValueChangedDeviceLogEntry', TapHomeTime: 1, Values: [{ Key, Value: { DataTypeProtobuf } }], HandlingStatus });
const lines = (...e) => logLines(e, home, 7);
assert.match(lines(entry(23, by(1, 6)))[0], /rule 1 "Press", from device 6 "Other button"$/);     // a new entry: the number is right
assert.match(lines(entry(18, by(1, 5)))[0], /rule 1 "Press", from device 5 "Button"$/);           // an old one that fits
assert.match(lines(entry(18, by(1, 6)))[0], /rule 1 \(its number before the upgrade/);             // an old one that doesn't
assert.match(lines(entry(18, by(2, 5)))[0], /rule 2 \(its number before the upgrade/);
assert.match(lines(entry(18, by(1, 6), 10))[0], /rule 1 "Press" \(not certain/);                   // no on/off value: can't be told
assert.match(lines(entry(18, by(1, 6), 10), entry(18, by(1, 6)))[0], /rule 1 \(its number/);     // older than an old one
assert.match(lines(entry(23, by(1, 6)), entry(18, by(1, 6), 10))[1], /rule 1 "Press", from/);   // later than a new one
assert.match(lines(entry(23, by(4294967295, 1)))[0], /rule -1 \(deleted\), from device 1 \(the clock\)$/);
assert.match(lines(entry(23, { SourceDeviceId: 7, AffectingObjectId: {} }))[0], /\[DontCare\]$/);      // by the device itself
assert.match(lines({ $type: 'ValueChangedDeviceLogEntryV1', TapHomeTime: 1, Values: [{ Key: 'SwitchState', Value: 1 }], HandlingStatus: { LastTriggerId: 1, FirstDeviceId: 5 } })[0], /rule 1 "Press", from device 5 "Button"$/);

assert(lines(entry(23, by(3, 5)))[0].includes(`rule 3 "${LONG}", from`)); // the whole name

// ---------- approval, with a pretended Core and browser ----------
const sent = [];
const PLANS = {
  control: (q) => ({ kind: 'control', actions: q.actions.map((a) => ({ target: { id: Number(a.device), name: `Light ${a.device} <b>`, where: '' }, value: { type: 'SwitchState', now: '0', to: a.value, label: '' } })) }),
  update_rule: () => ({ kind: 'update_rule', target: { id: 7, name: 'Rule' }, warnings: ['evaluated_now'], before: 'A\nB', after: 'A\n\u202eC', fields: [{ path: '/Name', from: 'x', to: 'token=abc123' }], payload: {} }),
};
parts.probe = async (tool, [step], { input }) => {
  const q = JSON.parse(input);
  if (step === 'plan') return { ok: true, text: JSON.stringify({ ...PLANS[q.kind](q), ok: true }) };
  sent.push(q);
  return { ok: true, text: JSON.stringify(q.kind === 'control' ? { ok: true, results: q.actions.map((a) => ({ name: a.target.name, ok: true, values: { SwitchState: a.value.to } })) } : { ok: true, id: 7, differs: [], errors: [] }) };
};
const http = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((done, bad) => {
  const r = request(url, { method, headers, agent: false }, async (res) => { let t = ''; for await (const c of res) t += c; done({ status: res.statusCode, text: t }); });
  r.on('error', bad); r.end(body);
});
const origin = (url) => new URL(url).origin;
const click = (url, choice) => http(url, { method: 'POST', headers: { origin: origin(url), 'accept-language': 'sk-SK,en;q=0.5' }, body: `choice=${choice}` });
const once = async (choice, start) => { // opens the page, looks at it, clicks
  let page = null, address = null;
  parts.openBrowser = async (url) => { address = url; setTimeout(async () => { page = await http(url); if (choice) await click(url, choice); }, 10); };
  const r = await start();
  return { ok: r[0], text: r[1], page, address };
};
const light = (d) => controlDevices({ actions: [{ device: d, value: 1 }], reason: 'because <script>' });
let r = await once('deny', () => light('1'));
assert(!r.ok && /DECLINED/.test(r.text) && sent.length === 0);
assert(r.page.text.includes('Light 1 &lt;b&gt;') && !r.page.text.includes('<script') && r.page.text.includes('because &lt;script&gt;'));
r = await once('once', () => light('1'));
assert(r.ok && /approved/.test(r.text) && sent.length === 1 && !existsSync(join(DATA, 'allowed-devices.json')));
r = await once('always', () => light('1'));
assert(r.ok && sent.length === 2);
r = await once('deny', () => light('1')); // no page any more
assert(r.ok && r.address === null && sent.length === 3);
r = await once('deny', () => controlDevices({ actions: [{ device: '1', value: 1 }, { device: '2', value: 1 }], reason: 'x' }));
assert(!r.ok && r.address && sent.length === 3); // one of them is not allowed yet

// who else could approve: another website, another host name, a wrong address, a wrong choice, a second click
const change = () => proposeRuleChange({ action: 'update', rule: '7', edits: [{ op: 'set', path: '/Name', value: 'y' }], reason: 'x' });
let url;
parts.openBrowser = async (u) => { url = u; };
const pending = change();
while (!url) await new Promise((d) => setTimeout(d, 5));
assert(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]{32}$/.test(url));
const post = { method: 'POST', body: 'choice=once' };
assert.equal((await http(url, post)).status, 403);
assert.equal((await http(url, { ...post, headers: { origin: 'http://evil.example' } })).status, 403);
assert.equal((await http(url, { ...post, headers: { origin: origin(url), host: 'evil.example' } })).status, 403);
assert.equal((await http(`${origin(url)}/`, { ...post, headers: { origin: origin(url) } })).status, 404);
assert.equal((await click(url, 'always')).status, 400); // only for devices
assert(!(await change())[0]); // one at a time
const list = (await checkChange({}))[1], id = /^(\S+) {2}WAITING/.exec(list)[1];
assert(!list.includes(url) && sent.length === 3);
const seen = await http(url);
assert(seen.text.includes('\ufffdC') && !seen.text.includes('\u202e'));
const [a, b] = await Promise.all([click(url, 'once'), click(url, 'once')]);
assert(/Hotovo/.test(a.text) && /Hotovo/.test(b.text) && sent.length === 4);
const done = await pending;
assert(done[0] && /^DONE/.test(done[1]) && !done[1].includes('abc123') && !done[1].includes('127.0.0.1'));
assert.match((await checkChange({ id }))[1], /^DONE/);
assert.match((await checkChange({}))[1], new RegExp(`^${id}`));
await assert.rejects(http(url)); // the page is gone
parts.openBrowser = async () => { throw new Error('no browser (this message belongs to the test)'); };
assert.match((await change())[1], /could not be opened/);
const texts = JSON.parse(readFileSync(new URL('../shared/page-texts.json', import.meta.url), 'utf8'));
const keys = (o) => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' ? keys(v).map((x) => `${k}.${x}`) : [k]));
for (const l of Object.keys(texts)) assert.deepEqual(keys(texts[l]), keys(texts.en), `page-texts.json: ${l}`);
// every warning of a plan has its text on the page
for (const w of new Set([...readFileSync(new URL('probe/change.mjs', import.meta.url), 'utf8').matchAll(/'((?:nothing|new|no|changed|evaluated)_[a-z]+)'/g)].map((m) => m[1])))
  for (const l of Object.keys(texts)) assert(texts[l].warnings[w], `page-texts.json: ${l}, ${w}`);
// the longer value names of Core 2026.1 in plain words
for (const [type, now, to, shown] of [['HueBrightnessSwitchState', 0, 1, ['Switch', 'off', 'on']], ['AnalogOutputValueSwitchState', 1, 0, ['Switch', 'on', 'off']],
  ['MultiValueSwitchStateSwitchState', 0, 1, ['Switch', 'off', 'on']], ['RealTemperatureSetPoint', 21, 22.5, ['Target temperature', '21 °C', '22.5 °C']],
  ['HueBrightness', 0.2, 0.55, ['Brightness', '20 %', '55 %']], ['MultiValueSwitchState', 0, 2, ['State', '0', '2']]]) {
  const page = decisionPage({ plan: { kind: 'control', warnings: [], actions: [{ target: { id: '1', name: 'x', where: '' }, value: { type, now, to } }] }, reason: 'x' }, 'en');
  const cells = [...page.matchAll(/<td>(.*?)<\/td>/g)].slice(1).map((m) => m[1].replace(/<[^>]*>/g, ''));
  assert.deepEqual(cells.map((c) => c.toLowerCase()), shown.map((c) => c.toLowerCase()), type);
}

// ---------- the server process ----------
for (const k of Object.keys(process.env)) if (/^TAPHOME_(ALLOW|EXT|HOST|USER|PASS|DATA)/.test(k)) delete process.env[k];
process.env.TAPHOME_ALLOW_CHANGES = '0';
const p = spawn(process.execPath, [fileURLToPath(new URL('server.mjs', import.meta.url))], { stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = new Map();
let nextId = 1, lastError = null;
createInterface({ input: p.stdout }).on('line', (l) => {
  const m = JSON.parse(l); // throws when anything but JSON gets to stdout
  if (m.id === null) lastError = m.error; else { waiting.get(m.id)?.(m); waiting.delete(m.id); }
});
const rpc = (method, params) => new Promise((r) => { const id = nextId++; waiting.set(id, r); p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result;
const text = (r) => r.content[0].text;

const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
assert.equal(init.result.protocolVersion, '2025-06-18');
assert.equal((await rpc('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-11-25');
p.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
p.stdin.write('not json\n');
assert.deepEqual((await rpc('ping')).result, {});
assert.equal(lastError.code, -32700);
const { tools } = (await rpc('tools/list')).result;
assert.deepEqual(tools.map((t) => t.name), ['find', 'explain_device', 'device_setup', 'find_problems', 'get_rule', 'history', 'read_docs']); // changes are off
assert.match(init.result.instructions, /only reads/);
assert.equal((await rpc('tools/call', { name: 'control_devices', arguments: {} })).error.code, -32602);
assert(tools.every((t) => t.annotations.readOnlyHint && t.inputSchema.additionalProperties === false));
assert.equal((await rpc('resources/list')).error.code, -32601);
assert.equal((await rpc('tools/call', { name: 'control', arguments: {} })).error.code, -32602);
assert((await call('find', { queries: ['--rules'] })).isError);

const docs = text(await call('read_docs', {}));
const names = [...docs.matchAll(/^([a-z-]+): /gm)].map((m) => m[1]);
assert(names.includes('rule-types') && !names.includes('writing') && !names.includes('protocol'));
for (const topic of names) assert(!(await call('read_docs', { topic })).isError);
assert((await call('read_docs', { topic: 'writing' })).isError);
assert((await call('read_docs', { topic: '../../../../config' })).isError);
assert.match(text(await call('read_docs', { topic: 'core-engine', section: 'default priorities' })), /PushButton/);

// before the setup the server still starts, and a call says what to do
async function firstCall(env, method = 'tools/call') {
  const p = spawn(process.execPath, [fileURLToPath(new URL('server.mjs', import.meta.url))], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env } });
  p.stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { name: 'find', arguments: { queries: ['a'] } } })}\n`);
  let out = '';
  for await (const c of p.stdout) out += c;
  const { result } = JSON.parse(out);
  return result.content ? result.content[0].text : JSON.stringify(result);
}
assert.match(await firstCall({ TAPHOME_CONFIG: 'no-such-file.json' }), /node setup\.mjs/);
assert.match(await firstCall({ TAPHOME_EXTENSION: '1', TAPHOME_DATA_DIR: DATA, TAPHOME_HOST: '192.0.1000.1', TAPHOME_USERNAME: 'x', TAPHOME_PASSWORD: 'x' }), /address of the Core is wrong.*Settings/);
assert.match(await firstCall({ TAPHOME_EXTENSION: '1', TAPHOME_HOST: '192.0.2.1', TAPHOME_USERNAME: 'x', TAPHOME_PASSWORD: '' }), /Settings > Desktop app > Extensions/);
const EXT = { TAPHOME_EXTENSION: '1', TAPHOME_DATA_DIR: DATA };
assert.match(await firstCall({ ...EXT, TAPHOME_ALLOW_CHANGES: 'true' }, 'tools/list'), /"control_devices".*"propose_rule_change".*"check_change"/);
for (const off of ['false', '', '${user_config.allow_changes}']) assert.doesNotMatch(await firstCall({ ...EXT, TAPHOME_ALLOW_CHANGES: off }, 'tools/list'), /control_devices/);
rmSync(DATA, { recursive: true });
console.log('offline tests: ok');

if (process.argv.includes('--live')) {
  const show = async (name, args, label) => {
    const t0 = Date.now(), r = await call(name, args);
    console.log(`${label}: ${r.isError ? 'ERROR' : 'ok'}, ${text(r).length} characters, ${Date.now() - t0} ms`);
    return r;
  };
  const found = text(await show('find', { queries: ['1', 'a'], include_rules: true }, 'find'));
  const dev = /^\s+(\d+)\s{2}\S/m.exec(found)[1], rule = /^\s+rule #(\d+)/m.exec(found)[1];
  assert(!(await show('explain_device', { device: dev }, 'explain_device')).isError);
  assert(!(await show('device_setup', { device: dev }, 'device_setup')).isError);
  assert(!(await show('find_problems', {}, 'find_problems')).isError);
  assert(!(await show('get_rule', { rule }, 'get_rule')).isError);
  assert(!(await show('history', { device: dev, hours: 24 }, 'history')).isError);
  const both = await Promise.all([call('find', { queries: [dev] }), call('find', { queries: [dev] })]); // queued, not mixed up
  assert(both.every((r) => !r.isError));
  const none = await show('explain_device', { device: 'zzz no such device' }, 'unknown device (an error is right)');
  assert(none.isError && /no device matches/.test(text(none)) && !/file:|\bat /.test(text(none)));
  console.log('live tests: ok');
}
p.stdin.end();
