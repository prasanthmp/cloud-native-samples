const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createConnectionMonitor, probe } = require('../health');
const { connectionArgs } = require('../connection');
const { generateCommand } = require('../generated-commands');
const { deployArgs, invokeArgs } = require('../oci');
const { createPanel } = require('../panel');
const { harness, fixture, functionId, applicationId } = require('./helpers');
const connection = { profile: 'DEV', region: 'us-ashburn-1', configFile: '/example/config', auth: 'api_key' };

function monitor(run) {
  const changes = [];
  return { changes, health: createConnectionMonitor({ settings: async () => ({ cliPath: 'oci', connection }),
    executable: async command => command, args: connectionArgs, run, changed: state => changes.push(state) }) };
}

test('connection check validates executable, profile, region, and signed namespace response', async () => {
  const calls = [];
  const { health, changes } = monitor(async (executable, args) => { calls.push({ executable, args }); return args.includes('--version') ? '3.96.3\n' : '"namespace"'; });
  assert.equal((await health.check()).mode, 'connected');
  assert.deepEqual(calls[0].args, ['--version']);
  assert.deepEqual(calls[1].args.slice(0, 8), connectionArgs(connection));
  assert.ok(calls[1].args.includes('--max-retries'));
  assert.deepEqual(changes.map(s => s.mode), ['checking', 'connected']);
});

test('connection failures distinguish missing CLI, authentication, network, and restricted permissions', async () => {
  for (const [error, mode, reason] of [
    [{ code: 'ENOENT' }, 'local', /not found/],
    [{ diagnostics: 'ServiceError NotAuthenticated 401' }, 'local', /authentication/],
    [{ code: 'ETIMEDOUT' }, 'local', /unreachable/],
    [{ diagnostics: 'NotAuthorizedOrNotFound 404' }, 'connected', /permission/]
  ]) {
    const { health } = monitor(async (_, args) => {
      if (args.includes('--version')) return '3.96.3';
      throw Object.assign(new Error('probe failed'), error);
    });
    const state = await health.check();
    assert.equal(state.mode, mode); assert.match(state.reason, reason);
  }
  for (const response of ['{}', 'null', 'warnings before JSON', '""']) {
    const { health } = monitor(async (_, args) => args.includes('--version') ? '3.96.3' : response);
    assert.equal((await health.check()).mode, 'local');
  }
});

test('retry recovers; operation permissions and a different saved connection do not disable the default connection', async () => {
  let fail = true;
  const { health } = monitor(async (_, args) => {
    if (args.includes('--version')) return '3.96.3';
    if (fail) throw Object.assign(new Error('failed'), { code: 'ETIMEDOUT' });
    return '"namespace"';
  });
  await health.check(); assert.equal(health.get().mode, 'local');
  fail = false; await health.check(true); assert.equal(health.get().mode, 'connected');
  health.reportFailure(new Error('NotAuthorizedOrNotFound'), connection);
  assert.equal(health.get().mode, 'connected');
  health.reportFailure(new Error('NotAuthenticated'), { ...connection, profile: 'OTHER' });
  assert.equal(health.get().mode, 'connected');
  health.reportFailure(new Error('NotAuthenticated'), connection);
  assert.equal(health.get().mode, 'local');
});

test('a superseded connection probe cannot overwrite a newer result', async () => {
  let finish;
  let reads = 0;
  const { health } = monitor(async (_, args) => {
    if (args.includes('--version')) return '3.96.3';
    if (++reads === 1) return new Promise(resolve => { finish = resolve; });
    throw Object.assign(new Error('expired'), { diagnostics: 'NotAuthenticated' });
  });
  const first = health.check();
  while (!finish) await new Promise(resolve => setImmediate(resolve));
  await health.check(true);
  finish('"namespace"'); await first;
  assert.equal(health.get().mode, 'local');
});

