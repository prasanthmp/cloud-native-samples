const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const { resolveConnection, connectionArgs } = require('./connection');
const { createCLIConfiguration } = require('./configure-cli');
const { createConnectionMonitor, probe } = require('./health');
const { formatConnectionError } = require('./connection-errors');
const { findPython, ociExecutable } = require('./runtime');
const { reviewRows, removalPolicy, renderIngressReview } = require('./ingress-review');
const { renderBulkIngressReview } = require('./bulk-ingress-review');
const { styleSavedReport } = require('./report-style');

const reportName = 'public-exposure.html';
const prefix = 'ociExposure.';
const configureCLIAction = ['configureCLI', 'Setup OCI CLI', 'Install the CLI, run setup, or select a profile'];
const scanActions = [['scan', 'OCI Services'], ['restrictIngress', 'Ingress Rules']];
const reportActions = [['openReport', 'Show OCI Services'], ['openIngressReport', 'Show Ingress Rules'],
  ['openRemediation', 'Show Remediation']];
const bulkActions = {
  remove: ['removeAllPublicIngress', 'Remove Internet-Wide Ingress…'],
  restore: ['enablePublicAccess', 'Restore Removed Ingress…'],
  partial: ['reviewPartialIngress', 'Review Partial Ingress Removal…'],
};

function runProcess(command, args, { cwd, token, progress, diagnostics } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let pending = '';
    const cancellation = token?.onCancellationRequested(() => child.kill());
    if (token?.isCancellationRequested) child.kill();
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      diagnostics?.append(chunk);
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop().slice(-512);
      for (const line of lines) {
        if (/^Checking [a-z0-9-]+ \(\d+ compartments\)$/.test(line)) progress?.report({ message: line });
      }
    });
    child.once('error', reject);
    child.once('close', code => {
      cancellation?.dispose();
      resolve(token?.isCancellationRequested ? null : code);
    });
  });
}

