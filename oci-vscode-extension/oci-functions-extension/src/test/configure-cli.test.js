const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createCLIConfiguration } = require('../configure-cli');

async function fixture(action) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'oci-configure-'));
  const configFile = path.join(dir, 'config with spaces');
  const previous = process.env.OCI_CLI_CONFIG_FILE;
  process.env.OCI_CLI_CONFIG_FILE = configFile;
  const calls = { output: [], picks: [], terminals: [], messages: [], errors: [], updates: [], commands: [], external: [], documents: [], probes: [] };
  const answers = [];
  const taskListeners = new Set();
  let check = false;
  const values = { cliPath: '/path with spaces/oci', profile: 'DEFAULT', region: '' };
  const config = { get: (key, fallback) => values[key] ?? fallback,
    update: async (...args) => { calls.updates.push(args); values[args[0]] = args[1]; } };
  const vscode = {
    TaskScope: { Global: 1 }, TaskRevealKind: { Always: 1 }, TaskPanelKind: { Dedicated: 2 },
    Task: class { constructor(definition, scope, name, source, execution) { Object.assign(this, { definition, scope, name, source, execution }); } },
    ProcessExecution: class { constructor(command, args, options) { Object.assign(this, { command, args, options }); } },
    tasks: {
      onDidEndTaskProcess: listener => { taskListeners.add(listener); return { dispose() { taskListeners.delete(listener); } }; },
      executeTask: async task => { calls.terminals.push(task); return { task }; }
    },
    ConfigurationTarget: { WorkspaceFolder: 3 }, Uri: { file: fsPath => ({ fsPath }), parse: value => value },
    env: { openExternal: async url => calls.external.push(url) },
    workspace: { workspaceFolders: [{ uri: { fsPath: dir } }],
      openTextDocument: async uri => { await fs.access(uri.fsPath); calls.documents.push(uri.fsPath); return uri; } },
    commands: { executeCommand: async id => calls.commands.push(id) },
    window: {
      showQuickPick: async (items, options) => { calls.picks.push({ items, options }); const choice = answers.shift(); if (choice === undefined) return undefined; return items.find(item => item.action === choice || item.label === choice); },
      showInformationMessage: async (message, ...buttons) => { calls.messages.push({ message, buttons }); return check ? 'Check Connection' : undefined; },
      showErrorMessage: async message => calls.errors.push(message),
      showTextDocument: async doc => doc,
      createTerminal: options => { const terminal = { options, show() { this.shown = true; } }; calls.terminals.push(terminal); return terminal; }
    }
  };
  const context = { subscriptions: [] };
  const make = overrides => createCLIConfiguration(vscode, context, { settings: () => config, cwd: () => dir, output: { appendLine: message => calls.output.push(message) },
    executable: async value => value, run: async (...args) => { calls.probes.push(args); return '3.0.0'; }, ...overrides });
  try { await action({ configFile, dir, calls, answers, vscode, context, make, taskListeners, finishTask: (exitCode, task = calls.terminals[0]) => { for (const listener of [...taskListeners]) listener({ execution: { task }, exitCode }); }, setCheck: () => { check = true; } }); }
  finally {
    if (previous === undefined) delete process.env.OCI_CLI_CONFIG_FILE; else process.env.OCI_CLI_CONFIG_FILE = previous;
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test('setup launches a native wizard without shell interpolation or extension credential prompts', () => fixture(async h => {
  h.answers.push('setup');
  h.setCheck();
  await h.make()();
  await new Promise(resolve => setImmediate(resolve));
  const terminal = h.calls.terminals[0];
  assert.equal(terminal.execution.command, '/path with spaces/oci');
  assert.deepEqual(terminal.execution.args, ['setup', 'config']);
  assert.equal(terminal.presentationOptions.focus, true);
  assert.equal(terminal.presentationOptions.close, false);
  assert.deepEqual(h.calls.commands, []);
  assert.equal(h.taskListeners.size, 1);
  assert.ok(h.calls.messages[0].message.includes(h.configFile));
  h.finishTask(0, { definition: { setupId: 'unrelated' } });
  assert.equal(h.taskListeners.size, 1);
  h.finishTask(0);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.calls.commands, []);
  assert.equal(h.taskListeners.size, 0);
  const completion = h.calls.messages.at(-1);
  assert.match(completion.message, /Browser sign-in: If sign-in completed successfully, your public API key is already uploaded/);
  assert.match(completion.message, /Manual setup: Upload the generated public PEM/);
  assert.match(completion.message, /wait 1–2 minutes, then check the OCI connection/);
  assert.deepEqual(completion.buttons, [{ modal: true }, 'Open OCI Console']);
  assert.deepEqual(h.calls.output, [completion.message]);
  assert.deepEqual(h.calls.updates, []);
}));

test('missing CLI offers installation instead of setup and preserves existing configuration actions', () => fixture(async h => {
  await fs.writeFile(h.configFile, '[DEFAULT]\nregion=us-phoenix-1\n');
  h.answers.push('install');
  await h.make({ run: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); } })();
  const options = h.calls.picks[0].items;
  assert.ok(!options.some(item => item.action === 'setup'));
  assert.ok(options.some(item => item.action === 'profile'));
  assert.ok(options.some(item => item.action === 'open'));
  assert.match(h.calls.external[0], /^https:\/\/docs.oracle.com\//);
  assert.equal(h.calls.terminals.length, 0);
}));

