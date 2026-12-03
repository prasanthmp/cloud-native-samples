const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Module = require('node:module');
const root = path.resolve(__dirname, '..');

test('commands register and refuse untrusted workspaces', async () => {
  const handlers = new Map();
  const errors = [];
  const mock = {
    window: { createOutputChannel: () => ({ dispose() {} }), showErrorMessage: m => errors.push(m) },
    workspace: { isTrusted: false },
    commands: { registerCommand: (id, handler) => { handlers.set(id, handler); return { dispose() {} }; } }
  };
  const original = Module._load;
  Module._load = function (name, ...args) { return name === 'vscode' ? mock : original.call(this, name, ...args); };
  let extension;
  try { extension = require('../extension'); } finally { Module._load = original; }
  extension.activate({ subscriptions: [] });
  for (const entry of require('../package.json').contributes.commands) {
    assert.equal(typeof handlers.get(entry.command), 'function');
    await handlers.get(entry.command)();
  }
  assert.equal(errors.length, require('../package.json').contributes.commands.length);
  assert.ok(errors.every(m => m.includes('Trust this workspace')));
});

test('bundled scripts package nested code with spaces in path and no requirements', { skip: process.platform === 'win32' }, () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'oci-extension-'));
  try {
    const target = path.join(temp, 'function with spaces');
    const run = (cmd, args) => {
      const result = spawnSync(cmd, args, { encoding: 'utf8', env: { ...process.env, PIP_NO_INDEX: '1' } });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      return result;
    };
    run('bash', [path.join(root, 'scripts/create-function.sh'), target]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(target, 'test data.json'), 'utf8')), { name: 'Oracle cloud' });
    fs.mkdirSync(path.join(target, 'helpers'));
    fs.writeFileSync(path.join(target, 'helpers/util.py'), 'VALUE = 1\n');
    assert.match(run('bash', [path.join(target, 'generatezip.sh')]).stdout, /skipping dependency installation/);
    assert.equal(fs.existsSync(path.join(target, 'requirements.txt')), false);
    assert.equal(fs.readFileSync(path.join(target, 'build/archive/function/main.py'), 'utf8'), fs.readFileSync(path.join(target, 'main.py'), 'utf8'));
    run(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), ['-c', `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    names = z.namelist()
    assert 'function/main.py' in names
    assert 'function/helpers/util.py' in names
    assert 'python/' in names
    assert all(n.startswith(('function/', 'python/')) for n in names)
    assert z.testzip() is None
`, path.join(target, 'build/function with spaces.zip')]);
    assert.notEqual(spawnSync('bash', [path.join(root, 'scripts/create-function.sh'), target]).status, 0);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('bundled scripts match repository scripts with the current VS Code command hint', () => {
  for (const name of ['create-function.sh', 'generatezip.sh', 'basic-auth-template.py']) {
    let expected = fs.readFileSync(name === 'basic-auth-template.py' ? path.join(root, 'templates/basic-auth-template/main.py') : path.join(root, '..', name), 'utf8');
    if (name === 'create-function.sh') {
      const command = require('../package.json').contributes.commands.find(command => command.command === 'ociFunctions.generateZip');
      expected = expected.replace('OCI Code-only Functions: Build ZIP', `${command.category}: ${command.title}`);
    }
    assert.equal(fs.readFileSync(path.join(root, 'scripts', name), 'utf8'), expected);
  }
});

test('extension scaffold omits local packaging script and builds with the bundled script', { skip: process.platform === 'win32' }, () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'oci-extension-template-'));
  try {
    const target = path.join(temporary, 'sample');
    const created = spawnSync('bash', [path.join(root, 'scripts/create-function.sh'), target, '--no-local-scripts'], { encoding: 'utf8' });
    assert.equal(created.status, 0, created.stderr);
    assert.equal(fs.existsSync(path.join(target, 'main.py')), true);
    assert.equal(fs.existsSync(path.join(target, 'generatezip.sh')), false);
    const instructions = fs.readFileSync(path.join(target, 'README.txt'), 'utf8');
    assert.match(instructions, /OCI Functions Toolkit: Build Deployment ZIP/);
    assert.ok(!instructions.includes('./generatezip.sh'));
    const built = spawnSync('bash', [path.join(root, 'scripts/generatezip.sh'), target], { encoding: 'utf8' });
    assert.equal(built.status, 0, built.stderr);
    assert.equal(fs.existsSync(path.join(target, 'build/sample.zip')), true);
    assert.equal(fs.existsSync(path.join(target, 'generatezip.sh')), false);
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
});

