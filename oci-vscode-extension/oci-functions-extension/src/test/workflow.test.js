const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { harness, fixture, functionId, applicationId, flag } = require('./helpers');
const { waitUntilReady } = require('../readiness');
const { resolveConnection } = require('../connection');
const { createPanel, statusStyle } = require('../panel');
const connection = { profile: 'SAVED', region: 'us-ashburn-1', configFile: '/example/config', auth: 'api_key' };
const key = target => `ociFunctions.deployment:${target}`;
const saved = { functionId, applicationId, name: 'saved-function', connection };

test('first deployment uses defaults without runtime or memory prompts', async () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', inputs: ['sample'] });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.deepEqual(h.prompts.map(p => p.prompt), ['Function display name']);
  assert.equal(flag(h.calls[1].args, '--functions-runtime-name'), 'python312.ol9');
  assert.equal(flag(h.calls[1].args, '--memory-in-mbs'), '256');
  assert.ok(h.state.get(key(target)).connection.region);
}));

test('subsequent Deploy reuses the exact target and has no setup prompts', async () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', inputs: ['sample'] });
  await h.call('deploy');
  const counts = [h.prompts.length, h.pickers.length];
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.deepEqual([h.prompts.length, h.pickers.length], counts);
  assert.equal(flag(h.calls[3].args, '--function-id'), functionId);
  assert.ok(h.calls[3].args.includes('update'));
}));

test('remembered connection is pinned even if VS Code settings change', async () => fixture(async target => {
  fs.writeFileSync(path.join(target, 'test-request.json'), '{"value":1}');
  const h = harness(target, { initialState: [[key(target), saved]], configOverrides: { profile: 'DIFFERENT', region: 'us-phoenix-1' } });
  await h.call('test');
  assert.deepEqual(h.errors, []);
  assert.equal(h.prompts.length, 0);
  assert.equal(h.inferenceCalls.length, 0);
  assert.equal(flag(h.calls[0].args, '--profile'), 'SAVED');
  assert.equal(flag(h.calls[0].args, '--region'), 'us-ashburn-1');
  assert.equal(flag(h.calls[0].args, '--config-file'), '/example/config');
}));

test('single Test rereads changed request files and remembers the folder', async () => fixture(async target => {
  const body = '{"data":{"authorization":"Basic private-value"}}';
  fs.writeFileSync(path.join(target, 'test-request.json'), body);
  const h = harness(target, { initialState: [[key(target), saved]] });
  await h.call('test');
  fs.writeFileSync(path.join(target, 'test-request.json'), '{}');
  await h.callWithoutUri('test');
  assert.deepEqual(h.errors, []);
  assert.equal(h.calls.length, 2);
  assert.equal(flag(h.calls[1].args, '--body'), '{}');
  assert.ok(!JSON.stringify([...h.state]).includes('private-value'));
  assert.ok(!h.logs.join('').includes('private-value'));
}));

test('generated sensitive input is masked and never written to disk or workspace state', async () => fixture(async target => {
  const h = harness(target, { initialState: [[key(target), saved]], inferred: '{"authorization":"example"}',
    inputs: ['{"authorization":"Basic entered-secret"}'] });
  await h.call('test');
  assert.deepEqual(h.errors, []);
  assert.equal(h.prompts[0].password, true);
  assert.equal(fs.existsSync(path.join(target, 'test-request.json')), false);
  assert.ok(!JSON.stringify([...h.state]).includes('entered-secret'));
}));

test('Test reuses a reviewed request in memory when no request file exists', async () => fixture(async target => {
  const body = '{"name":"reviewed"}';
  const h = harness(target, { initialState: [[key(target), saved]], inputs: [body] });
  await h.call('test');
  await h.call('test');
  assert.deepEqual(h.errors, []);
  assert.equal(h.prompts.length, 1);
  assert.equal(h.inferenceCalls.length, 1);
  assert.equal(h.calls.length, 2);
  for (const call of h.calls) assert.equal(flag(call.args, '--body'), body);
  assert.equal(fs.existsSync(path.join(target, 'test-request.json')), false);
}));

test('an invalid request file blocks Test even after a successful cached request', async () => fixture(async target => {
  const h = harness(target, { initialState: [[key(target), saved]], inputs: ['{}'] });
  await h.call('test');
  fs.writeFileSync(path.join(target, 'test-request.json'), 'invalid');
  await h.call('test');
  assert.equal(h.calls.length, 1);
  assert.match(h.errors[0], /invalid JSON/);
}));

