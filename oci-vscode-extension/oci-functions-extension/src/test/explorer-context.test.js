const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { trackFunctionFolders } = require('../explorer-context');
const manifest = require('../package.json');
const menus = manifest.contributes.menus;

function visible(when, state) {
  const expression = when.replaceAll('resource not in ociFunctions.functionFolders', String(!state.known))
    .replaceAll('resource in ociFunctions.functionFolders', String(state.known))
    .replaceAll('resourceFilename == main.py', String(state.main))
    .replaceAll('isWorkspaceTrusted', String(state.trusted))
    .replaceAll('explorerResourceIsFolder', String(state.folder))
    .replaceAll('ociFunctions.connected', String(state.connected));
  assert.match(expression, /^[truefals\s!&|()]+$/);
  return vm.runInNewContext(expression);
}
function commands(state) {
  const defaults = { trusted: true, connected: true, folder: true, main: false, known: false, ...state };
  if (!visible(menus['explorer/context'][0].when, defaults)) return [];
  return menus['ociFunctions.explorerMenu'].filter(item => visible(item.when, defaults)).map(item => item.command.replace('ociFunctions.', ''));
}

test('Explorer exposes one submenu with only the requested actions and sensible context', () => {
  assert.equal(menus['explorer/context'].length, 1);
  assert.equal(menus['explorer/context'][0].submenu, 'ociFunctions.explorerMenu');
  assert.deepEqual(commands({ known: true }), ['generateZip', 'deploy', 'test', 'deployAndTest']);
  assert.deepEqual(commands({ folder: false, main: true }), ['generateZip', 'deploy', 'test', 'deployAndTest']);
  assert.deepEqual(commands({ known: true, connected: false }), ['generateZip', 'generateDeployCommand', 'generateTestCommand']);
  assert.deepEqual(commands({}), ['create']);
  assert.deepEqual(commands({ main: true }), ['create']); // A folder named main.py is not a function by itself.
  assert.deepEqual(commands({ connected: false }), ['create']);
  assert.deepEqual(commands({ folder: false, main: false }), []);
  assert.deepEqual(commands({ known: true, trusted: false }), []);
  for (const name of ['editRequest', 'viewLogs', 'deployAnother', 'advanced', 'changeTestTarget', 'configureZipRetention']) {
    assert.ok(!menus['ociFunctions.explorerMenu'].some(item => item.command === `ociFunctions.${name}`));
  }
});

const uri = (filePath, scheme = 'file', authority = '') => ({ path: filePath, scheme, authority,
  with(changes) { return uri(changes.path, scheme, authority); },
  toString() { return `${scheme}://${authority}${filePath}`; } });
const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture(findFiles) {
  const events = {}, values = [], subscriptions = [];
  const vscode = {
    commands: { executeCommand: async (command, key, value) => { assert.equal(command, 'setContext'); assert.equal(key, 'ociFunctions.functionFolders'); values.push(value); } },
    workspace: { isTrusted: true, findFiles,
      createFileSystemWatcher: () => ({ dispose() {}, onDidCreate: action => { events.create = action; return {}; }, onDidDelete: action => { events.delete = action; return {}; } }),
      onDidChangeWorkspaceFolders: action => { events.folders = action; return {}; },
      onDidGrantWorkspaceTrust: action => { events.trust = action; return {}; } }
  };
  trackFunctionFolders(vscode, { subscriptions });
  return { events, values, subscriptions, vscode };
}

test('folder recognition preserves full local, Windows, and remote URIs and follows creation/deletion', async () => {
  let files = [uri('/projects/one/function/main.py'), uri('/projects/two/function/main.py'),
    uri('/C:/Users/Alice/My Function/main.py'), uri('/home/user/function/main.py', 'vscode-remote', 'ssh-remote+dev')];
  const h = fixture(async () => files);
  await flush();
  assert.deepEqual(h.values.at(-1), ['/projects/one/function', '/projects/two/function', '/C:/Users/Alice/My Function']
    .map(p => `file://${p}`).concat('vscode-remote://ssh-remote+dev/home/user/function'));
  files = [uri('/projects/new/main.py')]; h.events.create(); await flush();
  assert.deepEqual(h.values.at(-1), ['file:///projects/new']);
  files = []; h.events.delete(); await flush();
  assert.deepEqual(h.values.at(-1), []);
  files = [uri('/other/workspace/main.py')]; h.events.folders(); await flush();
  assert.deepEqual(h.values.at(-1), ['file:///other/workspace']);
});

test('outdated scans cannot restore deleted folder actions; failed or untrusted scans clear recognition', async () => {
  let finish;
  const h = fixture(() => new Promise(resolve => { finish = resolve; }));
  h.vscode.workspace.findFiles = async () => [];
  h.events.delete(); await flush();
  finish([uri('/deleted/function/main.py')]); await flush();
  assert.deepEqual(h.values, [[]]);
  h.vscode.workspace.findFiles = async () => { throw new Error('scan failed'); };
  h.events.folders(); await flush();
  assert.deepEqual(h.values.at(-1), []);
  h.vscode.workspace.isTrusted = false;
  h.vscode.workspace.findFiles = async () => { throw new Error('must not scan'); };
  h.events.trust(); await flush();
  assert.deepEqual(h.values.at(-1), []);
  h.subscriptions[0].dispose();
  h.events.folders(); await flush();
  assert.equal(h.values.length, 3);
});