test('manual disconnect stops further probe steps and stays local until explicitly connected', async () => {
  let finishVersion;
  const calls = [];
  const { health } = monitor(async (_, args) => {
    calls.push(args);
    if (calls.length === 1) return new Promise(resolve => { finishVersion = resolve; });
    return args.includes('--version') ? '3.96.3' : '"namespace"';
  });
  const checking = health.check();
  while (!finishVersion) await new Promise(resolve => setImmediate(resolve));
  health.disconnect();
  finishVersion('3.96.3'); await checking;
  assert.equal(health.get().mode, 'local');
  assert.equal(health.get().disconnected, true);
  assert.equal(calls.length, 1); // No namespace request after disconnecting.
  await health.check(true); // Settings changes must respect manual disconnection.
  assert.equal(calls.length, 1);
  await health.connect();
  assert.equal(health.get().mode, 'connected');
  assert.equal(calls.length, 3);
});

test('connection icon toggles local/connected and restores the disconnected workspace preference', async () => fixture(async target => {
  const h = harness(target);
  await h.call('toggleConnection');
  assert.equal(h.healthCalls.length, 0); // The initial checking state can be disconnected.
  assert.equal(h.state.get('ociFunctions.disconnected'), true);
  await h.call('toggleConnection');
  assert.equal(h.healthCalls.length, 2);
  assert.equal(h.state.get('ociFunctions.disconnected'), false);
  await h.call('toggleConnection');
  assert.equal(h.healthCalls.length, 2);
  assert.equal(h.state.get('ociFunctions.disconnected'), true);
  const reopened = harness(target, { initialState: [...h.state] });
  await reopened.call('deploy');
  assert.equal(reopened.healthCalls.length, 0);
  assert.match(reopened.errors[0], /Disconnected from OCI/);
  await reopened.call('toggleConnection');
  assert.equal(reopened.healthCalls.length, 2);
  assert.equal(reopened.state.get('ociFunctions.disconnected'), false);
}));

test('a real CLI probe is bounded and reports an absent executable', async () => {
  await assert.rejects(probe(path.join(os.tmpdir(), 'oci-no-such-executable'), []), { code: 'ENOENT' });
  await assert.rejects(probe(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { timeoutMs: 50 }), { code: 'ETIMEDOUT' });
});