test('profile selection uses named profiles and inherited region, saving only workspace defaults', () => fixture(async h => {
  await fs.writeFile(h.configFile, '[DEFAULT]\nregion=us-phoenix-1\nuser=secret\n[DEV]\nuser=other-secret\n[EMPTY]\n');
  h.answers.push('profile', 'DEV');
  await h.make()();
  assert.deepEqual(h.calls.updates, [['profile', 'DEV', 3], ['region', 'us-phoenix-1', 3]]);
  assert.ok(!JSON.stringify(h.calls.picks).includes('secret'));
  assert.match(h.calls.messages[0].message, /Saved function targets keep their existing connections/);
  assert.deepEqual(h.calls.commands, ['ociFunctions.checkConnection']);
}));

test('open configuration uses the effective config path and leaves missing files untouched', () => fixture(async h => {
  h.answers.push('open');
  await h.make()();
  assert.ok(!h.calls.picks[0].items.some(item => item.action === 'open'));
  assert.deepEqual(h.calls.documents, []);
  await assert.rejects(fs.access(h.configFile), { code: 'ENOENT' });
  await fs.writeFile(h.configFile, '[DEFAULT]\nregion=us-ashburn-1\n');
  h.answers.push('open');
  await h.make()();
  assert.deepEqual(h.calls.documents, [h.configFile]);
  assert.deepEqual(h.calls.messages.at(-1).buttons, ['Check Connection']);
}));

test('profile and configuration choices appear only when their prerequisites exist', () => fixture(async h => {
  await h.make()();
  assert.deepEqual(h.calls.picks.at(-1).items.map(item => item.action), ['setup']);
  for (const contents of ['', '# A comment only\n', '[DEFAULT]\n']) {
    await fs.writeFile(h.configFile, contents);
    await h.make()();
    assert.deepEqual(h.calls.picks.at(-1).items.map(item => item.action), ['setup', 'open']);
  }
  await fs.writeFile(h.configFile, '[DEFAULT]\nregion=us-ashburn-1\n[DEV]\n');
  h.answers.push('profile', undefined);
  await h.make()();
  assert.deepEqual(h.calls.picks.at(-2).items.map(item => item.action), ['setup', 'profile', 'open']);
  assert.deepEqual(h.calls.picks.at(-1).items.map(item => item.label), ['DEFAULT', 'DEV']);
  assert.deepEqual(h.calls.updates, []);
  assert.deepEqual(h.calls.commands, []);
  assert.equal(h.calls.terminals.length, 0);
  await fs.unlink(h.configFile);
  await h.make()();
  assert.deepEqual(h.calls.picks.at(-1).items.map(item => item.action), ['setup']);
}));

test('network retry stays outside the setup menu', () => fixture(async h => {
  await h.make({ connectionState: () => ({ reason: 'OCI service unreachable' }) })();
  assert.ok(!h.calls.picks[0].items.some(item => item.action === 'check'));
  assert.ok(!h.calls.picks[0].items.some(item => /Check Connection|Retry Connection/.test(item.label)));
  assert.deepEqual(h.calls.updates, []);
}));

test('configuration failures recommend setup and missing CLI recommends installation', () => fixture(async h => {
  await h.make({ connectionState: () => ({ reason: 'OCI authentication or configuration failed' }) })();
  assert.equal(h.calls.picks[0].items[0].action, 'setup');
  await h.make({ run: async () => { throw Object.assign(new Error(), { code: 'ENOENT' }); } })();
  assert.equal(h.calls.picks[1].items[0].action, 'install');
}));

test('failed or canceled wizards never trigger a connection check and dispose completion listeners', () => fixture(async h => {
  h.setCheck();
  for (const code of [1, undefined]) {
    h.answers.push('setup');
    await h.make()();
    h.finishTask(code, h.calls.terminals.at(-1));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.taskListeners.size, 0);
  }
  assert.deepEqual(h.calls.commands, []);
  assert.ok(h.calls.messages.some(item => /did not complete successfully/.test(item.message)));
  assert.deepEqual(h.calls.output, []);
}));

test('task launch errors dispose the completion listener without triggering a check', () => fixture(async h => {
  h.answers.push('setup');
  h.vscode.tasks.executeTask = async () => { throw new Error('Task could not start'); };
  await assert.rejects(h.make()(), /Task could not start/);
  assert.equal(h.taskListeners.size, 0);
  assert.deepEqual(h.calls.commands, []);
}));

test('recommended profile action opens profile selection directly and honors availability', () => fixture(async h => {
  await fs.writeFile(h.configFile, '[DEFAULT]\nregion=us-phoenix-1\n[DEV]\nregion=us-ashburn-1\n');
  h.answers.push('DEV');
  await h.make()(undefined, 'profile');
  assert.equal(h.calls.picks[0].options.title, 'Select OCI CLI Profile');
  assert.deepEqual(h.calls.commands, ['ociFunctions.checkConnection']);
  await fs.unlink(h.configFile);
  await h.make()(undefined, 'profile');
  assert.equal(h.calls.picks.at(-1).options.title, 'Setup OCI CLI');
  assert.deepEqual(h.calls.picks.at(-1).items.map(item => item.action), ['setup']);
}));

test('setup completion opens OCI Console only on user action and never starts an immediate test', () => fixture(async h => {
  h.answers.push('setup');
  await h.make()();
  assert.deepEqual(h.calls.external, []);
  h.vscode.window.showInformationMessage = async (message, ...buttons) => {
    h.calls.messages.push({ message, buttons });
    return 'Open OCI Console';
  };
  h.finishTask(0);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.calls.external, ['https://cloud.oracle.com/']);
  assert.deepEqual(h.calls.commands, []);
  assert.match(h.calls.output[0], /Browser sign-in:.*already uploaded/);
  assert.match(h.calls.output[0], /Manual setup: Upload the generated public PEM/);
  assert.match(h.calls.output[0], /wait 1–2 minutes/);
  assert.ok(!h.calls.output[0].includes('BEGIN PRIVATE KEY'));
}));