test('Build Deployment ZIP only launches Python with no OCI CLI configuration', async () => fixture(async target => {
  const h = harness(target, { configOverrides: {
    cliPath: '/does-not-exist/oci', profile: '', region: '', configFile: '/does-not-exist/config'
  } });
  await h.call('generateZip');
  assert.deepEqual(h.errors, []);
  assert.equal(h.prompts.length, 0);
  assert.equal(h.pickers.length, 0);
  assert.equal(h.calls.length, 1);
  assert.ok(h.calls[0].args.some(arg => arg.endsWith('generatezip.py')));
  assert.ok(h.orderedCalls.every(call => call.args.includes('-c') || call.args.some(arg => arg.endsWith('generatezip.py'))));
  assert.ok(h.messages.some(message => message.includes('.zip')));
}));

test('invalid saved JSON blocks invocation rather than silently replacing the file', async () => fixture(async target => {
  const file = path.join(target, 'test-request.json'); fs.writeFileSync(file, 'not-json');
  const h = harness(target, { initialState: [[key(target), saved]] });
  await h.call('test');
  assert.equal(h.calls.length, 0);
  assert.match(h.errors[0], /invalid JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'not-json');
}));

test('Deploy to Another Target uses the new selection and leaves the old target on cancel', async () => fixture(async target => {
  const h = harness(target, { initialState: [[key(target), saved]], mode: 'Create new function', inputs: ['us-phoenix-1', 'another-function'] });
  await h.call('deployAnother');
  assert.deepEqual(h.errors, []);
  assert.equal(flag(h.calls[1].args, '--region'), 'us-phoenix-1');
  assert.equal(h.state.get(key(target)).name, 'another-function');
  const canceled = harness(target, { initialState: [[key(target), saved]], pickAnswers: { 'OCI CLI profile for this target': [undefined] } });
  await canceled.call('deployAnother');
  assert.equal(canceled.calls.length, 0);
  assert.deepEqual(canceled.state.get(key(target)), saved);
}));

test('Advanced Options stores only defaults and applies them to new functions', async () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', inputs: ['python312.ol9', '512', 'main.handler', 'sample'] });
  await h.call('advanced');
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.equal(flag(h.calls[1].args, '--memory-in-mbs'), '512');
  assert.equal(h.state.get(key(target)).defaults.memory, '512');
}));

test('archive preflight failure never submits a deployment', async () => fixture(async target => {
  const h = harness(target, { initialState: [[key(target), saved]], headError: true });
  await h.call('deploy');
  assert.equal(h.errors.length, 1);
  assert.equal(h.calls.length, 1); // packaging only
  assert.deepEqual(h.state.get(key(target)), saved);
}));

test('Deploy and Invoke waits for work-request success before invoking', async () => fixture(async target => {
  fs.writeFileSync(path.join(target, 'test-request.json'), '{}');
  const h = harness(target, { initialState: [[key(target), saved]],
    responses: [{}, { stdout: JSON.stringify({ data: { id: functionId }, 'opc-work-request-id': 'work-id' }) }] });
  await h.call('deployAndTest');
  assert.deepEqual(h.errors, []);
  assert.equal(h.prompts.length, 0);
  assert.equal(h.pickers.length, 0);
  assert.equal(h.inferenceCalls.length, 0);
  assert.equal(h.workCalls.length, 1);
  const invoke = h.calls.find(c => c.args.includes('invoke'));
  assert.ok(invoke);
  assert.ok(h.orderedCalls.findIndex(c => c.args === h.workCalls[0].args) < h.orderedCalls.findIndex(c => c.args === invoke.args));
  assert.equal(h.state.get(key(target)).status, 'Ready');
}));

test('failed asynchronous deployment is never invoked', async () => fixture(async target => {
  fs.writeFileSync(path.join(target, 'test-request.json'), '{}');
  const h = harness(target, { initialState: [[key(target), saved]], workStates: [{ status: 'FAILED' }],
    responses: [{}, { stdout: JSON.stringify({ data: { id: functionId }, 'opc-work-request-id': 'failed-work' }) }] });
  await h.call('deployAndTest');
  assert.equal(h.errors.length, 1);
  assert.match(h.errors[0], /work request FAILED/);
  assert.ok(!h.calls.some(c => c.args.includes('invoke')));
}));

