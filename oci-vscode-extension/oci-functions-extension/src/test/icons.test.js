const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createPanel } = require('../panel');

function fixture() {
  let themeChanged, configChanged, provider, fires = 0, style = 'colored';
  const vscode = {
    TreeItem: class { constructor(label) { this.label = label; } },
    ThemeIcon: class { constructor(id, color) { Object.assign(this, { id, color }); } },
    ThemeColor: class { constructor(id) { this.id = id; } },
    TreeItemCollapsibleState: { Collapsed: 1 }, Uri: { file: fsPath => ({ fsPath }) },
    EventEmitter: class { constructor() { this.event = () => {}; } fire() { fires++; } },
    window: { activeColorTheme: { kind: 2 },
      registerTreeDataProvider: (_, value) => { provider = value; return {}; },
      onDidChangeActiveColorTheme: listener => { themeChanged = listener; return {}; } },
    workspace: { isTrusted: true, findFiles: async () => [],
      getConfiguration: () => ({ get: () => style }),
      onDidChangeConfiguration: listener => { configChanged = listener; return {}; } }
  };
  createPanel(vscode, { subscriptions: [], workspaceState: { get: () => [] } }, () => ({}), new Map());
  return { vscode, provider: () => provider, setStyle: value => { style = value; configChanged({ affectsConfiguration: name => name === 'ociFunctions.commandIconStyle' }); },
    themeChanged: () => themeChanged(), fires: () => fires };
}

test('bundled command icons have complete light, dark and high contrast assets', async () => {
  const h = fixture();
  for (const kind of [1, 2, 3, 4]) {
    h.vscode.window.activeColorTheme.kind = kind;
    const rows = (await h.provider().getChildren({ target: '/example/function' })).filter(row => row.command);
    for (const row of rows) {
      for (const variant of ['light', 'dark']) {
        const file = row.iconPath[variant].fsPath;
        assert.ok(path.isAbsolute(file));
        assert.ok(fs.existsSync(file), file);
        const svg = fs.readFileSync(file, 'utf8');
        assert.match(svg, /viewBox="0 0 16 16"/);
        assert.match(svg, /stroke="#[0-9a-f]{6}"/i);
        assert.ok(!svg.includes('currentColor'));
        assert.ok(!svg.includes('<script'));
        if (kind === 3) assert.equal(path.basename(path.dirname(file)), 'high-contrast-dark');
        if (kind === 4) assert.equal(path.basename(path.dirname(file)), 'high-contrast-light');
      }
    }
  }
  const roots = await h.provider().getChildren();
  const create = roots.find(row => row.command?.command === 'ociFunctions.create');
  assert.ok(fs.existsSync(create.iconPath.light.fsPath));
});

test('theme icon opt-in retains custom command colors and excluded groups keep native icons', async () => {
  const h = fixture();
  h.setStyle('theme');
  const rows = (await h.provider().getChildren({ target: '/example/function' })).filter(row => row.command);
  for (const row of rows) {
    assert.ok(row.iconPath.id);
    assert.match(row.iconPath.color.id, /^ociFunctions\.command/);
  }
  h.setStyle('colored');
  const advanced = await h.provider().getChildren({ target: '/example/function', group: 'advanced' });
  for (const row of advanced) {
    assert.ok(row.iconPath.id);
    assert.equal(row.iconPath.color, undefined);
  }
  h.themeChanged();
  assert.equal(h.fires(), 3);
});