test('local panel has one shared indicator and hides cloud actions for all function folders', async () => fixture(async target => {
  const vscode = {
    TreeItem: class { constructor(label) { this.label = label; } }, ThemeColor: class { constructor(id) { this.id = id; } },
    ThemeIcon: class { constructor(id, color) { this.id = id; this.color = color; } },
    TreeItemCollapsibleState: { Expanded: 2, Collapsed: 1 }, Uri: { file: fsPath => ({ fsPath }) },
    EventEmitter: class { constructor() { this.event = () => {}; } fire() {} },
    window: { registerTreeDataProvider: (_, provider) => { vscode.provider = provider; return {}; } },
    workspace: { isTrusted: true, findFiles: async () => [{ fsPath: path.join(target, 'main.py') }] }
  };
  let mode = 'local', disconnected = false, reason = 'OCI CLI not found';
  createPanel(vscode, { subscriptions: [], workspaceState: { get: () => [] } }, () => ({}), new Map(),
    () => ({ mode, disconnected, reason }));
  const roots = await vscode.provider.getChildren();
  assert.equal(roots[0].label, 'OCI Connection Failed');
  assert.equal(roots[0].iconPath.id, 'error');
  assert.equal(roots[0].iconPath.color.id, 'ociFunctions.statusFailed');
  assert.equal(roots[0].command.command, 'ociFunctions.toggleConnection');
  assert.match(roots[0].tooltip, /click to connect/);
  assert.equal(roots.filter(row => row.connectionIndicator).length, 1);
  assert.equal(roots[0].collapsibleState, 2);
  const connectionActions = await vscode.provider.getChildren(roots[0]);
  assert.deepEqual(connectionActions.map(row => row.label), ['Setup OCI CLI…', 'View Logs']);
  assert.equal(connectionActions[0].command.command, 'ociFunctions.configureCLI');
  assert.equal(connectionActions[1].command.command, 'ociFunctions.viewConnectionError');
  assert.ok(!roots.some(row => row.label === 'OCI CLI not found' || row.command?.command === 'ociFunctions.configureCLI'));
  const groups = await vscode.provider.getChildren(roots.find(row => row.target === target));
  assert.deepEqual(groups.filter(row => row.command).map(row => row.label),
    ['Build Deployment ZIP', 'Generate Deployment Command', 'Generate Test Command']);
  assert.deepEqual((await vscode.provider.getChildren(groups.find(row => row.group === 'advanced'))).map(row => row.label), ['Edit Request Payload', 'Check OCI Connection']);
  for (const item of groups.filter(row => row.command)) {
    assert.ok(fs.existsSync(item.iconPath.light.fsPath));
    assert.ok(fs.existsSync(item.iconPath.dark.fsPath));
  }
  reason = 'OCI service unreachable';
  const recovery = await vscode.provider.getChildren();
  assert.equal(recovery[0].label, 'OCI Connection Failed');
  assert.deepEqual((await vscode.provider.getChildren(recovery[0])).map(row => row.label), ['Setup OCI CLI…', 'View Logs']);
  assert.ok(!recovery.some(row => row.label === 'Could not reach OCI' || row.label === 'Retry Connection'));
  const advancedGroup = groups.find(row => row.group === 'advanced');
  for (const nextMode of ['checking', 'connected', 'local']) {
    mode = nextMode;
    disconnected = nextMode === 'local';
    assert.ok(!(await vscode.provider.getChildren()).some(row => row.command?.command === 'ociFunctions.configureCLI'));
    assert.ok(!(await vscode.provider.getChildren(advancedGroup)).some(row => row.command?.command === 'ociFunctions.configureCLI'));
  }
  mode = 'connected';
  disconnected = false;
  assert.equal((await vscode.provider.getChildren())[0].label, 'OCI Connected');
  assert.ok(!(await vscode.provider.getChildren()).some(row => row.command?.command === 'ociFunctions.configureCLI'));
  assert.match((await vscode.provider.getChildren())[0].tooltip, /click to disconnect/);
  assert.equal((await vscode.provider.getChildren(roots.find(row => row.target === target)))[0].label, 'Build Deployment ZIP');
}));

test('local generation copies one command without OCI, Python, format prompts, or script files', async () => fixture(async target => {
  fs.writeFileSync(path.join(target, 'test-request.json'), '{"name":"World"}');
  const h = harness(target, { configOverrides: { cliPath: '/no/oci' } });
  for (const command of ['generateDeployCommand', 'generateTestCommand']) await h.call(command);
  assert.deepEqual(h.errors, []);
  assert.equal(h.orderedCalls.length, 0);
  assert.equal(h.healthCalls.length, 0);
  assert.equal(h.opened.length, 0);
  assert.equal(h.pickers.length, 0);
  assert.equal(h.prompts.length, 0);
  assert.equal(h.clipboard.length, 2);
  assert.match(h.clipboard[0], /^oci fn function create /);
  assert.match(h.clipboard[0], /REPLACE_APPLICATION_OCID/);
  assert.match(h.clipboard[1], /^oci fn function invoke /);
  assert.ok(h.clipboard[1].includes('{"name":"World"}'));
  assert.equal(fs.existsSync(path.join(target, 'oci-scripts')), false);
  for (const command of h.clipboard) assert.ok(h.logs.includes(command));
  assert.ok(h.logs.some(line => line.includes('Generated OCI deployment command')));
  assert.ok(h.logs.some(line => line.includes('Generated OCI test command')));
}));