test('readiness waits through pending work and fails on timeout without reading an old ACTIVE function', async () => {
  let time = 0, polls = 0, reads = 0;
  const base = { functionId, workRequestId: 'work', timeoutMs: 5, intervalMs: 1,
    now: () => time, sleep: async ms => { time += ms; },
    readFunction: async () => { reads++; return { 'lifecycle-state': 'ACTIVE' }; } };
  const result = await waitUntilReady({ ...base, readWorkRequest: async () => ({ status: ++polls > 2 ? 'SUCCEEDED' : 'IN_PROGRESS' }) });
  assert.equal(result.functionId, functionId); assert.equal(reads, 1); assert.equal(polls, 3);
  reads = 0; time = 0;
  await assert.rejects(waitUntilReady({ ...base, readWorkRequest: async () => ({ status: 'IN_PROGRESS' }) }), /Timed out/);
  assert.equal(reads, 0);
});

test('connection resolution captures CLI defaults without storing private keys', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'oci-profile-'));
  try {
    fs.mkdirSync(path.join(temp, '.oci'));
    fs.writeFileSync(path.join(temp, '.oci/config'), '[DEFAULT]\nregion=us-ashburn-1\nkey_content=PRIVATE\n[DEV]\nregion=us-phoenix-1\n');
    fs.writeFileSync(path.join(temp, '.oci/oci_cli_rc'), '[OCI_CLI_SETTINGS]\ndefault_profile=DEV\n');
    const resolved = await resolveConnection({ get: (_, fallback) => fallback }, {}, temp);
    assert.equal(resolved.profile, 'DEV'); assert.equal(resolved.region, 'us-phoenix-1');
    assert.ok(!JSON.stringify(resolved).includes('PRIVATE'));
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('Functions panel shows deployment details and working actions', async () => fixture(async target => {
  class TreeItem { constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState; } }
  const vscode = { TreeItem, ThemeColor: class { constructor(id) { this.id = id; } },
    ThemeIcon: class { constructor(id, color) { this.id = id; this.color = color; } },
    TreeItemCollapsibleState: { Collapsed: 1, Expanded: 2 }, Uri: { file: fsPath => ({ fsPath }) },
    EventEmitter: class { constructor() { this.event = () => {}; } fire() {} },
    window: { registerTreeDataProvider: (_, provider) => { vscode.provider = provider; return {}; } },
    workspace: { isTrusted: true, findFiles: async () => [{ fsPath: path.join(target, 'main.py') }] } };
  createPanel(vscode, { subscriptions: [], workspaceState: { get: () => [] } }, () => saved, new Map());
  const roots = await vscode.provider.getChildren();
  assert.equal(roots[0].label, 'OCI Connected');
  assert.equal(roots[0].command.command, 'ociFunctions.toggleConnection');
  const items = await vscode.provider.getChildren(roots[1]);
  assert.deepEqual(items.map(i => i.label), ['Build Deployment ZIP', 'Deploy', 'Invoke Function', 'Deploy and Invoke', 'View Function Logs', 'Deployment Details', 'More Actions']);
  const parameters = await vscode.provider.getChildren(items.find(i => i.group === 'parameters'));
  assert.deepEqual(parameters.map(i => i.label), ['Status: Not deployed', 'Function: saved-function', `Application: ${applicationId}`, 'Compartment: Not selected', `Function ID: ${functionId.length > 32 ? functionId.slice(0, 18) + '…' + functionId.slice(-8) : functionId}`, 'Profile: SAVED', 'Region: us-ashburn-1', 'Invocation target: saved-function', 'Invocation profile: SAVED', 'Invocation region: us-ashburn-1']);
  const commands = items.filter(i => i.command);
  assert.deepEqual(commands.map(i => i.label), ['Build Deployment ZIP', 'Deploy', 'Invoke Function', 'Deploy and Invoke', 'View Function Logs']);
  assert.equal(commands.find(i => i.label === 'Deploy and Invoke').command.command, 'ociFunctions.deployAndTest');
  const advanced = await vscode.provider.getChildren(items.find(i => i.group === 'advanced'));
  assert.deepEqual(advanced.map(i => i.label), ['New Function Defaults…', 'Deploy to Another Target…', 'Select Invocation Target…', 'Configure ZIP Cleanup…', 'Edit Request Payload', 'Check OCI Connection']);
  for (const item of [...commands, ...advanced]) assert.equal(item.command.arguments[0].fsPath, target);
  assert.equal(commands.find(i => i.label === 'Build Deployment ZIP').command.command, 'ociFunctions.generateZip');
  assert.equal(advanced.find(i => i.label === 'Edit Request Payload').command.arguments[0].fsPath, target);
  assert.ok(![...commands, ...advanced].some(i => i.command.command === 'ociFunctions.runAgain'));
  assert.equal(parameters.find(i => i.label.startsWith('Status:')).iconPath.id, 'clock');
  for (const item of advanced) assert.ok(item.iconPath.id);
  for (const item of commands) {
    assert.ok(fs.existsSync(item.iconPath.light.fsPath));
    assert.ok(fs.existsSync(item.iconPath.dark.fsPath));
  }
  for (const item of advanced) assert.equal(item.iconPath.color, undefined);
  for (const item of items.filter(i => i.group)) assert.equal(item.iconPath.color, undefined);
  assert.match(roots[1].tooltip, /Profile: SAVED/);
  assert.equal(roots[1].description, 'Not deployed');
  assert.equal(roots[1].iconPath.color.id, 'ociFunctions.statusNotReady');
  saved.status = 'Ready';
  assert.equal((await vscode.provider.getChildren())[1].iconPath.color.id, 'ociFunctions.statusReady');
  saved.status = 'Failed';
  assert.equal((await vscode.provider.getChildren())[1].iconPath.color.id, 'ociFunctions.statusFailed');
  delete saved.status;
}));