test('create command offers all templates and creates complete basic authorizer without local scripts', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'oci-create-options-'));
  try {
    for (const templateId of ['default', 'basic-authorizer', 'auth-db-template', 'cancel']) {
      const handlers = new Map(), errors = [], opened = [];
      let folderSelections = 0, cancelConflict = false;
      const mock = {
        Uri: { file: fsPath => ({ fsPath }) }, ProgressLocation: { Notification: 1 },
        workspace: { isTrusted: true, getConfiguration: () => ({ get: (_, fallback) => fallback }) },
        window: {
          createOutputChannel: () => ({ dispose() {}, show() {}, append() {}, appendLine() {} }),
          showQuickPick: async (items, options) => {
            assert.equal(options.title, 'Select OCI function template');
            assert.deepEqual(items.map(item => item.label), ['Default template', 'Basic authorizer template', 'Database authorizer template']);
            return items.find(item => item.templateId === templateId);
          },
          showOpenDialog: async () => { folderSelections++; return [{ fsPath: temp }]; },
          showInputBox: async options => {
            if (cancelConflict) return undefined;
            if (templateId === 'default') {
              if (options.prompt.includes('Folder already exists')) {
                assert.equal(options.value, 'hello');
                assert.equal(await options.validateInput('hello-copy'), undefined);
                return 'hello-copy';
              }
              return 'hello';
            }
            assert.equal(options.value, 'basic-auth-template');
            assert.match(options.prompt, /Folder already exists/);
            assert.ok(await options.validateInput('basic-auth-template'));
            assert.equal(await options.validateInput('basic-auth-template-copy'), undefined);
            return 'basic-auth-template-copy';
          },
          withProgress: (_, action) => action(),
          showTextDocument: async uri => opened.push(uri.fsPath),
          showInformationMessage() {}, showErrorMessage: message => errors.push(message)
        },
        commands: { registerCommand: (id, action) => { handlers.set(id, action); return { dispose() {} }; } }
      };
      const original = Module._load;
      delete require.cache[require.resolve('../extension')];
      Module._load = function (name, ...args) { return name === 'vscode' ? mock : original.call(this, name, ...args); };
      let extension;
      try { extension = require('../extension'); } finally { Module._load = original; }
      extension.activate({ subscriptions: [], asAbsolutePath: file => path.join(root, file) });
      await handlers.get('ociFunctions.create')();
      assert.deepEqual(errors, []);
      if (templateId === 'cancel') { assert.equal(folderSelections, 0); continue; }
      const target = path.join(temp, templateId === 'default' ? 'hello' : templateId === 'auth-db-template' ? 'auth-db-template' : 'basic-auth-template');
      assert.equal(opened[0], path.join(target, 'main.py'));
      assert.equal(fs.existsSync(path.join(target, 'generatezip.sh')), false);
      assert.equal(fs.existsSync(path.join(target, 'build/archive/function')), true);
      assert.equal(fs.existsSync(path.join(target, 'build/archive/python')), true);
      assert.equal(fs.existsSync(path.join(target, '.gitignore')), false);
      if (templateId === 'auth-db-template') {
        assert.equal(fs.readFileSync(path.join(target, 'main.py'), 'utf8'), fs.readFileSync(path.join(root, 'templates/auth-db-template/main.py'), 'utf8'));
        assert.match(fs.readFileSync(path.join(target, 'requirements.txt'), 'utf8'), /oracledb/);
        assert.match(fs.readFileSync(path.join(target, 'README.txt'), 'utf8'), /ORACLE_DB_SECRET_OCID/);
        assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'test-request.json'), 'utf8')).data.authorization, 'Basic ZGVtbzpjaGFuZ2UtbWU=');
      } else if (templateId === 'basic-authorizer') {
        const source = fs.readFileSync(path.join(target, 'main.py'), 'utf8');
        assert.equal(source, fs.readFileSync(path.join(root, 'templates/basic-auth-template/main.py'), 'utf8'));
        assert.match(source, /exc.request_id/);
        assert.ok(!source.includes('exc.opc_request_id'));
        assert.equal(fs.readFileSync(path.join(target, 'requirements.txt'), 'utf8').trim(), 'oci==2.192.0');
        assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'test-request.json'), 'utf8')).data.authorization, 'Basic ZGVtbzpjaGFuZ2UtbWU=');
        assert.match(fs.readFileSync(path.join(target, 'README.txt'), 'utf8'), /BASIC_AUTH_SECRET_OCID/);
        await handlers.get('ociFunctions.create')();
        assert.equal(errors.length, 0);
        assert.equal(fs.existsSync(path.join(temp, 'basic-auth-template-copy/main.py')), true);
        assert.equal(fs.readFileSync(path.join(target, 'main.py'), 'utf8'), source);
        cancelConflict = true;
        await handlers.get('ociFunctions.create')();
        assert.equal(errors.length, 0);
        assert.equal(opened.length, 2);
      } else {
        assert.equal(fs.existsSync(path.join(target, 'requirements.txt')), false);
        await handlers.get('ociFunctions.create')();
        assert.equal(errors.length, 0);
        assert.equal(fs.existsSync(path.join(temp, 'hello-copy/main.py')), true);
      }
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('basic authorizer supporting assets match their repository sources', () => {
  for (const name of ['requirements.txt', 'test-request.json']) {
    assert.equal(fs.readFileSync(path.join(root, 'scripts/templates/basic-auth-template', name), 'utf8'),
      fs.readFileSync(path.join(root, '../templates/basic-auth-template', name), 'utf8'));
  }
});


test('bundled template guides match extension documentation and scaffolding preserves their captions', async () => {
  const { scaffold } = require('../scaffold');
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'oci-guide-'));
  try {
    for (const [directory, template] of [['default', 'default'], ['basic-auth-template', 'basic-authorizer'], ['auth-db-template', 'auth-db-template']]) {
      const source = fs.readFileSync(path.join(root, 'docs/templates', directory, 'README.txt'), 'utf8');
      assert.equal(fs.readFileSync(path.join(root, 'scripts/templates', directory, 'README.txt'), 'utf8'), source);
      const target = path.join(temporary, directory);
      await scaffold(target, template, path.join(root, 'scripts'));
      assert.equal(fs.readFileSync(path.join(target, 'README.txt'), 'utf8'), source);
      assert.match(source, /wait 1-2 minutes before testing/);
      assert.match(source, /View Logs/);
      assert.match(source, /View Function Logs/);
      assert.ok(!/Settings and Tools|Deploy and Test|Edit Test Payload|Build ZIP/.test(source));
    }
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
});