test('test command generation rereads JSON and preserves clipboard on invalid JSON', async () => fixture(async target => {
  const h = harness(target);
  await h.call('generateTestCommand');
  assert.ok(h.clipboard[0].includes("--body '{}'"));
  assert.ok(h.messages[0].includes('inferred from main.py'));
  fs.writeFileSync(path.join(target, 'test-request.json'), '{"private":"latest-secret"}');
  await h.call('generateTestCommand');
  assert.ok(h.clipboard[1].includes('latest-secret'));
  fs.writeFileSync(path.join(target, 'test-request.json'), 'invalid JSON');
  await h.call('generateTestCommand');
  assert.equal(h.clipboard.length, 2);
  assert.match(h.errors[0], /invalid JSON/);
  assert.ok(!JSON.stringify([...h.state]).includes('latest-secret'));
  assert.ok(h.logs.includes(h.clipboard[1]));
  assert.equal(h.logs.filter(line => line.startsWith('oci fn ')).length, 2);
  assert.equal(h.inferenceCalls.length, 1);
}));

test('test command infers handler JSON without OCI or creating a request file', async () => fixture(async target => {
  const sample = { name: 'World', customer: { id: 'example' }, count: 1 };
  const h = harness(target, { inferred: JSON.stringify(sample), configOverrides: { cliPath: '/no/oci' } });
  await h.call('generateTestCommand');
  await h.call('generateTestCommand');
  assert.deepEqual(h.errors, []);
  assert.equal(h.clipboard.length, 2);
  assert.equal(h.inferenceCalls.length, 2); // Inspect the current handler on every generation.
  assert.equal(h.healthCalls.length, 0);
  assert.equal(h.calls.length, 0);
  assert.ok(h.orderedCalls.every(call => call.args.includes('-c') || call.args.some(arg => arg.endsWith('infer-payload.py'))));
  assert.ok(h.inferenceCalls.every(call => call.args.at(-1) === path.join(target, 'main.py')));
  for (const value of ['World', 'customer', 'example', 'count']) assert.ok(h.clipboard[0].includes(value));
  assert.ok(!/[\r\n]/.test(h.clipboard[0]));
  assert.equal(fs.existsSync(path.join(target, 'test-request.json')), false);
  assert.equal(h.prompts.length, 0);
}));

test('inference failure stops command generation without replacing the clipboard with an empty body', async () => fixture(async target => {
  const h = harness(target, { inferenceCode: 1 });
  await h.call('generateTestCommand');
  assert.equal(h.clipboard.length, 0);
  assert.match(h.errors[0], /Could not infer.*main.py/);
  assert.match(h.errors[0], /Python 3.10/);
  assert.equal(fs.existsSync(path.join(target, 'test-request.json')), false);
}));

test('a failed check hides direct cloud execution while local ZIP generation still works', async () => fixture(async target => {
  const h = harness(target, { healthError: { code: 'ENOENT' } });
  await h.call('checkConnection');
  await h.call('deploy');
  assert.match(h.errors[0], /OCI CLI not found/);
  assert.equal(h.calls.length, 0);
  await h.call('generateZip');
  assert.equal(h.calls.length, 1);
  assert.ok(h.calls[0].args.some(arg => arg.endsWith('generatezip.py')));
}));

test('generated commands use saved Object Storage and test targets without local authentication settings', () => {
  const state = { functionId, applicationId, name: 'my-function', connection,
    storage: { namespace: 'namespace', bucketName: 'ocifunctions', objectName: 'folder/function.zip' },
    testTarget: { functionId: 'other-function', connection: { ...connection, profile: 'OTHER', region: 'us-phoenix-1' } },
    keyContent: 'private-key' };
  const deploy = generateCommand({ kind: 'deploy', target: '/sample', state });
  const invoke = generateCommand({ kind: 'test', target: '/sample', state });
  assert.match(deploy, /^oci fn function update archive-function /);
  assert.ok(deploy.includes(functionId));
  assert.ok(deploy.includes('--namespace namespace --bucket-name ocifunctions --object-name folder/function.zip'));
  assert.ok(invoke.includes('other-function') && invoke.includes('--region us-phoenix-1'));
  for (const text of [deploy, invoke]) {
    assert.ok(!text.includes('--profile') && !text.includes('--auth') && !text.includes('--config-file'));
    assert.ok(!text.includes('private-key') && !text.includes('/example/config'));
    assert.ok(!/[\r\n]/.test(text));
  }
});

