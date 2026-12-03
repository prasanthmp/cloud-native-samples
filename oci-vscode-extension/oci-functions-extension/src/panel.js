const path = require('node:path');
const fs = require('node:fs/promises');
const { formatLocalTime } = require('./time');

const shortId = value => value && value.length > 32 ? `${value.slice(0, 18)}…${value.slice(-8)}` : value;
function checkedDescription(state) {
  const time = Date.parse(state.statusCheckedAt);
  if (!Number.isFinite(time)) return '';
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
  return ` · checked ${minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.floor(minutes / 60)} hr ago` : `${Math.floor(minutes / 1440)} days ago`}`;
}
const checkedTooltip = state => state.statusCheckedAt ? `Last confirmed: ${formatLocalTime(state.statusCheckedAt)}` : 'Last check time unknown; invoke the function to confirm readiness.';
const actionIcons = {
  configureRegion: 'globe', viewConnectionError: 'output', configureCLI: 'settings-gear', deploy: 'cloud-upload', test: 'play', deployAndTest: 'run-all', generateZip: 'package',
  advanced: 'gear', deployAnother: 'cloud-upload', changeTestTarget: 'target', configureZipRetention: 'history',
  editRequest: 'edit', checkConnection: 'plug', toggleConnection: 'plug', create: 'new-file',
  generateDeployCommand: 'terminal', generateTestCommand: 'terminal', viewLogs: 'output'
};

const actionColors = {
  create: 'ociFunctions.commandCreate', deploy: 'ociFunctions.commandDeploy',
  test: 'ociFunctions.commandTest', deployAndTest: 'ociFunctions.commandDeployAndTest',
  generateZip: 'ociFunctions.commandBuild', viewLogs: 'ociFunctions.commandLogs',
  generateDeployCommand: 'ociFunctions.commandDeploy', generateTestCommand: 'ociFunctions.commandTest'
};

function statusStyle(status) {
  const value = status.trim().toLowerCase();
  if (value === 'ready' || value === 'active') return { icon: 'pass-filled', color: 'ociFunctions.statusReady' };
  if (/failed|error|cancelled|canceled|timed out/.test(value)) return { icon: 'error', color: 'ociFunctions.statusFailed' };
  return { icon: 'clock', color: 'ociFunctions.statusNotReady' };
}

function createPanel(vscode, context, remembered, statuses, connectionState = () => ({ mode: 'connected' }), commandStatuses = new Map()) {
  if (!vscode.window.registerTreeDataProvider && !vscode.window.createTreeView) return { refresh() {} };
  const changed = new vscode.EventEmitter();
  const iconFor = status => {
    const style = statusStyle(status);
    return new vscode.ThemeIcon(style.icon, new vscode.ThemeColor(style.color));
  };
  const commandIcon = actionName => {
    if (!actionColors[actionName] || vscode.workspace.getConfiguration?.('ociFunctions').get('commandIconStyle', 'colored') === 'theme') {
      return new vscode.ThemeIcon(actionIcons[actionName] || 'tools',
        actionColors[actionName] ? new vscode.ThemeColor(actionColors[actionName]) : undefined);
    }
    const kind = vscode.window.activeColorTheme?.kind;
    const contrast = kind === 3 ? 'high-contrast-dark' : kind === 4 ? 'high-contrast-light' : undefined;
    const asset = variant => vscode.Uri.file(path.join(__dirname, 'media', 'command-icons', variant, `${actionName}.svg`));
    return { light: asset(contrast || 'light'), dark: asset(contrast || 'dark') };
  };
  const action = (label, command, target) => {
    const item = new vscode.TreeItem(label);
    item.id = JSON.stringify([target || null, command]);
    item.command = { title: label, command, arguments: target ? [vscode.Uri.file(target)] : [] };
    const operation = commandStatuses.get(JSON.stringify([target, command])) || commandStatuses.get(JSON.stringify([null, command]));
    item.description = operation?.phase;
    const actionName = command.split('.').pop();
    item.iconPath = operation
      ? new vscode.ThemeIcon('sync~spin', new vscode.ThemeColor('ociFunctions.statusWorking'))
      : commandIcon(actionName);
    if (operation) item.tooltip = `${label}: ${operation.phase}`;
    return item;
  };
  const group = (label, id, target) => {
    const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = JSON.stringify([target, id]);
    item.target = target;
    item.group = id;
    item.iconPath = new vscode.ThemeIcon({ parameters: 'info', advanced: 'gear' }[id]);
    return item;
  };
  const provider = {
    onDidChangeTreeData: changed.event,
    getTreeItem: item => item,
    async getChildren(parent) {
      const connection = connectionState();
      const connected = connection.mode === 'connected';
      const connectionFailed = connection.mode === 'local' && !connection.disconnected;
      if (parent?.connectionIndicator) {
        if (connectionFailed) return [action('Setup OCI CLI…', 'ociFunctions.configureCLI'),
          action('View Logs', 'ociFunctions.viewConnectionError')];
        if (connection.failure || connection.warning) return [action('View Logs', 'ociFunctions.viewConnectionError')];
        return [];
      }
      if (parent?.target) {
        const target = parent.target, state = remembered(target);
        const info = text => new vscode.TreeItem(text);
        const identifier = (label, value, kind) => {
          const item = info(`${label}: ${shortId(value) || 'Not selected'}`);
          item.tooltip = value || 'Not selected';
          if (value && kind) {
            item.contextValue = `ociFunctions.${kind}Ocid`;
            item.target = target;
          }
          return item;
        };
        if (parent.group === 'parameters') {
          const testTarget = state.testTarget || state;
          const test = info(`Invocation target: ${testTarget.name || shortId(testTarget.functionId) || 'Not selected'}`);
          test.tooltip = [testTarget.functionId, `Profile: ${testTarget.connection?.profile || 'CLI default'}`,
            `Region: ${testTarget.connection?.region || 'CLI default'}`].filter(Boolean).join('\n');
          const status = statuses.get(target) || state.status || 'Not deployed';
          const statusItem = info(`Status: ${status}`);
          statusItem.description = /^(ready|active)$/i.test(status) ? checkedDescription(state).replace(/^ · /, '') || 'Last check time unknown' : undefined;
          statusItem.iconPath = iconFor(status);
          statusItem.tooltip = `${status} (last known local status; not continuously polled from OCI)\n${checkedTooltip(state)}`;
          const functionItem = info(`Function: ${state.name || 'Not selected'}`);
          functionItem.tooltip = state.functionId || 'Run Deploy to select a function.';
          const applicationItem = identifier('Application', state.applicationId, 'application');
          if (state.applicationName) applicationItem.label = `Application: ${state.applicationName}`;
          return [statusItem, functionItem,
            applicationItem,
            identifier('Compartment', state.compartmentId),
            identifier('Function ID', state.functionId, 'function'),
            info(`Profile: ${state.connection?.profile || 'CLI default'}`),
            info(`Region: ${state.connection?.region || 'CLI default'}`), test,
            info(`Invocation profile: ${testTarget.connection?.profile || 'CLI default'}`),
            info(`Invocation region: ${testTarget.connection?.region || 'CLI default'}`)];
        }
        if (parent.group === 'advanced') {
          return [...(connected ? [['New Function Defaults…', 'advanced'], ['Deploy to Another Target…', 'deployAnother'],
            ['Select Invocation Target…', 'changeTestTarget'], ['Configure ZIP Cleanup…', 'configureZipRetention']] : []), ['Edit Request Payload', 'editRequest'], ['Check OCI Connection', 'checkConnection']]
            .map(([label, command]) => action(label, `ociFunctions.${command}`, target));
        }
        if (parent.group) return [];
        const commands = (connected
          ? [['Build Deployment ZIP', 'generateZip'], ['Deploy', 'deploy'], ['Invoke Function', 'test'], ['Deploy and Invoke', 'deployAndTest'], ['View Function Logs', 'viewLogs']]
          : [['Build Deployment ZIP', 'generateZip'], ['Generate Deployment Command', 'generateDeployCommand'], ['Generate Test Command', 'generateTestCommand']])
          .map(([label, command]) => action(label, `ociFunctions.${command}`, target));
        const invocation = commands.find(item => item.command.command === 'ociFunctions.test');
        if (invocation && !invocation.description && state.testTarget &&
            (state.testTarget.functionId !== state.functionId ||
             state.testTarget.connection?.profile !== state.connection?.profile ||
             state.testTarget.connection?.region !== state.connection?.region)) {
          const selected = state.testTarget;
          invocation.description = `Target: ${selected.name || shortId(selected.functionId) || 'Not selected'}`;
          invocation.tooltip = `Invokes a different target from deployment.\nFunction: ${selected.functionId || 'Not selected'}\nProfile: ${selected.connection?.profile || 'CLI default'}\nRegion: ${selected.connection?.region || 'CLI default'}`;
        }
        return [...commands, group('Deployment Details', 'parameters', target),
          group('More Actions', 'advanced', target)];
      }
      const paths = new Set(context.workspaceState.get('ociFunctions.targets', []));
      if (vscode.workspace.isTrusted) {
        const files = await vscode.workspace.findFiles('**/main.py', '**/{build,.venv,venv,node_modules,.git}/**', 200);
        for (const file of files) paths.add(path.dirname(file.fsPath));
      }
      const items = [];
      for (const target of [...paths].sort()) {
        try { await fs.access(path.join(target, 'main.py')); } catch { continue; }
        const item = new vscode.TreeItem(path.basename(target), vscode.TreeItemCollapsibleState.Collapsed);
        item.id = target;
        item.target = target;
        item.description = statuses.get(target) || remembered(target).status || 'Not deployed';
        item.iconPath = iconFor(item.description);
        if (/^(ready|active)$/i.test(item.description)) item.description += checkedDescription(remembered(target));
        const state = remembered(target);
        item.tooltip = [target, checkedTooltip(state), `Function: ${state.name || 'Not selected'}`, `Function ID: ${state.functionId || 'Not selected'}`,
          `Application: ${state.applicationName || state.applicationId || 'Not selected'}`,
          `Compartment: ${state.compartmentId || 'Not selected'}`,
          `Profile: ${state.connection?.profile || 'CLI default'}`, `Region: ${state.connection?.region || 'CLI default'}`].join('\n');
        items.push(item);
      }
      const checking = connection.mode === 'checking';
      const failure = connection.failure;
      const indicator = action(connected ? 'OCI Connected' : checking
        ? failure ? 'Retrying OCI connection…' : 'Connecting to OCI…'
        : connectionFailed ? 'OCI Connection Failed' : 'OCI Disconnected', 'ociFunctions.toggleConnection');
      indicator.description = connected ? connection.warning ? 'Limited access · Click to disconnect' : 'Click to disconnect'
        : checking ? 'Click to cancel' : connectionFailed ? 'Click to retry' : 'Click to connect';
      indicator.id = 'ociFunctions.connection';
      indicator.connectionIndicator = true;
      indicator.iconPath = new vscode.ThemeIcon(connected ? 'plug' : checking ? 'sync~spin' : connectionFailed ? 'error' : 'device-desktop',
        new vscode.ThemeColor(checking ? 'ociFunctions.statusWorking' : connected ? 'ociFunctions.statusReady'
          : connectionFailed ? 'ociFunctions.statusFailed' : 'ociFunctions.statusNotReady'));
      const hasChildren = connectionFailed || Boolean(connection.failure || connection.warning);
      indicator.collapsibleState = connectionFailed ? vscode.TreeItemCollapsibleState.Expanded
        : hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None;
      indicator.tooltip = `Workspace default connection (click to ${connected || checking ? 'disconnect' : 'connect'}).${hasChildren ? ' Expand for connection logs' + (connectionFailed ? ' and setup.' : '.') : ''}`;
      return [indicator, ...(items.length ? items : [new vscode.TreeItem('No functions found'), action('Create Python Function…', 'ociFunctions.create')])];
    }
  };
  const parents = new WeakMap();
  const loadChildren = provider.getChildren.bind(provider);
  provider.getChildren = async parent => {
    const items = await loadChildren(parent);
    for (const item of items) parents.set(item, parent);
    return items;
  };
  provider.getParent = item => parents.get(item);
  const view = vscode.window.createTreeView?.('ociFunctions.panel', { treeDataProvider: provider });
  let previousFailure;
  const failureKey = () => {
    const state = connectionState();
    return state.mode === 'local' && !state.disconnected ? state.failure || state.reason || true : undefined;
  };
  const refresh = () => {
    changed.fire();
    const failure = failureKey();
    const expand = failure && failure !== previousFailure;
    previousFailure = failure;
    if (expand && view) {
      // reveal overrides a previously saved collapsed state on each new failure.
      Promise.resolve(provider.getChildren()).then(items => {
        if (failureKey() === failure) return view.reveal(items[0], { expand: true, select: false, focus: false });
      }).catch(() => {});
    }
  };
  context.subscriptions.push(changed, view || vscode.window.registerTreeDataProvider('ociFunctions.panel', provider));
  if (view && failureKey()) refresh();
  if (vscode.window.onDidChangeActiveColorTheme) context.subscriptions.push(vscode.window.onDidChangeActiveColorTheme(refresh));
  if (vscode.workspace.onDidChangeConfiguration) context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration('ociFunctions.commandIconStyle')) refresh();
  }));
  if (vscode.workspace.onDidChangeWorkspaceFolders) context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(refresh));
  return { refresh };
}
module.exports = { createPanel, statusStyle };
