const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { harness, fixture, functionId, flag } = require('./helpers');
const { createPanel } = require('../panel');
const { scaffold } = require('../scaffold');
const connection = { profile: 'DEV', region: 'us-ashburn-1', configFile: '/example/config', auth: 'api_key' };
const stateKey = target => `ociFunctions.deployment:${target}`;
const saved = { functionId, name: 'sample', connection };

test('default templates always create test data.json with the requested sample', async () => fixture(async root => {
  const target = path.join(root, 'default-template');
  await scaffold(target, 'default', path.resolve(__dirname, '../scripts'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(target, 'test data.json'), 'utf8')), { name: 'Oracle cloud' });
  assert.equal(fs.existsSync(path.join(target, 'test-request.json')), false);
  const instructions = fs.readFileSync(path.join(target, 'README.txt'), 'utf8');
  assert.match(instructions, /Build Deployment ZIP/);
  assert.match(instructions, /Run Invoke Function/);
  assert.match(instructions, /More Actions/);
  fs.writeFileSync(path.join(target, 'build', `${path.basename(target)}.zip`), 'mock archive');
  const h = harness(target, { initialState: [[stateKey(target), saved]] });
  await h.call('deployAndTest');
  assert.deepEqual(h.errors, []);
  assert.deepEqual(JSON.parse(flag(h.calls.find(call => call.args.includes('invoke')).args, '--body')), { name: 'Oracle cloud' });
  assert.equal(h.prompts.length, 0);
  assert.equal(h.pickers.length, 0);
}));

test('Test, Edit Request Payload, and generated test commands prefer test data.json to legacy payloads', async () => fixture(async target => {
  const primary = path.join(target, 'test data.json');
  fs.writeFileSync(primary, '{"name":"Oracle cloud"}');
  fs.writeFileSync(path.join(target, 'test-request.json'), '{"name":"old"}');
  const h = harness(target, { initialState: [[stateKey(target), saved]] });
  await h.call('test');
  assert.deepEqual(h.errors, []);
  assert.equal(flag(h.calls[0].args, '--body'), '{"name":"Oracle cloud"}');
  await h.call('editRequest');
  assert.equal(h.opened.at(-1), primary);
  await h.call('generateTestCommand');
  assert.match(h.clipboard.at(-1), /Oracle cloud/);
  fs.writeFileSync(primary, 'invalid');
  const before = h.calls.length;
  await h.call('deployAndTest');
  assert.match(h.errors.at(-1), /invalid JSON/);
  assert.equal(h.calls.length, before);
}));

test('all tree command rows show colored progress only for the matching command and folder', async () => fixture(async target => {
  const operations = new Map();
  const vscode = {
    TreeItem: class { constructor(label) { this.label = label; } },
    ThemeColor: class { constructor(id) { this.id = id; } },
    ThemeIcon: class { constructor(id, color) { this.id = id; this.color = color; } },
    Uri: { file: fsPath => ({ fsPath }) },
    EventEmitter: class { constructor() { this.event = () => {}; } fire() {} },
    workspace: {},
    TreeItemCollapsibleState: { Expanded: 2, Collapsed: 1 },
    window: { registerTreeDataProvider: (_, provider) => { vscode.provider = provider; return {}; } }
  };
  createPanel(vscode, { subscriptions: [] }, () => saved, new Map(), () => ({ mode: 'connected' }), operations);
  for (const group of [undefined, 'advanced']) {
    const items = (await vscode.provider.getChildren({ target, group })).filter(row => row.command);
    for (const item of items) {
      const command = item.command.command;
      const key = JSON.stringify([target, command]);
      operations.set(key, { phase: 'Reading function logs' });
      const current = (await vscode.provider.getChildren({ target, group })).filter(row => row.command);
      const active = current.find(row => row.command.command === command);
      assert.equal(active.description, 'Reading function logs');
      assert.equal(active.iconPath.id, 'sync~spin');
      assert.equal(active.iconPath.color.id, 'ociFunctions.statusWorking');
      assert.ok(current.filter(row => row !== active).every(row => row.description === undefined));
      const other = await vscode.provider.getChildren({ target: path.join(target, 'other'), group });
      assert.ok(other.every(row => row.description === undefined));
      operations.delete(key);
      const idle = (await vscode.provider.getChildren({ target, group })).find(row => row.command.command === command);
      assert.equal(idle.description, undefined);
      assert.notEqual(idle.iconPath.id, 'sync~spin');
    }
  }
}));

test('command lifecycle publishes actual steps and clears progress after success, error, or cancel', async () => fixture(async target => {
  fs.writeFileSync(path.join(target, 'test data.json'), '{}');
  const h = harness(target, { initialState: [[stateKey(target), saved]] });
  await h.call('test');
  assert.deepEqual(h.errors, []);
  assert.ok(h.commandSnapshots.some(items => items.some(item => item.id === 'ociFunctions.test' && item.target === target && item.phase === 'Invoking deployed OCI function')));
  assert.deepEqual(h.commandSnapshots.at(-1), []);
  const failed = harness(target, { initialState: [[stateKey(target), saved]], responses: [{ code: 1, stderr: 'invocation failed' }] });
  await failed.call('test');
  assert.equal(failed.errors.length, 1);
  assert.deepEqual(failed.commandSnapshots.at(-1), []);
  const canceled = harness(target);
  await canceled.call('deploy');
  assert.equal(canceled.calls.length, 0);
  assert.deepEqual(canceled.commandSnapshots.at(-1), []);
}));

test('Deploy and Invoke tracks the combined command throughout packaging and invocation', async () => fixture(async target => {
  fs.writeFileSync(path.join(target, 'test data.json'), '{}');
  const h = harness(target, { initialState: [[stateKey(target), saved]] });
  await h.call('deployAndTest');
  assert.deepEqual(h.errors, []);
  const operations = h.commandSnapshots.flat();
  assert.ok(operations.some(item => item.phase === 'Generating OCI function ZIP'));
  assert.ok(operations.some(item => item.phase === 'Invoking deployed OCI function'));
  assert.ok(operations.every(item => item.id === 'ociFunctions.deployAndTest'));
  assert.deepEqual(h.commandSnapshots.at(-1), []);
}));


for (const command of ['deploy', 'test']) {
  test(`${command} clears its spinner while the completion notification remains open`, async () => fixture(async target => {
    fs.writeFileSync(path.join(target, 'test data.json'), '{}');
    let notify, dismiss;
    const shown = new Promise(resolve => { notify = resolve; });
    let held = false;
    const h = harness(target, {
      initialState: [[stateKey(target), saved]],
      informationMessage: text => {
        if (!held && /Deployment submitted:|Invocation completed\./.test(text)) {
          held = true;
          return new Promise(resolve => { dismiss = resolve; notify(); });
        }
      }
    });
    const pending = h.call(command);
    await shown;
    try {
      assert.deepEqual(h.errors, []);
      assert.deepEqual(h.commandSnapshots.at(-1), []);
      // A pending notification must not block another execution of this command.
      await h.call(command);
      assert.deepEqual(h.errors, []);
      assert.deepEqual(h.commandSnapshots.at(-1), []);
    } finally { dismiss(); await pending; }
    assert.deepEqual(h.commandSnapshots.at(-1), []);
  }));
}