test('changing the test target never changes the remembered deployment target', async () => fixture(async target => {
  fs.writeFileSync(path.join(target, 'test-request.json'), '{}');
  const otherId = 'ocid1.fnfunc.oc1.test.other';
  const h = harness(target, { initialState: [[key(target), saved]], inputs: ['us-phoenix-1'],
    functions: [{ id: otherId, 'display-name': 'other-function', 'lifecycle-state': 'ACTIVE' }] });
  await h.call('changeTestTarget');
  assert.deepEqual(h.errors, []);
  assert.equal(h.state.get(key(target)).functionId, functionId);
  assert.equal(h.state.get(key(target)).testTarget.functionId, otherId);
  await h.call('test');
  assert.deepEqual(h.errors, []);
  assert.equal(flag(h.calls[0].args, '--function-id'), otherId);
  assert.equal(flag(h.calls[0].args, '--region'), 'us-phoenix-1');
  assert.equal(h.state.get(key(target)).functionId, functionId);
}));


test('status colors distinguish ready, pending, and failed without marking Not ready green', () => {
  for (const value of ['Ready', 'ACTIVE', ' ready ']) assert.equal(statusStyle(value).color, 'ociFunctions.statusReady');
  for (const value of ['Not ready', 'Not deployed', 'Working', 'Deployment submitted', 'UPDATING']) assert.equal(statusStyle(value).color, 'ociFunctions.statusNotReady');
  for (const value of ['Failed', 'ERROR', 'CANCELED', 'Timed out']) assert.equal(statusStyle(value).color, 'ociFunctions.statusFailed');
});


test('Deploy and Invoke rejects missing defaults before deployment without prompts', async () => fixture(async target => {
  const cases = [
    { state: {}, body: '{}', error: /saved deployment target/ },
    { state: { ...saved, connection: { ...connection, region: '' } }, body: '{}', error: /saved deployment target and region/ },
    { state: saved, error: /requires test data.json/ },
    { state: saved, body: 'invalid', error: /invalid JSON/ },
    { state: saved, body: JSON.stringify('x'.repeat(6 * 1024 * 1024)), error: /6 MB/ }
  ];
  for (const item of cases) {
    const file = path.join(target, 'test-request.json');
    if (item.body === undefined) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, item.body);
    const h = harness(target, { initialState: [[key(target), item.state]] });
    await h.call('deployAndTest');
    assert.equal(h.errors.length, 1);
    assert.match(h.errors[0], item.error);
    assert.equal(h.prompts.length, 0);
    assert.equal(h.pickers.length, 0);
    assert.equal(h.orderedCalls.length, 0);
    assert.deepEqual(h.state.get(key(target)), item.state);
  }
}));