test('new deployment commands include runtime defaults and explicit missing-value placeholders', () => {
  const text = generateCommand({ kind: 'deploy', target: '/sample' });
  for (const value of ['REPLACE_APPLICATION_OCID', 'REPLACE_NAMESPACE', 'REPLACE_UPLOADED_ZIP_OBJECT_NAME', 'REPLACE_REGION',
    '--functions-runtime-name python312.ol9', '--memory-in-mbs 256', '--handler main.handler', '--display-name sample']) assert.ok(text.includes(value), value);
  assert.match(text, /^oci fn function create archive-function object-storage fn-update-runtime-config /);
  assert.ok(!text.includes('os object put'));
});

test('Cloud Shell quoting preserves exact argv, pretty JSON, large integers, Unicode, and shell metacharacters', { skip: process.platform === 'win32' }, () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'oci-command-'));
  try {
    const body = '{\n  "number": 9007199254740993123, "text": "café \\" quote and \\\\ path, $()"\n}';
    JSON.parse(body);
    const name = "literal' $(touch INJECTED); `touch INJECTED`";
    const state = { applicationId, name, connection };
    const source = { namespace: 'REPLACE_NAMESPACE', bucketName: 'ocifunctions', objectName: 'REPLACE_UPLOADED_ZIP_OBJECT_NAME' };
    for (const kind of ['deploy', 'test']) {
      const text = generateCommand({ kind, target: '/sample', state, payload: body });
      assert.ok(!/[\r\n]/.test(text));
      // Replace only the executable with an argv recorder; no real OCI calls.
      const command = text.replace(/^oci /, 'record_oci ');
      const script = 'record_oci() { printf "%s\\0" "$@"; }; ' + command;
      const result = spawnSync('bash', ['-c', script], { cwd: temp });
      assert.equal(result.status, 0, result.stderr.toString());
      const actual = result.stdout.toString().split('\0').slice(0, -1);
      const expected = kind === 'test' ? invokeArgs('REPLACE_FUNCTION_OCID', body)
        : deployArgs({ applicationId, name, runtime: 'python312.ol9', memory: '256', handler: 'main.handler' }, source);
      assert.deepEqual(actual, [...expected, '--region', connection.region]);
      assert.equal(fs.existsSync(path.join(temp, 'INJECTED')), false);
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('manifest hides cloud commands in Local mode and keeps creation and packaging available', () => {
  const menus = require('../package.json').contributes.menus;
  for (const name of ['deploy', 'test', 'deployAndTest', 'deployAnother', 'changeTestTarget']) {
    const command = `ociFunctions.${name}`;
    assert.equal(menus.commandPalette.find(entry => entry.command === command).when, 'ociFunctions.connected');
    if (['deploy', 'test', 'deployAndTest'].includes(name)) {
      assert.match(menus['ociFunctions.explorerMenu'].find(entry => entry.command === command).when, /ociFunctions.connected/);
    } else {
      assert.ok(!menus['ociFunctions.explorerMenu'].some(entry => entry.command === command));
    }
  }
  for (const name of ['create', 'generateZip']) {
    assert.ok(!menus.commandPalette.some(entry => entry.command === `ociFunctions.${name}`));
  }
});


test('configuration command is visible and enabled only after connection failure', () => {
  const manifest = require('../package.json');
  const command = manifest.contributes.commands.find(item => item.command === 'ociFunctions.configureCLI');
  const menu = manifest.contributes.menus.commandPalette.find(item => item.command === command.command);
  assert.equal(command.enablement, 'ociFunctions.connectionFailed');
  assert.equal(menu.when, 'ociFunctions.connectionFailed');
});