function renderWebview(html, { saveLabel = 'Save as HTML' } = {}) {
  const nonce = randomBytes(24).toString('base64');
  // The scanner escapes resource metadata. Only its own inline style and script receive a nonce.
  const policy = `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'`;
  const bridge = `<script nonce="${nonce}">
    const host = acquireVsCodeApi();
    document.addEventListener('click', event => {
      const link = event.target.closest('a[href]');
      const copy = event.target.closest('button[data-ocid]');
      const save = event.target.closest('#save-report');
      if (!link && !copy && !save) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (link) host.postMessage({ type: 'open', value: link.href });
      else if (copy) host.postMessage({ type: 'copy', value: copy.dataset.ocid });
      else host.postMessage({ type: 'save' });
    }, true);
    window.addEventListener('message', event => {
      if (event.data.type === 'copyResult') {
        document.querySelector('#copy-status').textContent = event.data.ok ? 'OCID copied.' : 'Could not copy the OCID.';
      }
    });
  </script>`;
  const saveAction = saveLabel ? `<div class="actions"><button id="save-report" type="button">${saveLabel}</button></div>` : '';
  const styled = styleSavedReport(html);
  const content = styled.includes('</div></div></header>')
    ? styled.replace('</div></div></header>', () => `</div>${saveAction}</div></header>`)
    : styled.replace('</main>', () => `${saveAction}</main>`);
  return content.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`)
    .replace('<style>', `<style nonce="${nonce}">`)
    .replace('<script>', `<script nonce="${nonce}">`)
    .replace('</body>', `${bridge}</body>`);
}

function activate(context) {
  const settings = () => vscode.workspace.getConfiguration('ociExposure');
  const output = vscode.window.createOutputChannel('Cloud Surface Scanner');
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
  const explorerChanged = new vscode.EventEmitter();
  const storage = context.globalStorageUri.fsPath;
  const cachedReport = path.join(storage, reportName);
  const cachedIngress = path.join(storage, 'ingress-discovery.json');
  const savedRemovalList = path.join(storage, 'ingress-removal-list.json');
  const bulkStorage = path.join(storage, 'bulk-ingress');
  const remediationReports = path.join(storage, 'remediation-reports');
  const environment = path.join(storage, 'scanner-venv');
  const managedPython = process.platform === 'win32'
    ? path.join(environment, 'Scripts', 'python.exe') : path.join(environment, 'bin', 'python');
  const extensionFile = name => path.join(context.extensionPath, name);
  const settingsQuery = `@ext:${context.extension.id}`;
  function group(id, label, collapsibleState = vscode.TreeItemCollapsibleState.Collapsed) {
    const item = new vscode.TreeItem(label, collapsibleState);
    item.id = id;
    return item;
  }
  const scanItem = group('scanGroup', 'Scan', vscode.TreeItemCollapsibleState.Expanded);
  const reportsItem = group('reports', 'Reports', vscode.TreeItemCollapsibleState.Expanded);
  const settingsItem = group('settings', 'Settings');
  const iconPath = name => ({
    light: vscode.Uri.file(extensionFile(`media/icons/light/${name}.svg`)),
    dark: vscode.Uri.file(extensionFile(`media/icons/dark/${name}.svg`)),
  });
  let busyStatus;
  let runningCommand;
  let bulkState;
  const availableReports = new Set();
  let runtimeReady;
  let runtimeCheck = 0;
  let panel;
  let remediationPanel;
  let ingressPanel;
  let ingressDraft;
  let bulkRunning = false;
  let bulkRevision = 0;
  const bulkFile = tenancy => path.join(bulkStorage, createHash('sha256').update(tenancy).digest('hex'), 'active.json');
  const setContext = (key, value) => vscode.commands.executeCommand('setContext', prefix + key, value);
  function reportAvailable(command) {
    availableReports.add(command);
    explorerChanged.fire(undefined);
    void setContext(command + 'Available', true);
  }

  async function loadReportAvailability(command, read) {
    try {
      await read();
      reportAvailable(command);
    } catch (error) {
      if (error.code !== 'ENOENT') output.appendLine(`Report availability: ${error.message}`);
    }
  }

  async function refreshBulkState(connectionState) {
    if (bulkRunning) return;
    const revision = ++bulkRevision;
    let next = 'unavailable';
    const tenancy = connectionState.mode === 'connected' && connectionState.connection?.tenancy;
    if (tenancy) {
      try {
        const operation = JSON.parse(await fs.readFile(bulkFile(tenancy), 'utf8'));
        if (operation.version !== 1 || operation.tenancy !== tenancy) throw new Error('Incompatible bulk ingress file.');
        next = { planned: 'remove', restored: 'remove', removed: 'restore', partial: 'partial' }[operation.state] ?? 'partial';
      } catch (error) {
        if (error.code === 'ENOENT') next = 'remove';
        else output.appendLine(`Bulk ingress state: ${error.message}`);
      }
    }
    if (revision !== bulkRevision || bulkRunning) return;
    bulkState = next;
    explorerChanged.fire(undefined);
    await setContext('bulkIngress', next);
  }
  const monitor = createConnectionMonitor({
    settings: async () => ({ connection: await resolveConnection(settings()), cliPath: settings().get('cliPath', 'oci'), cwd: os.homedir() }),
    executable: ociExecutable,
    args: connectionArgs,
    initialDisconnected: context.globalState.get('disconnected', false),
    changed: state => {
      updateStatus(state);
      explorerChanged.fire(undefined);
      void vscode.commands.executeCommand('setContext', 'ociExposure.connected', state.mode === 'connected');
      void refreshBulkState(state);
    },
  });
  function updateStatus(state) {
    const connected = state.mode === 'connected';
    status.text = busyStatus ? `$(loading~spin) ${busyStatus}` : connected ? '$(plug) OCI Connected'
      : state.mode === 'checking' ? '$(sync~spin) OCI Checking'
      : '$(device-desktop) Local';
    status.color = connected && !busyStatus ? new vscode.ThemeColor('charts.green') : undefined;
    status.command = busyStatus ? undefined : prefix + (connected ? 'disconnect' : 'actions');
    const details = state.connection
      ? `${state.reason} · ${state.connection.profile} · ${state.connection.region}`
      : state.reason;
    status.tooltip = [
      details,
      busyStatus,
      connected && !busyStatus && 'Click to disconnect',
    ].filter(Boolean).join('\n');
  }
  function showOperation(label) {
    busyStatus = label;
    explorer.description = label;
    void ingressPanel?.webview.postMessage({ type: 'operation', value: Boolean(label) });
    updateStatus(monitor.get());
    explorerChanged.fire(undefined);
    return setContext('busy', Boolean(label));
  }

  async function runOperation(label, action, command) {
    if (busyStatus) throw new Error('Another scanner operation is running.');
    runningCommand = command;
    try {
      await showOperation(label);
      return await action();
    } finally {
      runningCommand = undefined;
      await showOperation(undefined);
    }
  }
  updateStatus(monitor.get());
  status.show();
  context.subscriptions.push(output, status, explorerChanged, { dispose: () => monitor.dispose() });

  function register(name, action, operation) {
    context.subscriptions.push(vscode.commands.registerCommand(prefix + name, async (...args) => {
      try {
        if (busyStatus) throw new Error('Another scanner operation is running.');
        if (!operation) return await action(...args);
        const followUp = await runOperation(operation, () => action(...args), name);
        if (typeof followUp === 'function') return await followUp();
      }
      catch (error) { vscode.window.showErrorMessage(`Cloud Surface Scanner: ${error.message}`); }
    }));
  }

  async function reportPanel() {
    let html;
    try { html = await fs.readFile(cachedReport, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') throw new Error('Run a scan to generate a report.');
      throw error;
    }
    if (!panel) {
      panel = vscode.window.createWebviewPanel('ociExposure.report', 'Cloud Surface Scanner', vscode.ViewColumn.One,
        { enableScripts: true, localResourceRoots: [] });
      const current = panel;
      const messages = current.webview.onDidReceiveMessage(async message => {
        if (message?.type === 'save') {
          await vscode.commands.executeCommand(prefix + 'exportReport');
          return;
        }
        if (typeof message?.value !== 'string') return;
        if (message.type === 'open') {
          let url;
          try { url = new URL(message.value); } catch { return; }
          if (url.origin === 'https://cloud.oracle.com' && !url.username && !url.password) {
            await vscode.env.openExternal(vscode.Uri.parse(url.href));
          }
        } else if (message.type === 'copy' && /^ocid1\.[a-zA-Z0-9_.-]+$/.test(message.value)) {
          let ok = true;
          try { await vscode.env.clipboard.writeText(message.value); } catch { ok = false; }
          await current.webview.postMessage({ type: 'copyResult', ok });
        }
      });
      current.onDidDispose(() => { messages.dispose(); panel = undefined; });
    }
    panel.webview.html = renderWebview(html);
    panel.reveal();
  }

  async function pythonRuntime() {
    const configured = settings().get('pythonPath', '');
    if (!configured) {
      try { await fs.access(managedPython); return { command: managedPython, args: [] }; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return findPython(configured, process.platform, probe);
  }

  async function verifyScannerRuntime(python) {
    await probe(python.command, [...python.args, '-E', '-s', '-c',
      'import sys; import oci; sys.exit(0 if sys.version_info[:1] == (3,) and sys.version_info >= (3, 10) else 1)']);
    return python;
  }

  async function scannerRuntime() {
    try {
      return await verifyScannerRuntime(await pythonRuntime());
    } catch (error) {
      if (!settings().get('pythonPath', '')) throw error;
      return verifyScannerRuntime({ command: managedPython, args: [] });
    }
  }

  async function refreshRuntime() {
    const check = ++runtimeCheck;
    const ready = await scannerRuntime().then(() => true, () => false);
    if (check !== runtimeCheck || ready === runtimeReady) return;
    runtimeReady = ready;
    explorerChanged.fire(undefined);
    await vscode.commands.executeCommand('setContext', 'ociExposure.runtimeStatus', ready ? 'ready' : 'missing');
  }

  async function checkConnection(connect) {
    if (connect) await context.globalState.update('disconnected', false);
    const state = await (connect ? monitor.connect() : monitor.check(true));
    if (state.failure || state.warning) output.appendLine(formatConnectionError(state.failure || state.warning));
    const button = state.disconnected ? 'Connect to OCI'
      : state.mode !== 'connected' && state.failure ? 'Setup OCI CLI' : state.warning ? 'View Diagnostics' : undefined;
    return async () => {
      const choice = await vscode.window.showInformationMessage(state.reason, ...(button ? [button] : []));
      if (choice === 'Connect to OCI') await vscode.commands.executeCommand(prefix + 'connect');
      if (choice === 'Setup OCI CLI') await vscode.commands.executeCommand(prefix + 'configureCLI');
      if (choice === 'View Diagnostics') output.show();
    };
  }

  register('setupPython', async () => {
    try {
      const base = await findPython(settings().get('pythonPath', ''), process.platform, probe);
      await fs.mkdir(storage, { recursive: true, mode: 0o700 });
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Installing OCI scanner runtime' }, async () => {
        const created = await runProcess(base.command, [...base.args, '-m', 'venv', environment]);
        if (created !== 0) throw new Error('Could not create a Python virtual environment. Check Python’s venv support.');
        const install = await runProcess(managedPython, ['-m', 'pip', 'install', '-r', extensionFile('requirements.txt')]);
        if (install !== 0) throw new Error('Could not install the OCI Python SDK. Check the extension host’s package access.');
      });
      await verifyScannerRuntime({ command: managedPython, args: [] });
    } finally {
      await refreshRuntime();
    }
    vscode.window.showInformationMessage('OCI scanner runtime installed.');
  }, 'Installing Scanner Runtime');

  register('scan', async () => {
    let temporary;
    try {
      if (monitor.get().disconnected) throw new Error('Open Cloud Surface Scanner Settings and connect to OCI before running a scan.');
      const connection = await resolveConnection(settings());
      if (!connection.configPresent || !connection.profiles.includes(connection.profile) || !connection.region) {
        throw new Error('Open Cloud Surface Scanner Settings and select a configured OCI profile and region.');
      }
      if (!['api_key', 'security_token'].includes(connection.auth)) throw new Error('Select API key or security token authentication.');
      let python;
      try {
        python = await scannerRuntime();
      } catch {
        await refreshRuntime();
        const action = await vscode.window.showWarningMessage(
          'The scanner needs Python 3.10+ and the OCI Python SDK.', 'Install Scanner Runtime', 'Settings');
        if (action) return () => vscode.commands.executeCommand(
          prefix + (action === 'Install Scanner Runtime' ? 'setupPython' : 'settings'));
        return;
      }
      await fs.mkdir(storage, { recursive: true, mode: 0o700 });
      temporary = await fs.mkdtemp(path.join(storage, 'scan-'));
      const args = [...python.args, '-E', '-s', '-B', extensionFile('public_exposure.py'),
        '--config-file', connection.configFile, '--profile', connection.profile,
        '--region', connection.region, '--auth', connection.auth];
      const okeContexts = settings().get('okeContexts', {});
      for (const [clusterId, kubeContext] of Object.entries(okeContexts)) {
        args.push('--oke-context', clusterId + '=' + kubeContext);
      }
      output.appendLine('Starting OCI inventory scan.');
      const statusCode = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: 'Scanning OCI subscribed regions', cancellable: true,
      }, (progress, token) => runProcess(python.command, args, { cwd: temporary, token, progress, diagnostics: output }));
      if (statusCode === null) return;
      let reportGenerated = false;
      if (statusCode === 0 || statusCode === 2) {
        try {
          await fs.rename(path.join(temporary, reportName), cachedReport);
          reportGenerated = true;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      if (!reportGenerated) {
        output.appendLine(`OCI inventory exited with code ${statusCode} without generating a report.`);
        void vscode.window.showErrorMessage(
          'Cloud Surface Scanner: Inventory failed before generating a report.', 'Show Output',
        ).then(choice => {
          if (choice === 'Show Output') output.show();
        });
        return;
      }
      reportAvailable('openReport');
      await reportPanel();
      if (statusCode === 2) vscode.window.showWarningMessage('The inventory is incomplete. See Scan errors in the report.');
    } finally {
      if (temporary) await fs.rm(temporary, { recursive: true, force: true });
    }
  }, 'Scanning OCI Services');

  async function saveHtml(html, filename) {
    const directory = vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(os.homedir());
    const uri = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.joinPath(directory, filename), filters: { HTML: ['html'] },
    });
    if (!uri) return false;
    if (uri.scheme === 'file') await fs.writeFile(uri.fsPath, html, { mode: 0o600 });
    else await vscode.workspace.fs.writeFile(uri, html);
    return true;
  }

  function createRemediationPanel(title, enableScripts = false) {
    remediationPanel?.dispose();
    const current = vscode.window.createWebviewPanel('ociExposure.remediation', title, vscode.ViewColumn.One,
      { enableScripts, localResourceRoots: [] });
    remediationPanel = current;
    current.onDidDispose(() => {
      if (remediationPanel === current) remediationPanel = undefined;
    });
    return current;
  }

  function showRemediationPanel(html, title) {
    createRemediationPanel(title).webview.html = renderWebview(html, { saveLabel: '' });
  }

  function showRemediationResult(html, title, filename) {
    const current = createRemediationPanel(title, true);
    const messages = current.webview.onDidReceiveMessage(message => {
      if (message?.type === 'save') void vscode.commands.executeCommand(prefix + 'exportRemediation', filename);
    });
    current.onDidDispose(() => messages.dispose());
    current.webview.html = renderWebview(html, { saveLabel: 'Save as HTML' });
  }

  async function remediationFilenames() {
    const reports = await fs.readdir(remediationReports).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    return reports.filter(name => /^public-ingress-remediation-\d{8}T\d{12}Z\.html$/.test(name)).sort().reverse();
  }

  async function readRemediationReport(selected) {
    const filenames = await remediationFilenames();
    const filename = filenames.includes(selected) ? selected : filenames[0];
    if (!filename) throw new Error('Apply a public ingress preview to generate a remediation report.');
    return { filename, html: await fs.readFile(path.join(remediationReports, filename), 'utf8') };
  }

  register('openRemediation', async () => {
    const { filename, html } = await readRemediationReport();
    const title = html.includes('<title>Ingress Removal Results</title>')
      ? 'Ingress Removal Results' : 'Public Ingress Remediation';
    showRemediationResult(html, title, filename);
  }, 'Opening Remediation Report');

  register('exportRemediation', async selected => {
    const { filename, html } = await readRemediationReport(selected);
    if (await saveHtml(styleSavedReport(html), filename)) {
      vscode.window.showInformationMessage('Public ingress remediation report saved.');
    }
  }, 'Saving Remediation Report');

  function createBulkReview(review, { restoring, count, blocked, canProceed }) {
    const title = restoring ? 'Restore Removed Ingress' : 'Remove Internet-Wide Ingress';
    const current = createRemediationPanel(title, canProceed);
    const showStatus = status => {
      if (current !== remediationPanel) return;
      current.webview.html = renderBulkIngressReview(review, {
        title, restoring, count, blocked, canProceed: canProceed && !status, status,
      });
    };
    const confirmed = canProceed ? new Promise(resolve => {
      const messages = current.webview.onDidReceiveMessage(message => {
        if (message?.type !== 'reviewComplete') return;
        messages.dispose();
        closed.dispose();
        resolve(true);
      });
      const closed = current.onDidDispose(() => {
        messages.dispose();
        resolve(false);
      });
    }) : Promise.resolve(false);
    showStatus();
    return { confirmed, showStatus };
  }

  async function bulkIngress(action) {
    bulkRunning = true;
    bulkRevision++;
    let temporary;
    let restoreReview;
    try {
      const connection = await resolveConnection(settings());
      if (monitor.get().mode !== 'connected' || !connection.tenancy || !connection.region
          || !connection.profiles.includes(connection.profile) || !['api_key', 'security_token'].includes(connection.auth)) {
        throw new Error('Connect to OCI with a configured tenancy, profile, and region first.');
      }
      const python = await scannerRuntime();
      await fs.mkdir(bulkStorage, { recursive: true, mode: 0o700 });
      temporary = await fs.mkdtemp(path.join(bulkStorage, 'review-'));
      const restoring = action === 'restore';
      const run = (phase, args, title, cancellable) => vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title, cancellable,
      }, (progress, token) => runProcess(python.command, [
        ...python.args, '-E', '-s', '-B', extensionFile('ingress_bulk.py'), phase,
        ...connectionArgs(connection), '--tenancy', connection.tenancy, '--storage', bulkStorage, ...args,
      ], { cwd: temporary, diagnostics: output, progress, token: cancellable ? token : undefined }));

      const planned = await run(restoring ? 'restore-plan' : 'plan', [],
        restoring ? 'Checking saved public ingress rules against OCI' : 'Discovering public IPv4 and IPv6 ingress', true);
      if (planned === null) return;
      if (planned !== 0) throw new Error('Bulk ingress review could not finish. See the Cloud Surface Scanner output.');
      const review = JSON.parse(await fs.readFile(path.join(temporary, 'bulk-review.json'), 'utf8'));
      const controls = Object.values(review.controls);
      const count = controls.reduce((total, control) => total + control.rules.length, 0);
      const blocked = controls.filter(control => control.blocked).length;
      if (!restoring && !count) {
        vscode.window.showInformationMessage('No internet-wide IPv4 or IPv6 ingress rules were found.');
        return;
      }
      const canProceed = !blocked || count > 0;
      if (canProceed) await showOperation('Waiting for Ingress Review');
      const reviewPanel = createBulkReview(review, { restoring, count, blocked, canProceed });
      if (!canProceed) {
        void vscode.window.showWarningMessage('Restoration is blocked. Review the affected network controls in the preview.');
        return;
      }
      if (!await reviewPanel.confirmed) return;
      if (restoring) restoreReview = reviewPanel;
      const approveLabel = restoring ? (count ? 'Restore Rules' : 'Close Recovery') : 'Remove Rules';
      const detail = [
        `Tenancy ${review.tenancy}`,
        restoring
          ? 'Restored rules allow internet-wide ingress for the protocols and ports in the preview.'
          : 'Traffic relying on these rules may lose access. The recovery file has been saved.',
        blocked ? `Blocked network controls still need review (${blocked}).` : '',
      ].filter(Boolean).join('\n\n');
      const approval = await vscode.window.showWarningMessage(
        count ? `${restoring ? 'Restore' : 'Remove'} ${count} public ingress ${count === 1 ? 'rule' : 'rules'}?`
          : 'Close this bulk ingress recovery?', { modal: true, detail }, approveLabel);
      if (approval !== approveLabel) {
        restoreReview?.showStatus({ message: 'Restore canceled.' });
        return;
      }
      await showOperation(restoring ? 'Restoring Removed Ingress' : 'Removing Internet-Wide Ingress');
      restoreReview?.showStatus({ message: 'Restoring public ingress…', running: true });
      const current = await resolveConnection(settings());
      if (monitor.get().mode !== 'connected'
          || JSON.stringify(connectionArgs(current)) !== JSON.stringify(connectionArgs(connection))
          || current.tenancy !== connection.tenancy) {
        throw new Error('The OCI connection changed. Open a fresh bulk ingress review.');
      }
      const applied = await run(action, ['--approval', review.approval],
        restoring ? 'Restoring public ingress in OCI' : 'Removing public ingress in OCI', false);
      if (applied === 2 && restoring) {
        const message = 'Available rules were restored. Some controls still need review.';
        restoreReview.showStatus({ message });
        void vscode.window.showWarningMessage(message);
        return;
      }
      if (applied !== 0) throw new Error('The bulk ingress operation is incomplete. See the Cloud Surface Scanner output.');
      const message = restoring
        ? 'Public ingress restore completed.'
        : 'Public ingress rules removed. Use Restore Removed Ingress to restore them.';
      restoreReview?.showStatus({ message, completed: true });
      void vscode.window.showInformationMessage(message);
    } catch (error) {
      restoreReview?.showStatus({ message: `Restore could not finish. ${error.message}` });
      throw error;
    } finally {
      bulkRunning = false;
      await refreshBulkState(monitor.get());
      if (temporary) await fs.rm(temporary, { recursive: true, force: true });
    }
  }

  async function ingressJob(action, selectedPolicy) {
    const discover = action === 'discover';
    let temporary;
    try {
      const connection = await resolveConnection(settings());
      if (monitor.get().mode !== 'connected' || !connection.configPresent || !connection.region
          || !connection.profiles.includes(connection.profile) || !['api_key', 'security_token'].includes(connection.auth)) {
        throw new Error('Connect to OCI using a configured profile and region before restricting ingress.');
      }
      const python = await scannerRuntime();
      await fs.mkdir(storage, { recursive: true, mode: 0o700 });
      temporary = await fs.mkdtemp(path.join(storage, 'remediation-'));
      const base = [...python.args, '-E', '-s', '-B', extensionFile('ingress_remediation.py')];
      const common = ['--config-file', connection.configFile, '--profile', connection.profile,
        '--region', connection.region, '--auth', connection.auth];
      if (discover || action === 'draft') {
        const code = await vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification, title: 'Discovering public IPv4 ingress',
          cancellable: true,
        }, (progress, token) => runProcess(python.command, [...base, action, ...common],
          { cwd: temporary, progress, token, diagnostics: output }));
        if (code === null) return;
        if (code !== 0) throw new Error('Ingress policy generation failed. See the Cloud Surface Scanner output.');
        const result = path.join(temporary, discover ? 'ingress-discovery.json' : 'policy-draft.json');
        const content = await fs.readFile(result, 'utf8');
        const draft = JSON.parse(content);
        if (discover) {
          await fs.rename(result, cachedIngress);
          reportAvailable('openIngressReport');
          return await showIngressReview(draft);
        }
        if (!Object.keys(draft.controls).length) {
          const message = draft.discovery.errors.length
            ? 'No public IPv4 ingress controls were discovered. Review discovery errors in the draft.'
            : 'No public IPv4 ingress controls were discovered.';
          vscode.window.showInformationMessage(message);
        }
        const folder = vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(os.homedir());
        const destination = await vscode.window.showSaveDialog({
          defaultUri: vscode.Uri.joinPath(folder, 'ingress-policy-draft.json'),
          filters: { JSON: ['json'] },
        });
        if (!destination) return;
        if (destination.scheme === 'file') {
          await fs.writeFile(destination.fsPath, content, { mode: 0o600 });
        } else {
          await vscode.workspace.fs.writeFile(destination, Buffer.from(content));
        }
        await vscode.window.showTextDocument(destination);
        return;
      }
      const policy = path.join(temporary, 'policy.json');
      await fs.writeFile(policy, selectedPolicy, { mode: 0o600 });
      const previewCode = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: 'Checking selected ingress rules against OCI', cancellable: true,
      }, (progress, token) => runProcess(python.command, [...base, 'preview', ...common, '--policy', policy],
        { cwd: temporary, progress, token, diagnostics: output }));
      if (previewCode === null) return;
      if (previewCode !== 0) throw new Error('Ingress preview failed. See the Cloud Surface Scanner output.');
      const plan = JSON.parse(await fs.readFile(path.join(temporary, 'plan.json'), 'utf8'));
      const htmlPreview = await fs.readFile(path.join(temporary, 'preview.html'), 'utf8');
      const ready = plan.controls.filter(control => control.status === 'Ready');
      const removal = plan.action === 'remove_public_ipv4';
      if (!ready.length || (removal && ready.length !== plan.requested_controls)) {
        showRemediationPanel(htmlPreview, 'Public Ingress Preview');
        vscode.window.showInformationMessage(removal
          ? 'The removal list needs attention. See the preview for the blocked selections.'
          : 'No ingress changes are ready. See the preview for findings and blockers.');
        return;
      }
      if (!removal) {
        showRemediationPanel(htmlPreview, 'Public Ingress Preview');
        const review = await vscode.window.showInformationMessage(
          `Review the preview for ${ready.length} proposed control change(s) in ${plan.tenancy}.`, 'Apply Preview…');
        if (review !== 'Apply Preview…') return;
      }
      const ruleCount = removal ? ready.reduce((count, control) => count + control.selected.length, 0) : 0;
      const approveLabel = removal ? 'Remove Rules' : 'Apply Changes';
      const controlNames = ready.slice(0, 4).map(control => `${control.name || control.id} (${control.region})`);
      if (ready.length > controlNames.length) controlNames.push(`and ${ready.length - controlNames.length} more`);
      const approval = await vscode.window.showWarningMessage(
        removal ? `Remove ${ruleCount} public IPv4 ingress ${ruleCount === 1 ? 'rule' : 'rules'} from OCI?`
          : `Apply changes to ${ready.length} OCI network control(s)?`, {
          modal: true,
          detail: removal ? `Tenancy ${plan.tenancy}\n${controlNames.join('\n')}\n\nTraffic relying on these rules may lose access.`
            : 'Confirm the approved flows, all affected attachments, and connectivity checks from an authorized source. If verification fails, rollback can restore the original public rules.',
        }, approveLabel);
      if (approval !== approveLabel) return;
      if (monitor.get().mode !== 'connected') throw new Error('Reconnect to OCI and review the removal list again.');
      await fs.mkdir(remediationReports, { recursive: true, mode: 0o700 });
      const stamp = new Date().toISOString().replace(/[-:.]/g, '').replace('Z', '000Z');
      const filename = `public-ingress-remediation-${stamp}.html`;
      const reportPath = path.join(remediationReports, filename);
      const applyCode = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: 'Applying approved OCI ingress changes',
      }, () => runProcess(python.command, [...base, 'apply', ...common, '--report', reportPath],
        { cwd: temporary, diagnostics: output }));
      const html = await fs.readFile(reportPath, 'utf8').catch(async error => {
        if (error.code !== 'ENOENT') throw error;
        const unavailable = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Ingress Removal Results</title></head><body><main><h1>Ingress Removal Results</h1><p>The removal process exited before it wrote a verification report. See the Cloud Surface Scanner output for details.</p></main></body></html>';
        await fs.writeFile(reportPath, unavailable, { mode: 0o600 });
        return unavailable;
      });
      reportAvailable('openRemediation');
      showRemediationResult(html, removal ? 'Ingress Removal Results' : 'Public Ingress Remediation', filename);
      if (applyCode !== 0) vscode.window.showErrorMessage('Ingress remediation was incomplete. Review the report and Cloud Surface Scanner output.');
      if (removal) {
        return await fs.readFile(path.join(temporary, 'verified-controls.json'), 'utf8').then(JSON.parse, error => {
          if (error.code === 'ENOENT') return [];
          throw error;
        });
      }
    } finally {
      if (temporary) await fs.rm(temporary, { recursive: true, force: true });
    }
  }

  function storedRemovals(draft) {
    return new Map(context.globalState.get(`ingressRemoval:${draft.discovery.tenancy}`, []).map(row => [row.key, row]));
  }

  function saveRemovals(draft, queued) {
    return context.globalState.update(`ingressRemoval:${draft.discovery.tenancy}`, [...queued.values()]);
  }

  function readSavedRemovalList() {
    return fs.readFile(savedRemovalList, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
  }

  async function writeSavedRemovalList(policy) {
    await fs.mkdir(storage, { recursive: true, mode: 0o700 });
    const temporary = path.join(storage, `ingress-removal-${randomBytes(12).toString('hex')}.tmp`);
    try {
      await fs.writeFile(temporary, JSON.stringify(policy, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, savedRemovalList);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }

  function savedSelectionKeys(text, draft) {
    const policy = text && JSON.parse(text);
    return policy?.tenancy === draft.discovery.tenancy ? Object.keys(policy.selection ?? {}) : [];
  }

  async function selectPolicyFile(title, openLabel) {
    const selected = await vscode.window.showOpenDialog({ title, openLabel, canSelectMany: false, filters: { JSON: ['json'] } });
    if (selected?.length) return Buffer.from(await vscode.workspace.fs.readFile(selected[0])).toString('utf8');
  }

  async function removeSavedRules(expectedKeys, fromFile = false) {
    const saved = !fromFile && await readSavedRemovalList();
    const policy = saved && JSON.parse(saved);
    const usingSaved = Boolean(Object.keys(policy?.controls ?? {}).length);
    const selection = policy?.selection ?? {};
    if (expectedKeys && (!usingSaved || expectedKeys.size !== Object.keys(selection).length
        || [...expectedKeys].some(key => !Object.hasOwn(selection, key)))) {
      throw new Error('Save the current selection before removing rules.');
    }
    const content = usingSaved ? saved : await selectPolicyFile('Select a Saved Ingress Removal List', 'Remove Rules');
    if (!content) return;
    if (JSON.parse(content)?.action !== 'remove_public_ipv4') throw new Error('Choose a saved ingress removal list.');
    const verified = await ingressJob('preview', content);
    if (!usingSaved || !verified?.length) return;

    const removed = new Set(Object.entries(selection)
      .filter(([, identifier]) => verified.includes(identifier)).map(([key]) => key));
    if (await readSavedRemovalList() === saved) {
      for (const identifier of verified) delete policy.controls[identifier];
      for (const key of removed) delete selection[key];
      await writeSavedRemovalList(policy);
    }
    const currentDraft = ingressDraft;
    const queued = new Map(context.globalState.get(`ingressRemoval:${policy.tenancy}`, []).map(row => [row.key, row]));
    for (const key of removed) queued.delete(key);
    await context.globalState.update(`ingressRemoval:${policy.tenancy}`, [...queued.values()]);
    if (currentDraft?.discovery.tenancy === policy.tenancy && ingressPanel) {
      const currentRows = reviewRows(currentDraft);
      for (const identifier of verified) {
        const discovery = currentDraft.controls[identifier]?.discovery;
        if (discovery) discovery.public_ipv4_rules = currentRows
          .filter(row => row.identifier === identifier && !removed.has(row.key)).map(row => row.rule);
      }
      await renderIngressPanel(currentDraft, ingressPanel);
    }
  }

  async function openPolicyFiles() {
    const choice = await vscode.window.showQuickPick(['Remove Rules From File…', 'Export Saved Removal List…',
      'Use Approved Policy', 'Generate Policy Draft'], { placeHolder: 'Choose an ingress policy file action' });
    if (choice === 'Remove Rules From File…') return removeSavedRules(undefined, true);
    if (choice === 'Export Saved Removal List…') {
      const content = await readSavedRemovalList();
      if (!content || !Object.keys(JSON.parse(content).controls).length) throw new Error('Save a removal list first.');
      const directory = vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(os.homedir());
      const uri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.joinPath(directory, 'ingress-removal-list.json'), filters: { JSON: ['json'] },
      });
      if (uri?.scheme === 'file') await fs.writeFile(uri.fsPath, content, { mode: 0o600 });
      else if (uri) await vscode.workspace.fs.writeFile(uri, Buffer.from(content));
      return;
    }
    if (choice === 'Generate Policy Draft') return ingressJob('draft');
    if (!choice) return;
    const content = await selectPolicyFile('Select an Approved Ingress Policy', 'Preview Ingress Changes');
    if (content) return ingressJob('preview', content);
  }

  async function renderIngressPanel(draft, current) {
    const keys = savedSelectionKeys(await readSavedRemovalList(), draft);
    if (current !== ingressPanel) return;
    current.webview.html = renderIngressReview(draft, [...storedRemovals(draft).values()], true, keys, Boolean(busyStatus));
  }

  async function showIngressReview(draft) {
    ingressDraft = draft;
    if (!ingressPanel) {
      const current = vscode.window.createWebviewPanel('ociExposure.ingress', 'Public Ingress Rules', vscode.ViewColumn.One,
        { enableScripts: true, localResourceRoots: [], retainContextWhenHidden: true });
      ingressPanel = current;
      let pending = Promise.resolve();
      const post = message => {
        if (current === ingressPanel) return current.webview.postMessage(message);
      };
      const messages = current.webview.onDidReceiveMessage(message => {
        pending = pending.then(async () => {
          if (current !== ingressPanel || busyStatus) return;
          const currentDraft = ingressDraft;
          const queued = storedRemovals(currentDraft);
          if (message?.type === 'change') {
            if (message.selected === true) {
              const row = reviewRows(currentDraft).find(item => item.key === message.key && !item.incomplete);
              if (row) queued.set(row.key, row);
            } else if (message.selected === false) queued.delete(message.key);
            try { await saveRemovals(currentDraft, queued); }
            catch (error) {
              await post({ type: 'queue', rows: [...storedRemovals(currentDraft).values()] });
              throw error;
            }
            return;
          }
          if (!['remove', 'save-list', 'files', 'refresh', 'save-html'].includes(message?.type)) return;
          await post({ type: 'busy', value: true });
          await post({ type: 'status', text: '' });
          try {
            if (message.type === 'refresh') return await vscode.commands.executeCommand(prefix + 'restrictIngress');
            if (message.type === 'files') {
              await vscode.commands.executeCommand(prefix + 'ingressPolicyFiles');
              return;
            }
            if (message.type === 'save-html') {
              const currentRows = reviewRows(currentDraft);
              const visible = currentRows.filter(row => queued.has(row.key));
              await runOperation('Saving Ingress Rules Report', () =>
                saveHtml(renderIngressReview(currentDraft, visible), 'ingress-policies.html'));
              return;
            }
            if (message.type === 'save-list') {
              const list = removalPolicy(currentDraft.discovery.tenancy, queued.values());
              list.selection = Object.fromEntries([...queued.values()].map(row => [row.key, row.identifier]));
              await runOperation('Saving Ingress Removal List', () => writeSavedRemovalList(list));
              await post({ type: 'saved', keys: [...queued.keys()] });
              return;
            }
            if (queued.size) await vscode.commands.executeCommand(prefix + 'removeSavedIngress', new Set(queued.keys()));
          } finally {
            await post({ type: 'busy', value: false });
          }
        }).catch(error => { vscode.window.showErrorMessage(`Cloud Surface Scanner: ${error.message}`); });
      });
      current.onDidDispose(() => { messages.dispose(); ingressPanel = undefined; });
    }
    const current = ingressPanel;
    await renderIngressPanel(draft, current);
    if (current === ingressPanel) current.reveal();
  }

  register('restrictIngress', () => ingressJob('discover'), 'Scanning Ingress Rules');
  register('openIngressReport', async () => {
    if (ingressPanel) return ingressPanel.reveal();
    const draft = JSON.parse(await fs.readFile(cachedIngress, 'utf8'));
    await showIngressReview(draft);
  }, 'Opening Ingress Rules Report');
  register('removeSavedIngress', keys => removeSavedRules(keys), 'Removing Selected Ingress');
  register('removeAllPublicIngress', () => bulkIngress('remove'), 'Discovering Internet-Wide Ingress');
  register('enablePublicAccess', () => bulkIngress('restore'), 'Checking Ingress Recovery');
  register('reviewPartialIngress', () => bulkIngress('restore'), 'Checking Partial Ingress Recovery');
  register('ingressPolicyFiles', async () => {
    const verified = await openPolicyFiles();
    if (verified?.length) {
      await showOperation('Refreshing Ingress Rules');
      await ingressJob('discover');
    }
  }, 'Working with Ingress Policy Files');

  register('configureCLI', createCLIConfiguration(vscode, context, {
    settings, cwd: () => os.homedir(), output, connectionState: monitor.get,
  }), 'Setting Up OCI CLI');
  register('connect', () => checkConnection(true), 'Connecting to OCI');
  register('checkConnection', () => checkConnection(false), 'Checking OCI Connection');
  register('disconnect', async () => {
    monitor.disconnect();
    await context.globalState.update('disconnected', true);
    vscode.window.showInformationMessage('Disconnected from OCI.');
  }, 'Disconnecting from OCI');
  register('preferences', () => vscode.commands.executeCommand('workbench.action.openSettings', settingsQuery));
  register('openReport', reportPanel, 'Opening OCI Services Report');
  register('exportReport', async () => {
    let html;
    try { html = await fs.readFile(cachedReport); }
    catch (error) {
      if (error.code === 'ENOENT') throw new Error('Run a scan to generate a report.');
      throw error;
    }
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    const uri = await vscode.window.showSaveDialog({
      defaultUri: root ? vscode.Uri.joinPath(root, reportName) : undefined, filters: { HTML: ['html'] },
    });
    if (uri) {
      html = styleSavedReport(html);
      if (uri.scheme === 'file') await fs.writeFile(uri.fsPath, html, { mode: 0o600 });
      else await vscode.workspace.fs.writeFile(uri, html);
      vscode.window.showInformationMessage('OCI exposure report saved.');
    }
  }, 'Saving OCI Services Report');
  function canScan() {
    return monitor.get().mode === 'connected' && runtimeReady === true;
  }

  function settingsActions() {
    const connected = monitor.get().mode === 'connected';
    return [
      ...(!connected || runningCommand === 'configureCLI' ? [configureCLIAction] : []),
      ...(!connected || runningCommand === 'connect' ? [['connect', 'Connect to OCI']] : []),
      ...((connected && runtimeReady === false) || runningCommand === 'setupPython' ? [['setupPython', 'Install Scanner Runtime']] : []),
      ['checkConnection', 'Check OCI Connection'],
      ...(connected || runningCommand === 'disconnect' ? [['disconnect', 'Disconnect from OCI']] : []),
      ['preferences', 'VS Code Settings', 'Edit executable paths, profile, region, and authentication'],
    ];
  }

  const actionIcons = {
    restrictIngress: 'restrictIngress', openIngressReport: 'openReport', openRemediation: 'openReport',
    removeAllPublicIngress: 'removeSavedIngress',
  };
  function actionItem([name, label, detail], parent, enabled = true) {
    const item = new vscode.TreeItem(label);
    item.id = parent ? `${parent.id}/${name}` : 'publicAccess';
    const running = name === runningCommand;
    item.tooltip = running ? busyStatus : detail;
    item.iconPath = running ? new vscode.ThemeIcon('loading~spin') : iconPath(actionIcons[name] ?? name);
    if (!busyStatus && enabled) item.command = { command: prefix + name, title: label };
    else if (!enabled && !busyStatus) item.tooltip = 'Connect to OCI and set up the scanner runtime';
    return item;
  }

  function visibleReports() {
    return reportActions.filter(([name]) => availableReports.has(name));
  }

  register('actions', async () => {
    const choices = [
      ...(canScan() ? [['scan', 'Scan OCI Services'], ['restrictIngress', 'Scan Ingress Rules']] : []),
      ...visibleReports(),
      ...(canScan() && bulkActions[bulkState] ? [bulkActions[bulkState]] : []),
      ...settingsActions(),
    ].map(([name, label]) => ({ label, name }));
    const choice = await vscode.window.showQuickPick(choices, { title: 'Cloud Surface Scanner' });
    if (choice && !busyStatus) await vscode.commands.executeCommand(prefix + choice.name);
  });

  const groups = [scanItem, reportsItem, settingsItem];
  const explorer = vscode.window.createTreeView(prefix + 'explorer', {
    treeDataProvider: {
      onDidChangeTreeData: explorerChanged.event,
      getTreeItem: item => item,
      getParent: item => groups.find(parent => item.id.startsWith(`${parent.id}/`)),
      getChildren: parent => {
        const activeBulkAction = Object.values(bulkActions).find(([name]) => name === runningCommand);
        if (!parent) return [
          scanItem,
          ...(availableReports.size ? [reportsItem] : []),
          actionItem(activeBulkAction ?? bulkActions[bulkState] ?? bulkActions.remove, undefined, canScan() && Boolean(bulkActions[bulkState])),
          settingsItem,
        ];
        if (parent === scanItem) return scanActions.map(action => actionItem(action, parent, canScan()));
        if (parent === reportsItem) return visibleReports().map(action => actionItem(action, parent));
        if (parent === settingsItem) return settingsActions().map(action => actionItem(action, parent));
        return [];
      },
    },
  });
  register('settings', () => explorer.reveal(settingsItem, { expand: true, focus: true }));
  context.subscriptions.push(explorer, vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration('ociExposure.pythonPath')) void refreshRuntime();
    if (['cliPath', 'configFile', 'profile', 'region', 'auth'].some(key => event.affectsConfiguration(prefix + key))) {
      void monitor.check(true);
    }
  }), vscode.window.onDidChangeWindowState(event => {
    if (event.focused) {
      void refreshRuntime();
      void refreshBulkState(monitor.get());
    }
  }));
  void loadReportAvailability('openReport', () => fs.access(cachedReport));
  void loadReportAvailability('openIngressReport', () => fs.access(cachedIngress));
  void remediationFilenames().then(filenames => {
    if (filenames.length) reportAvailable('openRemediation');
  }).catch(error => output.appendLine(`Report availability: ${error.message}`));
  void refreshRuntime();
  void monitor.check();
}

module.exports = { activate, renderWebview };