test('Deploy and Invoke uses the latest JSON and deployment target, ignoring separate test target', async () => fixture(async target => {
  const file = path.join(target, 'test-request.json');
  fs.writeFileSync(file, '{"value":1}');
  const h = harness(target, { initialState: [[key(target), { ...saved,
    testTarget: { functionId: 'ocid1.fnfunc.oc1.test.other', connection } }]] });
  await h.call('deployAndTest');
  fs.writeFileSync(file, '{"value":2}');
  await h.call('deployAndTest');
  assert.deepEqual(h.errors, []);
  const invocations = h.calls.filter(call => call.args.includes('invoke'));
  assert.equal(invocations.length, 2);
  assert.equal(flag(invocations[0].args, '--body'), '{"value":1}');
  assert.equal(flag(invocations[1].args, '--body'), '{"value":2}');
  for (const call of invocations) assert.equal(flag(call.args, '--function-id'), functionId);
  assert.equal(h.prompts.length, 0);
  assert.equal(h.pickers.length, 0);
}));

test('Deploy and Invoke requires an unambiguous local folder without opening a picker', async () => fixture(async target => {
  const h = harness(target);
  await h.callWithoutUri('deployAndTest');
  assert.match(h.errors[0], /Select a function folder/);
  assert.equal(h.orderedCalls.length, 0);
}));

test('panel abbreviates copyable identifiers, exposes target differences and status age, and provides an empty state', async () => fixture(async target => {
  const longId = 'ocid1.fnfunc.oc1.region.' + 'a'.repeat(60);
  const state = { ...saved, functionId: longId, status: 'Ready', statusCheckedAt: new Date(Date.now() - 5 * 60000).toISOString(),
    testTarget: { functionId: longId + 'other', name: 'other-function', connection } };
  const vscode = {
    TreeItem: class { constructor(label, collapsibleState) { Object.assign(this, { label, collapsibleState }); } },
    ThemeIcon: class { constructor(id, color) { Object.assign(this, { id, color }); } },
    ThemeColor: class { constructor(id) { this.id = id; } },
    TreeItemCollapsibleState: { Collapsed: 1 }, Uri: { file: fsPath => ({ fsPath }) },
    EventEmitter: class { constructor() { this.event = () => {}; } fire() {} },
    window: { registerTreeDataProvider: (_, provider) => { vscode.provider = provider; return {}; } },
    workspace: { isTrusted: true, findFiles: async () => [{ fsPath: path.join(target, 'main.py') }] }
  };
  let mode = 'connected';
  createPanel(vscode, { subscriptions: [], workspaceState: { get: () => [] } }, () => state, new Map(), () => ({ mode }));
  const roots = await vscode.provider.getChildren();
  assert.match(roots[1].description, /Ready · checked 5 min ago/);
  const rows = await vscode.provider.getChildren(roots[1]);
  const invoke = rows.find(row => row.command?.command === 'ociFunctions.test');
  assert.equal(invoke.description, 'Target: other-function');
  assert.ok(invoke.tooltip.includes(longId + 'other'));
  const details = rows.find(row => row.group === 'parameters');
  assert.equal(details.collapsibleState, 1);
  const fields = await vscode.provider.getChildren(details);
  const id = fields.find(row => row.contextValue === 'ociFunctions.functionOcid');
  assert.ok(id.label.length < longId.length);
  assert.equal(id.tooltip, longId);
  assert.equal(id.target, target);
  assert.ok(fields.some(row => row.contextValue === 'ociFunctions.applicationOcid'));
  delete state.statusCheckedAt;
  assert.equal((await vscode.provider.getChildren(details))[0].description, 'Last check time unknown');
  mode = 'local';
  vscode.workspace.findFiles = async () => [];
  const empty = await vscode.provider.getChildren();
  assert.deepEqual(empty.filter(row => row.command || row.label === 'No functions found').map(row => row.label), ['OCI Connection Failed', 'No functions found', 'Create Python Function…']);
  assert.equal(empty[0].description, 'Click to retry');
  assert.equal(empty.at(-1).command.command, 'ociFunctions.create');
}));

test('identifier copy actions use the selected folder and work while disconnected', async () => fixture(async target => {
  const h = harness(target, { initialState: [[key(target), saved], ['ociFunctions.disconnected', true]] });
  await h.call('copyFunctionOcid', { target });
  await h.call('copyApplicationOcid', { target });
  assert.deepEqual(h.clipboard, [functionId, applicationId]);
  assert.deepEqual(h.errors, []);
  assert.equal(h.calls.length, 0);
  await h.call('copyFunctionOcid', {});
  assert.match(h.errors[0], /Select an identifier/);
  assert.deepEqual(h.clipboard, [functionId, applicationId]);
}));
