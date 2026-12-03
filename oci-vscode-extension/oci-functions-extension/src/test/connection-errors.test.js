const { test } = require('node:test');
const assert = require('node:assert/strict');
const { connectionFailure, formatConnectionError } = require('../connection-errors');
const { createConnectionMonitor } = require('../health');
const { createPanel } = require('../panel');
const { harness, fixture } = require('./helpers');
const connection = { profile: 'DEV', region: 'us-ashburn-1', auth: 'api_key', configFile: '/example/config', profiles: ['OTHER'] };
const monitor = (run, selected = connection) => createConnectionMonitor({ settings: async () => ({ cliPath: 'oci', connection: selected }),
  executable: async value => value, args: () => [], run });

test('connection errors offer specific actions only for supported causes', () => {
  for (const [message, kind, label] of [
    ['OCI CLI not found', 'cliMissing', 'Install OCI CLI'],
    ['ConfigFileNotFound', 'configMissing', 'Set Up OCI CLI'],
    ['Profile DEV not found', 'profileMissing', 'Select Existing Profile…'],
    ['region is required', 'regionMissing', 'Configure Region…'],
    ['NotAuthenticated 401', 'authentication', 'Review Authentication…'],
    ['ENOTFOUND', 'network', 'Retry Connection'],
    ['NotAuthorizedOrNotFound 404', 'permission', 'View Logs'],
    ['unexpected result', 'unknown', 'Retry Connection']
  ]) {
    const failure = connectionFailure(new Error(message), connection, 'Read Object Storage namespace');
    assert.equal(failure.kind, kind);
    assert.equal(failure.action.label, label);
    assert.equal(failure.profile, 'DEV');
    assert.equal(failure.region, 'us-ashburn-1');
    assert.ok(Number.isFinite(Date.parse(failure.checkedAt)));
    if (kind === 'authentication') assert.ok(!failure.message.includes('expired'));
  }
  const failure = connectionFailure(new Error('Profile DEV not found'), { ...connection, profiles: [] });
  assert.equal(failure.action.label, 'Set Up OCI CLI');
});

test('diagnostics never retain raw output, headers, tokens, keys, or arbitrary service fields', () => {
  const failure = connectionFailure({ message: 'NotAuthenticated', diagnostics: JSON.stringify({ code: 'NotAuthenticated',
    authorization: 'Bearer private-token', pass_phrase: 'private-pass', key_file: 'private-path',
    request: { body: 'private-payload' }, private_key: '-----BEGIN PRIVATE KEY-----private-key-material' }) }, connection);
  const text = JSON.stringify(failure) + formatConnectionError(failure);
  for (const secret of ['private-token', 'private-pass', 'private-path', 'private-payload', 'private-key-material']) assert.ok(!text.includes(secret));
  assert.match(text, /NotAuthenticated/);
  assert.match(text, /Failed step/);
  assert.match(text, /Next step/);
  const unknown = connectionFailure({ code: 'private-code-value', message: 'private-message-value' }, connection);
  assert.equal(unknown.code, 'Not available');
  assert.ok(!JSON.stringify(unknown).includes('private-'));
});

test('missing config, profile, and region are detected before making an OCI service request', async () => {
  for (const [selected, kind] of [
    [{ ...connection, configPresent: false }, 'configMissing'],
    [{ ...connection, configPresent: true, profiles: ['OTHER'] }, 'profileMissing'],
    [{ ...connection, region: '' }, 'regionMissing']
  ]) {
    let calls = 0;
    const health = monitor(async () => { calls++; return '3.96.3'; }, selected);
    const state = await health.check();
    assert.equal(state.failure.kind, kind);
    assert.equal(state.failure.step, 'Validate connection settings');
    assert.equal(calls, 1);
  }
  const principal = monitor(async (_, args) => args.includes('--version') ? '3.96.3' : '"namespace"',
    { ...connection, auth: 'instance_principal', configPresent: false, profiles: [] });
  assert.equal((await principal.check()).mode, 'connected');
});

test('retry preserves the last failure until success, and manual disconnect clears it', async () => {
  let attempt = 0, finish;
  const health = monitor(async (_, args) => {
    if (args.includes('--version')) return '3.96.3';
    if (++attempt === 1) throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' });
    return new Promise(resolve => { finish = resolve; });
  });
  await health.check();
  const failure = health.get().failure;
  const pending = health.connect();
  while (!finish) await new Promise(resolve => setImmediate(resolve));
  assert.equal(health.get().mode, 'checking');
  assert.deepEqual(health.get().failure, failure);
  finish('"namespace"');
  await pending;
  assert.equal(health.get().mode, 'connected');
  assert.equal(health.get().failure, undefined);
  assert.equal(health.get().warning, undefined);
  health.reportFailure(new Error('NotAuthenticated'), connection);
  assert.equal(health.get().failure.kind, 'authentication');
  health.disconnect();
  assert.equal(health.get().disconnected, true);
  assert.equal(health.get().failure, undefined);
});

test('restricted permissions remain connected with details, and clear after a successful check', async () => {
  let restricted = true;
  const health = monitor(async (_, args) => {
    if (args.includes('--version')) return '3.96.3';
    if (restricted) throw new Error('NotAuthorizedOrNotFound 404');
    return '"namespace"';
  });
  await health.check();
  assert.equal(health.get().mode, 'connected');
  assert.equal(health.get().warning.kind, 'permission');
  assert.equal(health.get().failure, undefined);
  restricted = false;
  await health.check(true);
  assert.equal(health.get().warning, undefined);
});

test('failed checks stay silent and their redacted details open in a text document', () => fixture(async target => {
  const h = harness(target, { healthError: { diagnostics: 'NotAuthenticated token=private-secret' } });
  await h.call('checkConnection');
  assert.deepEqual(h.messages, []);
  await h.call('viewConnectionError');
  assert.equal(h.documents[0].language, 'plaintext');
  assert.match(h.documents[0].content, /Authentication failed/);
  assert.match(h.documents[0].content, /Read OCI CLI version/);
  assert.ok(!h.documents[0].content.includes('private-secret'));
}));

test('Configure Region saves the workspace default and checks the connection', () => fixture(async target => {
  const h = harness(target, { workspaceFolders: [{ uri: { fsPath: target } }], inputs: ['us-phoenix-1'] });
  await h.call('configureRegion');
  assert.deepEqual(h.configUpdates, [{ key: 'region', value: 'us-phoenix-1', scope: 3 }]);
  assert.equal(h.healthCalls.length, 2);
  assert.deepEqual(h.errors, []);
}));

test('the panel distinguishes failed, retrying, restricted, connected, and manually disconnected states', async () => {
  let provider;
  const vscode = {
    TreeItem: class { constructor(label) { this.label = label; } },
    ThemeIcon: class { constructor(id, color) { Object.assign(this, { id, color }); } },
    ThemeColor: class { constructor(id) { this.id = id; } },
    TreeItemCollapsibleState: { Collapsed: 1, Expanded: 2 }, Uri: { file: fsPath => ({ fsPath }) },
    EventEmitter: class { constructor() { this.event = () => {}; } fire() {} },
    window: { registerTreeDataProvider: (_, value) => { provider = value; return {}; } },
    workspace: { isTrusted: true, findFiles: async () => [] }
  };
  const failure = connectionFailure(new Error('NotAuthenticated'), connection, 'Read Object Storage namespace');
  let state = { mode: 'local', connection, failure };
  createPanel(vscode, { subscriptions: [], workspaceState: { get: () => [] } }, () => ({}), new Map(), () => state);
  let rows = await provider.getChildren();
  assert.equal(rows[0].label, 'OCI Connection Failed');
  assert.equal(rows[0].collapsibleState, 2);
  assert.ok(!JSON.stringify(rows).includes('Profile: DEV'));
  assert.ok(!JSON.stringify(rows).includes('Authentication failed'));
  assert.deepEqual((await provider.getChildren(rows[0])).map(row => row.label), ['Setup OCI CLI…', 'View Logs']);
  state = { mode: 'checking', connection, failure };
  rows = await provider.getChildren();
  assert.equal(rows[0].label, 'Retrying OCI connection…');
  assert.deepEqual((await provider.getChildren(rows[0])).map(row => row.label), ['View Logs']);
  assert.ok(!JSON.stringify(rows).includes('Authentication failed'));
  state = { mode: 'connected', connection };
  rows = await provider.getChildren();
  assert.equal(rows[0].label, 'OCI Connected');
  assert.deepEqual(await provider.getChildren(rows[0]), []);
  state = { mode: 'connected', connection, warning: connectionFailure(new Error('Forbidden 403'), connection) };
  rows = await provider.getChildren();
  assert.equal(rows[0].label, 'OCI Connected');
  assert.match(rows[0].description, /Limited access/);
  assert.deepEqual((await provider.getChildren(rows[0])).map(row => row.label), ['View Logs']);
  assert.ok(!JSON.stringify(rows).includes('OCI responded'));
  state = { mode: 'local', disconnected: true, connection };
  rows = await provider.getChildren();
  assert.equal(rows[0].label, 'OCI Disconnected');
  assert.deepEqual(await provider.getChildren(rows[0]), []);
});

test('region prompt cancellation leaves workspace settings and connection untouched', () => fixture(async target => {
  const h = harness(target, { workspaceFolders: [{ uri: { fsPath: target } }] });
  await h.call('configureRegion');
  assert.deepEqual(h.configUpdates, []);
  assert.deepEqual(h.healthCalls, []);
}));


test('connection resolution reports config and profile availability without credential contents', () => fixture(async target => {
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const { resolveConnection } = require('../connection');
  const config = { get: (key, fallback) => key === 'profile' ? 'DEV' : fallback };
  let selected = await resolveConnection(config, {}, target);
  assert.equal(selected.configPresent, false);
  assert.deepEqual(selected.profiles, []);
  await fs.mkdir(path.join(target, '.oci'));
  await fs.writeFile(path.join(target, '.oci/config'), '[DEFAULT]\n[DEV]\nuser=private-user\nregion=us-phoenix-1\n');
  selected = await resolveConnection(config, {}, target);
  assert.equal(selected.configPresent, true);
  assert.deepEqual(selected.profiles, ['DEV']);
  assert.equal(selected.region, 'us-phoenix-1');
  assert.ok(!JSON.stringify(selected).includes('private-user'));
}));

test('HTTP status classification uses status evidence rather than unrelated numbers', () => {
  const unrelated = connectionFailure(new Error('Resource reference 404 could not be processed'), connection);
  assert.equal(unrelated.kind, 'unknown');
  const unauthorized = connectionFailure({ message: 'Service request failed', statusCode: 401 }, connection);
  assert.equal(unauthorized.kind, 'authentication');
  assert.equal(unauthorized.code, 'HTTP 401');
  const restricted = connectionFailure({ diagnostics: '{"status":403}' }, connection);
  assert.equal(restricted.kind, 'permission');
  assert.equal(restricted.code, 'HTTP 403');
  const invalidStatus = connectionFailure({ status: 123456789 }, connection);
  assert.equal(invalidStatus.code, 'Not available');
  assert.ok(!JSON.stringify(invalidStatus).includes('123456789'));
});

test('each new connection failure reopens its actions without selecting or focusing the row', async () => {
  let provider, state = { mode: 'checking' };
  const reveals = [], subscriptions = [];
  const view = { reveal: async (item, options) => reveals.push({ item, options }), dispose() {} };
  const vscode = {
    TreeItem: class { constructor(label) { this.label = label; } },
    ThemeIcon: class { constructor(id, color) { Object.assign(this, { id, color }); } },
    ThemeColor: class { constructor(id) { this.id = id; } },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 }, Uri: { file: fsPath => ({ fsPath }) },
    EventEmitter: class { constructor() { this.event = () => {}; } fire() {} },
    window: { createTreeView: (_, options) => { provider = options.treeDataProvider; return view; },
      registerTreeDataProvider: () => { throw new Error('Do not register the view twice'); } },
    workspace: { isTrusted: false }
  };
  const panel = createPanel(vscode, { subscriptions, workspaceState: { get: () => [] } }, () => ({}), new Map(), () => state);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  state = { mode: 'local', failure: connectionFailure(new Error('NotAuthenticated'), connection) };
  panel.refresh();
  await flush();
  assert.equal(reveals.length, 1);
  assert.equal(reveals[0].item.collapsibleState, 2);
  assert.deepEqual(reveals[0].options, { expand: true, select: false, focus: false });
  const children = await provider.getChildren(reveals[0].item);
  assert.deepEqual(children.map(item => item.label), ['Setup OCI CLI…', 'View Logs']);
  assert.equal(provider.getParent(children[0]), reveals[0].item);
  assert.equal(provider.getParent(reveals[0].item), undefined);
  panel.refresh();
  await flush();
  assert.equal(reveals.length, 1); // Allow a user to collapse it until another failure.
  state = { mode: 'checking', failure: state.failure };
  panel.refresh();
  state = { mode: 'local', failure: connectionFailure(new Error('ETIMEDOUT'), connection) };
  panel.refresh();
  await flush();
  assert.equal(reveals.length, 2);
  state = { mode: 'local', disconnected: true };
  panel.refresh();
  await flush();
  assert.equal(reveals.length, 2);
  state = { mode: 'local', failure: connectionFailure(new Error('NotAuthenticated'), connection) };
  panel.refresh();
  state = { mode: 'connected' };
  await flush();
  assert.equal(reveals.length, 2); // A stale refresh must not reopen a recovered connection.
  assert.ok(subscriptions.includes(view));
});
