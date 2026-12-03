const vscode = require('vscode');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const { AsyncLocalStorage } = require('node:async_hooks');
const { requestPath } = require('./request');
const { spawn } = require('node:child_process');
const { resolveConnection, connectionArgs } = require('./connection');
const { waitUntilReady } = require('./readiness');
const { createPanel } = require('./panel');
const { trackFunctionFolders } = require('./explorer-context');
const { createApplication, waitForApplication, dataFrom } = require('./applications');
const { createCLIConfiguration } = require('./configure-cli');
const { formatConnectionError } = require('./connection-errors');
const { createResultsView } = require('./results');
const { logsArgs, formatLogs } = require('./logs');
const { formatLocalTime } = require('./time');
const { createConnectionMonitor } = require('./health');
const { generateCommand } = require('./generated-commands');
const { RULE_NAME, PREFIX, validDays, readPolicy, retentionRules } = require('./retention');
const { scaffold, validateName } = require('./scaffold');
const { findPython, ociExecutable } = require('./runtime');
const { deployArgs, uploadArgs, invokeArgs, profileArgs, supportsArchive, parseListOutput } = require('./oci');

function activate(context) {
  const output = vscode.window.createOutputChannel('OCI Functions Toolkit');
  context.subscriptions.push(output);
  trackFunctionFolders(vscode, context, output);
  const logsOutput = vscode.window.createOutputChannel('OCI Function Logs');
  context.subscriptions.push(logsOutput);
  const results = createResultsView(vscode, context, (action, target, result) =>
    vscode.commands.executeCommand(action === 'logs' ? 'ociFunctions.viewLogs' : 'ociFunctions.test',
      vscode.Uri.file(target), result));
  const running = new Set();
  const commandStatuses = new Map();
  const commandContext = new AsyncLocalStorage();
  const statuses = new Map(), connections = new Map(), lastRequests = new Map(), packagingPlatforms = new Map();
  const configFor = target => vscode.workspace.getConfiguration('ociFunctions', vscode.Uri.file(target));
  const stateKey = target => `ociFunctions.deployment:${target}`;
  const remembered = target => context.workspaceState.get(stateKey(target), {});
  const workspaceRoot = () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();
  let panel;
  const health = createConnectionMonitor({
    initialDisconnected: context.workspaceState?.get('ociFunctions.disconnected', false),
    settings: async () => {
      const cwd = workspaceRoot(), config = configFor(cwd);
      return { cwd, cliPath: config.get('cliPath', 'oci'), connection: await resolveConnection(config) };
    },
    executable: ociExecutable, args: connectionArgs,
    changed: state => {
      Promise.resolve(vscode.commands.executeCommand?.('setContext', 'ociFunctions.connected', state.mode === 'connected')).catch(() => {});
      Promise.resolve(vscode.commands.executeCommand?.('setContext', 'ociFunctions.connectionFailed', state.mode === 'local' && !state.disconnected)).catch(() => {});
      Promise.resolve(vscode.commands.executeCommand?.('setContext', 'ociFunctions.connectionErrorAvailable', Boolean(state.failure || state.warning) && !state.disconnected)).catch(() => {});
      const disconnected = Boolean(state.disconnected);
      if (context.workspaceState?.get('ociFunctions.disconnected', false) !== disconnected) {
        Promise.resolve(context.workspaceState.update('ociFunctions.disconnected', disconnected)).catch(() => {});
      }
      panel?.refresh();
    }
  });
  context.subscriptions.push(health);
  panel = createPanel(vscode, context, remembered, statuses, health.get, commandStatuses);
  Promise.resolve(vscode.commands.executeCommand?.('setContext', 'ociFunctions.connected', false)).catch(() => {});
  Promise.resolve(vscode.commands.executeCommand?.('setContext', 'ociFunctions.connectionFailed', false)).catch(() => {});
  Promise.resolve(vscode.commands.executeCommand?.('setContext', 'ociFunctions.connectionErrorAvailable', false)).catch(() => {});
  const archiveFor = target => path.join(target, 'build', `${path.basename(target)}.zip`);

  async function folder(uri, title) {
    if (uri) {
      const stat = await fs.stat(uri.fsPath);
      return stat.isDirectory() ? uri.fsPath : path.dirname(uri.fsPath);
    }
    const selected = await vscode.window.showOpenDialog({
      title, canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
      defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri
    });
    return selected?.[0].fsPath;
  }

  async function track(target) {
    if (!context.workspaceState) return;
    const targets = context.workspaceState.get('ociFunctions.targets', []);
    if (!targets.includes(target)) await context.workspaceState.update('ociFunctions.targets', [...targets, target]);
    await context.workspaceState.update('ociFunctions.lastTarget', target);
    panel.refresh();
  }
  async function workingFolder(uri, title, { interactive = true } = {}) {
    if (uri) return folder(uri, title);
    const editor = vscode.window.activeTextEditor?.document.uri;
    if (editor) {
      let current = path.dirname(editor.fsPath);
      while (true) {
        try { await fs.access(path.join(current, 'main.py')); return current; } catch { /* Check parent. */ }
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
      }
    }
    const last = context.workspaceState?.get('ociFunctions.lastTarget');
    if (last) { try { await fs.access(path.join(last, 'main.py')); return last; } catch { /* Prompt below. */ } }
    const roots = vscode.workspace.workspaceFolders || [];
    if (roots.length === 1) {
      try { await fs.access(path.join(roots[0].uri.fsPath, 'main.py')); return roots[0].uri.fsPath; } catch { /* Prompt below. */ }
    }
    if (!interactive) throw new Error("Select a function folder in Explorer or open its main.py before running Deploy and Invoke.");
    return folder(undefined, title);
  }
  function updateCommand(phase, target) {
    const operation = commandContext.getStore();
    if (!operation) return;
    const oldKey = JSON.stringify([operation.target || null, operation.id]);
    if (target && target !== operation.target) {
      if (commandStatuses.get(oldKey) === operation) commandStatuses.delete(oldKey);
      operation.target = target;
    }
    operation.phase = phase;
    commandStatuses.set(JSON.stringify([operation.target || null, operation.id]), operation);
    panel.refresh();
  }
  function clearCommand() {
    const operation = commandContext.getStore();
    if (!operation) return;
    const key = JSON.stringify([operation.target || null, operation.id]);
    if (commandStatuses.get(key) === operation) commandStatuses.delete(key);
    panel.refresh();
  }
  async function locked(target, action) {
    updateCommand('Working…', target);
    if (running.has(target)) throw new Error('An operation is already running for this function.');
    running.add(target); statuses.set(target, 'Working'); panel.refresh();
    try { return await action(); }
    catch (error) { statuses.set(target, 'Failed'); throw error; }
    // Completion notifications can stay open indefinitely; progress belongs to the work.
    finally { running.delete(target); connections.delete(target); packagingPlatforms.delete(target); if (statuses.get(target) === 'Working') statuses.delete(target); clearCommand(); }
  }

  function packagingPlatform(target) {
    const configured = configFor(target).get('pipPlatform', 'manylinux2014_x86_64');
    const state = remembered(target);
    const selected = packagingPlatforms.get(target) || state.pipPlatform || (!state.functionId && state.pendingApplication?.pipPlatform);
    if (!selected) return configured;
    const architecture = platform => /aarch64$/.test(platform) ? 'arm' : /x86_64$/.test(platform) ? 'x86' : undefined;
    return architecture(selected) && architecture(selected) === architecture(configured) ? configured : selected;
  }

  async function execute(executable, args, cwd, title, quiet = false, timeoutSeconds) {
    const config = configFor(cwd);
    updateCommand(title);
    output.show(true);
    // Do not log arguments: invocation payloads can contain private values.
    output.appendLine(`\n${title}`);
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title },
      () => new Promise((resolve, reject) => {
        let stdout = '', stderr = '';
        const env = { ...process.env,
          PYTHON: config.get('pythonPath', 'python3'),
          PYTHON_VERSION: config.get('pythonVersion', '3.12'),
          PIP_PLATFORM: packagingPlatform(cwd) };
        // OCI CLI checks this variable's presence, not its boolean value.
        // Even 'False' enables the interactive shell, which cannot run on pipes.
        for (const key of Object.keys(env)) if (key.toUpperCase() === 'OCI_CLI_AUTO_PROMPT') delete env[key];
        const child = spawn(executable, args, { cwd, shell: false, windowsHide: true, env });
        let settled = false;
        let timer;
        const finish = (error, value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error) reject(error); else resolve(value);
        };
        if (timeoutSeconds) timer = setTimeout(() => {
          const error = new Error(`${title} timed out after ${timeoutSeconds} seconds. Check OCI before retrying: the operation may still complete in the cloud. Adjust ociFunctions.apiTimeoutSeconds if needed.`);
          error.code = 'ETIMEDOUT';
          output.appendLine(error.message);
          finish(error);
          // Settle immediately even if the process never emits close.
          child.kill('SIGKILL');
        }, timeoutSeconds * 1000);
        child.stdin.end();
        child.stdout.on('data', data => { stdout += data.toString(); if (!quiet) output.append(data.toString()); });
        child.stderr.on('data', data => { stderr = (stderr + data).slice(-65536); output.append(data.toString()); });
        child.once('error', error => finish(new Error(`Unable to run ${executable}: ${error.message}`)));
        child.once('close', code => {
          if (code === 0) return finish(undefined, stdout);
          const error = new Error(`${title} failed (exit ${code}). See the OCI Functions Toolkit output.`);
          error.diagnostics = stderr + stdout.slice(-65536);
          finish(error);
        });
      }));
  }

  const cli = async (target, args, title, quiet = false) => {
    const options = args.includes('--output') && args[args.indexOf('--output') + 1] === 'json' && !args.includes('--query')
      ? [...args, '--query', '@'] : args;
    const configuredTimeout = configFor(target).get('apiTimeoutSeconds', 300);
    const timeoutSeconds = Number.isInteger(configuredTimeout) && configuredTimeout >= 1 && configuredTimeout <= 86400 ? configuredTimeout : 300;
    try {
      return await execute(await ociExecutable(configFor(target).get('cliPath', 'oci')),
        [...(connections.has(target) ? connectionArgs(connections.get(target)) : profileArgs(configFor(target))), ...options], target, title, quiet, timeoutSeconds);
    } catch (error) {
      health.reportFailure(error, connections.get(target));
      throw error;
    }
  };
  async function python(target, args, title, quiet = false) {
    const interpreter = await findPython(configFor(target).get('pythonPath', ''), process.platform,
      (command, probeArgs) => execute(command, probeArgs, target, 'Checking Python runtime', true));
    return execute(interpreter.command, [...interpreter.args, ...args], target, title, quiet);
  }

  async function build(target) {
    try { await fs.access(path.join(target, 'main.py')); }
    catch { throw new Error('Select the function directory containing main.py.'); }
    if (!await vscode.workspace.saveAll(false)) throw new Error('Save your files before generating a ZIP.');
    await python(target, ['-I', context.asAbsolutePath('scripts/generatezip.py'), target], 'Generating OCI function ZIP');
  }

  async function input(prompt, value = '', validateInput = text => text.trim() ? undefined : 'A value is required.', options = {}) {
    const result = await vscode.window.showInputBox({ title: 'OCI Functions Toolkit', prompt, value, validateInput, ...options });
    return result === undefined ? undefined : result.trim();
  }
  const ocid = type => value => value.trim().startsWith(`ocid1.${type}.`) ? undefined : `Enter a ${type} OCID.`;

  function command(id, action) {
    context.subscriptions.push(vscode.commands.registerCommand(id, async (uri, ...args) => {
      const operation = { id, target: undefined, phase: 'Working…' };
      return commandContext.run(operation, async () => {
        try {
          if (!vscode.workspace.isTrusted) throw new Error('Trust this workspace before running OCI Functions Toolkit commands.');
          // Bind progress to the selected function before connection checks start.
          if (uri?.fsPath) operation.target = await folder(uri);
          if (commandStatuses.has(JSON.stringify([operation.target || null, id]))) throw new Error('This command is already running for this function.');
          updateCommand('Working…');
          if (['deploy', 'test', 'deployAndTest', 'deployAnother', 'changeTestTarget', 'configureZipRetention', 'viewLogs'].some(name => id === `ociFunctions.${name}`)) {
            updateCommand('Connecting to OCI…');
            if (health.get().mode === 'checking') await health.check();
            if (health.get().mode === 'local') throw new Error(`${health.get().reason}. Use Build Deployment ZIP, Generate Deployment Command, or Generate Test Command, or run Check OCI Connection to retry.`);
          }
          await action(uri, ...args);
        } catch (error) {
          vscode.window.showErrorMessage(`OCI Functions Toolkit: ${error.message}`);
        } finally {
          clearCommand();
        }
      });
    }));
  }

  for (const [kind, field] of [['Function', 'functionId'], ['Application', 'applicationId']]) {
    command(`ociFunctions.copy${kind}Ocid`, async item => {
      if (!item?.target) throw new Error('Select an identifier in Deployment Details.');
      const value = remembered(item.target)[field];
      if (!value) throw new Error(`No ${kind.toLowerCase()} OCID saved.`);
      await vscode.env.clipboard.writeText(value);
      vscode.window.showInformationMessage(`${kind} OCID copied.`);
    });
  }

  command('ociFunctions.create', async uri => {
    const template = await vscode.window.showQuickPick([
      { label: 'Default template', description: 'Hello-world Python OCI function', templateId: 'default' },
      { label: 'Basic authorizer template', description: 'Basic authentication with OCI Vault secrets', templateId: 'basic-authorizer' },
      { label: 'Database authorizer template', description: 'Basic authentication with Oracle Database and OCI Vault', templateId: 'auth-db-template' }
    ], { title: 'Select OCI function template' });
    if (!template) return;
    const parent = await folder(uri, 'Select parent directory for the new function');
    if (!parent) return;
    let name = template.templateId === 'auth-db-template' ? 'auth-db-template'
      : template.templateId === 'basic-authorizer' ? 'basic-auth-template'
      : await input('New function directory name', '', validateName);
    if (!name) return;
    let target;
    while (name) {
      target = path.join(parent, name);
      let exists = false;
      try { await fs.lstat(target); exists = true; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (!exists) {
        try {
          await locked(target, () => scaffold(target, template.templateId, context.asAbsolutePath('scripts')));
          break;
        } catch (error) {
          // Also handle a folder created between the check and atomic mkdir.
          if (error.code !== 'EEXIST') throw error;
        }
      }
      name = await input('Folder already exists. Enter another function name', name, async value => {
        const invalid = validateName(value);
        if (invalid) return invalid;
        try {
          await fs.lstat(path.join(parent, value));
          return 'This name already exists. Choose another function name.';
        } catch (error) {
          if (error.code === 'ENOENT') return undefined;
          return 'Cannot access this path. Choose another name or parent folder.';
        }
      });
      if (!name) return;
    }
    await track(target);
    await vscode.window.showTextDocument(vscode.Uri.file(path.join(target, 'main.py')));
    vscode.window.showInformationMessage(`Created OCI function: ${name}`);
  });

  command('ociFunctions.generateZip', async uri => {
    const target = await workingFolder(uri, 'Select function directory containing main.py');
    if (!target) return;
    await locked(target, () => build(target));
    await track(target);
    const archive = vscode.Uri.file(archiveFor(target));
    const choice = await vscode.window.showInformationMessage(`Created ${archive.fsPath}`, 'Show in Explorer');
    if (choice) await vscode.commands.executeCommand('revealInExplorer', archive);
  });

  for (const [commandId, kind] of [['generateDeployCommand', 'deploy'], ['generateTestCommand', 'test']]) {
    command(`ociFunctions.${commandId}`, async uri => {
      const target = await workingFolder(uri, 'Select function directory');
      if (!target) return;
      await locked(target, async () => {
        if (!await vscode.workspace.saveAll(false)) throw new Error('Save your files before generating a command.');
        let connection;
        try { connection = await resolveConnection(configFor(target)); } catch { connection = {}; }
        let payload = '{}', inferredRequest = false;
        if (kind === 'test') {
          try { payload = await fs.readFile(await requestPath(target), 'utf8'); }
          catch (error) {
            if (error.code !== 'ENOENT') throw error;
            payload = await inferRequest(target, { strict: true });
            inferredRequest = true;
          }
        }
        const generated = generateCommand({ kind, target, state: remembered(target), connection, payload });
        await vscode.env.clipboard.writeText(generated);
        output.show(true);
        output.appendLine(`\nGenerated OCI ${kind === 'deploy' ? 'deployment' : 'test'} command for Cloud Shell:`);
        output.appendLine(generated);
        await track(target);
        const guidance = kind === 'deploy'
          ? 'The ZIP must already be uploaded to Object Storage; use its namespace, bucket, and object name.'
          : inferredRequest ? 'The sample body was inferred from main.py. Review sample values before running; use Edit Request Payload to customize them.' : 'The command includes the latest saved test payload.';
        vscode.window.showInformationMessage(`OCI ${kind === 'deploy' ? 'deployment' : 'test'} command copied and shown in Output. Paste into Cloud Shell and review REPLACE_ values. ${guidance}`);
      });
    });
  }

  async function connectOCI() {
    const state = await health.connect();
    if (state.mode === 'connected') vscode.window.showInformationMessage(state.warning
      ? 'OCI responded with restricted access. Expand the OCI connection row and select View Logs.'
      : `OCI Connected. Profile: ${state.connection.profile}; region: ${state.connection.region}.`);
    // Connection errors remain visible in the panel, including during retries.
  }
  command('ociFunctions.viewConnectionError', async () => {
    const state = health.get(), diagnostic = state.failure || state.warning;
    if (!diagnostic || state.disconnected) return;
    const document = await vscode.workspace.openTextDocument({ language: 'plaintext', content: formatConnectionError(diagnostic) });
    await vscode.window.showTextDocument(document, { preview: true });
  });
  command('ociFunctions.configureRegion', async () => {
    if (!vscode.workspace.workspaceFolders?.length) {
      vscode.window.showInformationMessage('Open a workspace folder before configuring its OCI region.');
      return;
    }
    const config = configFor(workspaceRoot());
    const region = await input('OCI region for workspace default connection', config.get('region', '') || health.get().connection?.region || '',
      value => /^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(value.trim()) ? undefined : 'Enter an OCI region identifier, for example us-ashburn-1.');
    if (region === undefined) return;
    await config.update('region', region, vscode.ConfigurationTarget.WorkspaceFolder);
    await connectOCI();
  });
  command('ociFunctions.configureCLI', createCLIConfiguration(vscode, context, {
    settings: () => configFor(workspaceRoot()), cwd: workspaceRoot, output, connectionState: health.get
  }));
  command('ociFunctions.checkConnection', connectOCI);
  command('ociFunctions.toggleConnection', async () => {
    if (health.get().mode === 'local') return connectOCI();
    health.disconnect();
    vscode.window.showInformationMessage('Disconnected from OCI. Local ZIP and command generation remain available.');
  });

  async function listResources(target, args, title) {
    const response = await cli(target, [...args, '--all', '--output', 'json', '--query', '@'], title, true);
    try { return parseListOutput(response); }
    catch (error) {
      output.appendLine(`${title}: unexpected CLI list output (first 4000 characters):`);
      output.appendLine(response.slice(0, 4000) || '<empty>');
      throw new Error(`${title}: ${error.message} See the OCI Functions Toolkit output for the actual response.`);
    }
  }

  async function selectApplication(target, previous) {
    let compartmentId = configFor(target).get('compartmentId', '').trim();
    if (!compartmentId) {
      let compartments = [];
      try {
        compartments = await listResources(target, ['iam', 'compartment', 'list',
          '--compartment-id-in-subtree', 'true', '--access-level', 'ACCESSIBLE'], 'Listing accessible compartments');
      } catch {
        output.appendLine('Could not list compartments. You can enter a compartment OCID directly.');
      }
      const choices = compartments.filter(item => item.id && item['lifecycle-state'] === 'ACTIVE')
        .map(item => ({ label: item.name || item.id, description: item.id,
          detail: item.id === previous.compartmentId ? 'Last used compartment' : item.description, id: item.id }))
        .sort((a, b) => Number(b.id === previous.compartmentId) - Number(a.id === previous.compartmentId)
          || a.label.localeCompare(b.label));
      choices.push({ label: 'Enter compartment OCID…', description: 'Use the root tenancy or a compartment not listed', manual: true });
      const selected = await vscode.window.showQuickPick(choices, {
        title: 'Select compartment for OCI Functions', matchOnDescription: true, matchOnDetail: true
      });
      if (!selected) return;
      compartmentId = selected.manual
        ? await input('Compartment OCID (or root tenancy OCID)', previous.compartmentId, value =>
          /^ocid1\.(compartment|tenancy)\./.test(value.trim()) ? undefined : 'Enter a compartment or tenancy OCID.')
        : selected.id;
      if (!compartmentId) return;
    }
    const applications = await listResources(target, ['fn', 'application', 'list',
      '--compartment-id', compartmentId], 'Listing OCI Functions applications');
    const choices = applications.filter(app => app.id && app['lifecycle-state'] === 'ACTIVE')
      .map(app => ({ label: app['display-name'] || app.id, description: app.id,
        detail: [app.shape, app.id === previous.applicationId ? 'Last used application' : ''].filter(Boolean).join(' • '), id: app.id }))
      .sort((a, b) => Number(b.id === previous.applicationId) - Number(a.id === previous.applicationId)
        || a.label.localeCompare(b.label));
    const connection = connections.get(target);
    const pending = previous.pendingApplication;
    const matchingPending = pending && pending.compartmentId === compartmentId &&
      ['profile', 'region', 'configFile', 'auth'].every(key => pending.connection?.[key] === connection?.[key]);
    if (matchingPending) {
      const found = choices.find(item => item.id === pending.applicationId);
      if (found) { found.detail = 'Previously created application · retained for reuse'; found.pending = true; }
      else choices.unshift({ label: pending.applicationName, description: pending.applicationId,
        detail: 'Previously created application · select to check readiness', id: pending.applicationId, pending: true });
    }
    choices.unshift({ label: '$(add) Create Application…', description: 'Use an existing VCN and subnet', create: true });
    const selected = await vscode.window.showQuickPick(choices, {
      title: 'Select OCI Functions application', placeHolder: choices.length === 1
        ? 'No active applications. Create one using an existing network.' : 'Select an application or create one',
      matchOnDescription: true, matchOnDetail: true
    });
    if (!selected) return;
    if (selected.create) {
      return createApplication({ vscode, target, compartmentId, applications, config: configFor(target), connection,
        list: (args, title) => listResources(target, args, title),
        cli: (args, title) => cli(target, args, title, true), input, output,
        timeoutMs: configFor(target).get('readinessTimeoutSeconds', 300) * 1000,
        onCreated: async application => {
          await context.workspaceState.update(stateKey(target), { ...remembered(target), pendingApplication: { ...application, connection } });
          await track(target);
        } });
    }
    if (matchingPending && selected.id === pending.applicationId) {
      await waitForApplication(pending.applicationId, {
        timeoutMs: configFor(target).get('readinessTimeoutSeconds', 300) * 1000,
        read: async id => dataFrom(await cli(target, ['fn', 'application', 'get', '--application-id', id, '--output', 'json'], 'Checking retained application readiness', true), 'application')
      });
      return { compartmentId, applicationId: pending.applicationId, applicationName: pending.applicationName,
        pipPlatform: pending.pipPlatform, shape: pending.shape };
    }
    return { compartmentId, applicationId: selected.id, applicationName: selected.label,
      ...(selected.id === previous.applicationId && previous.pipPlatform ? { pipPlatform: previous.pipPlatform, shape: previous.shape } : {}) };
  }

  async function functionDetails(target, functionId) {
    const response = await cli(target, ['fn', 'function', 'get', '--function-id', functionId,
      '--output', 'json'], 'Reading deployed function details', true);
    let data;
    try { data = JSON.parse(response).data; } catch { /* Validate below. */ }
    if (!data?.['application-id'] || !data?.['compartment-id'] || !data?.['display-name']) {
      throw new Error('OCI CLI did not return the function name, application, and compartment.');
    }
    return data;
  }

  async function chooseFunctionName(target, settings, previous, existing) {
    let name = existing?.['display-name'] || previous.name || path.basename(target);
    let askName = !existing;
    while (true) {
      if (askName) {
        name = await input('Function display name', name);
        if (!name) return false;
        const matches = await listResources(target, ['fn', 'function', 'list',
          '--application-id', settings.applicationId, '--display-name', name], 'Checking existing function name');
        const live = matches.filter(item => item['display-name'] === name && item['lifecycle-state'] !== 'DELETED');
        if (live.length > 1) throw new Error('More than one function matched this name. Select a function by OCID.');
        existing = live[0];
      }
      if (!existing) { settings.name = name; return true; }
      const selected = await vscode.window.showQuickPick([
        { label: `Use existing function: ${name}`, description: existing.id, action: 'reuse' },
        { label: 'Change function name', description: 'Deploy using another name in this application', action: 'change' }
      ], { title: 'Function already exists' });
      if (!selected) return false;
      if (selected.action === 'reuse') {
        if (existing['lifecycle-state'] && existing['lifecycle-state'] !== 'ACTIVE') {
          throw new Error(`Function "${name}" is ${existing['lifecycle-state']}. Wait until it is ACTIVE before updating.`);
        }
        settings.functionId = existing.id;
        settings.name = name;
        return true;
      }
      existing = undefined;
      askName = true;
    }
  }

  async function ensureBucket(target, settings) {
    const compartmentId = configFor(target).get('bucketCompartmentId', '').trim() || settings.compartmentId;
    if (!compartmentId) throw new Error('Cannot determine the bucket compartment. Configure ociFunctions.bucketCompartmentId.');
    const response = await cli(target, ['os', 'ns', 'get', '--compartment-id', compartmentId,
      '--output', 'json'], 'Resolving Object Storage namespace', true);
    let namespace;
    try { namespace = JSON.parse(response).data; } catch { /* Validate below. */ }
    if (typeof namespace !== 'string' || !namespace) throw new Error('OCI CLI did not return an Object Storage namespace.');
    const bucketName = 'ocifunctions';
    const list = () => listResources(target, ['os', 'bucket', 'list', '--compartment-id', compartmentId,
      '--namespace-name', namespace], 'Checking deployment bucket');
    const find = buckets => buckets.find(bucket => bucket.name === bucketName);
    let bucket = find(await list());
    if (!bucket) {
      try {
        const created = await cli(target, ['os', 'bucket', 'create', '--compartment-id', compartmentId,
          '--namespace-name', namespace, '--name', bucketName, '--public-access-type', 'NoPublicAccess',
          '--storage-tier', 'Standard', '--output', 'json'], 'Creating deployment bucket ocifunctions', true);
        bucket = JSON.parse(created).data;
        if (bucket?.name !== bucketName) throw new Error('OCI CLI did not confirm bucket creation.');
      } catch (error) {
        // Another deployment may have created it after our list request.
        try { bucket = find(await list()); } catch { /* Keep the original error. */ }
        if (!bucket) throw new Error(`${error.message} Could not create or reuse bucket "${bucketName}" in the selected compartment. Check bucket-create permissions and whether the name is used in another compartment.`);
      }
    }
    if (bucket['storage-tier'] === 'Archive') throw new Error('The ocifunctions bucket uses Archive storage. Use a Standard deployment bucket compartment.');
    output.appendLine(`Using deployment bucket: ${bucketName}`);
    return { namespace, bucketName, compartmentId };
  }

  async function prepareConnection(target, previous, change = false) {
    if (previous.connection && !change) { connections.set(target, previous.connection); return previous.connection; }
    const resolved = await resolveConnection(configFor(target));
    if (change) {
      const profiles = [...new Set([resolved.profile, ...resolved.profiles])];
      const profile = await vscode.window.showQuickPick(profiles, { title: 'OCI CLI profile for this target' });
      if (!profile) return;
      if (profile !== resolved.profile) {
        const config = configFor(target);
        Object.assign(resolved, await resolveConnection({ get: (key, fallback) => key === 'profile' ? profile : config.get(key, fallback) }));
      }
      resolved.region = await input('OCI region for this target', resolved.region);
      if (!resolved.region) return;
    } else if (!resolved.region) {
      resolved.region = await input('OCI region for this target', 'us-ashburn-1');
      if (!resolved.region) return;
    }
    const { profiles, ...connection } = resolved;
    connections.set(target, connection);
    return connection;
  }

  async function checkArchiveSupport(target, updating) {
    const args = updating ? ['fn', 'function', 'update', 'archive-function', '--help']
      : ['fn', 'function', 'create', 'archive-function', 'object-storage', 'fn-update-runtime-config', '--help'];
    const help = await cli(target, args, 'Checking OCI CLI archive deployment support', true);
    if (!supportsArchive(help, updating)) throw new Error(`OCI CLI at "${configFor(target).get('cliPath', 'oci')}" does not support this code-only deployment command. Upgrade this OCI CLI installation, or set ociFunctions.cliPath to a compatible executable.`);
  }

  async function deploy(target, another = false) {
    try { await fs.access(path.join(target, 'main.py')); }
    catch { throw new Error('Select the function directory containing main.py.'); }
    const previous = remembered(target);
    const connection = await prepareConnection(target, previous, another);
    if (!connection) return;
    if (!previous.functionId || another) packagingPlatforms.set(target, configFor(target).get('pipPlatform', 'manylinux2014_x86_64'));
    let settings;
    if (previous.functionId && !another) {
      // A failed lookup stops rather than silently switching identities/targets.
      let existing;
      try { existing = await functionDetails(target, previous.functionId); }
      catch (error) { throw new Error(`${error.message} Use Deploy to Another Target to select or recover a target.`); }
      if (existing['lifecycle-state'] !== 'ACTIVE') throw new Error(`Target function is ${existing['lifecycle-state']}. Check its work request or use Deploy to Another Target.`);
      settings = { functionId: previous.functionId, name: existing['display-name'],
        applicationId: existing['application-id'], compartmentId: existing['compartment-id'], applicationName: previous.applicationName,
        ...(existing['application-id'] === previous.applicationId && previous.pipPlatform ? { pipPlatform: previous.pipPlatform, shape: previous.shape } : {}) };
    } else {
      const mode = await vscode.window.showQuickPick(['Create new function', 'Update existing function'],
        { title: 'Deploy ZIP to OCI Functions' });
      if (!mode) return;
      await checkArchiveSupport(target, mode === 'Update existing function');
      settings = {};
      if (mode === 'Update existing function') {
        const functionId = await input('Function OCID to update', another ? '' : previous.functionId, ocid('fnfunc'));
        if (!functionId) return;
        const existing = await functionDetails(target, functionId);
        settings.applicationId = existing['application-id']; settings.compartmentId = existing['compartment-id'];
        if (!await chooseFunctionName(target, settings, another ? {} : previous, { ...existing, id: functionId })) return;
      } else {
        const application = await selectApplication(target, previous);
        if (!application) return;
        Object.assign(settings, application);
        if (settings.pipPlatform) packagingPlatforms.set(target, settings.pipPlatform);
        if (!await chooseFunctionName(target, settings, another ? {} : previous)) return;
      }
      if (!settings.functionId) {
        const defaults = previous.defaults || {};
        settings.runtime = defaults.runtime || 'python312.ol9';
        settings.memory = defaults.memory || '256';
        settings.handler = defaults.handler || 'main.handler';
        const match = settings.runtime.match(/^python(\d)(\d+)\./);
        if (match && `${match[1]}.${match[2]}` !== configFor(target).get('pythonVersion', '3.12')) {
          throw new Error('Packaging Python version does not match the selected runtime. Update ociFunctions.pythonVersion before deploying.');
        }
      }
    }
    if (settings.pipPlatform) packagingPlatforms.set(target, settings.pipPlatform);
    await checkArchiveSupport(target, Boolean(settings.functionId));
    await build(target);
    const archive = archiveFor(target);
    if ((await fs.stat(archive)).size > 250 * 1024 * 1024) throw new Error('Object Storage function archives are limited to 250 MB. Reduce the ZIP.');
    const source = await ensureBucket(target, settings);
    const name = (settings.name || path.basename(target)).replace(/[^a-zA-Z0-9_-]/g, '_');
    source.objectName = `oci-functions/${name}/${Date.now()}-${randomUUID()}.zip`;
    const uploaded = await cli(target, uploadArgs(source, archive), 'Uploading function ZIP to Object Storage', true);
    let uploadResult;
    try { uploadResult = JSON.parse(uploaded); } catch { /* Validate below. */ }
    if (!uploadResult?.etag) throw new Error('Object Storage did not confirm the upload. Deployment was not submitted.');
    output.appendLine(`Uploaded archive: oci://${source.bucketName}@${source.namespace}/${source.objectName}`);
    // Verifies the uploaded reference under CLI credentials. Application-principal
    // IAM access is enforced by OCI during the asynchronous deployment.
    await cli(target, ['os', 'object', 'head', '--namespace-name', source.namespace,
      '--bucket-name', source.bucketName, '--name', source.objectName, '--output', 'json'], 'Verifying uploaded archive', true);
    let response;
    try { response = await cli(target, deployArgs(settings, source), 'Submitting OCI function deployment'); }
    catch (error) {
      throw new Error(`${error.message} The uploaded archive is retained in bucket "${source.bucketName}" as "${source.objectName}". Check that the Functions application resource principal can read it.`);
    }
    let result;
    try { result = JSON.parse(response); } catch { /* Recover function ID by exact name if necessary. */ }
    let functionId = result?.data?.id || settings.functionId;
    if (!functionId) {
      const matches = await listResources(target, ['fn', 'function', 'list', '--application-id', settings.applicationId,
        '--display-name', settings.name], 'Resolving deployed function');
      functionId = matches.find(item => item['display-name'] === settings.name && item['lifecycle-state'] !== 'DELETED')?.id;
    }
    const state = { defaults: previous.defaults, ...settings, connection, functionId, storage: source,
      workRequestId: result?.['opc-work-request-id'], status: 'Deployment submitted', testTarget: undefined };
    await context.workspaceState.update(stateKey(target), state);
    lastRequests.delete(target);
    statuses.set(target, state.status);
    await track(target);
    output.appendLine(`Target: ${state.name} · ${connection.profile} · ${connection.region}`);
    return state;
  }

  async function ready(target, state) {
    const result = await waitUntilReady({ functionId: state.functionId, workRequestId: state.workRequestId,
      timeoutMs: configFor(target).get('readinessTimeoutSeconds', 300) * 1000,
      readFunction: id => functionDetails(target, id),
      readWorkRequest: async id => {
        const response = await cli(target, ['fn', 'work-request', 'get', '--work-request-id', id,
          '--output', 'json', '--query', '@'], 'Checking deployment work request', true);
        const work = JSON.parse(response).data;
        if (!work?.status) throw new Error('OCI CLI did not return a deployment work-request status.');
        return work;
      },
      lookupFunction: async () => {
        if (!state.applicationId || !state.name) return;
        const items = await listResources(target, ['fn', 'function', 'list', '--application-id', state.applicationId,
          '--display-name', state.name], 'Resolving deployment target');
        return items.find(item => item['display-name'] === state.name && item['lifecycle-state'] !== 'DELETED')?.id;
      }
    });
    return { ...state, functionId: result.functionId, name: result.details['display-name'], workRequestId: undefined };
  }

  async function inferRequest(target, { strict = false } = {}) {
    try {
      const inferred = await python(target, ['-I', context.asAbsolutePath('scripts/infer-payload.py'), path.join(target, 'main.py')],
        'Generating sample JSON from main.handler', true);
      return JSON.stringify(JSON.parse(inferred), null, 2);
    } catch {
      if (strict) throw new Error('Could not infer the request body from main.py. Check that Python 3.10+ is available and main.py defines a valid handler, or create test data.json with your request JSON.');
      output.appendLine('Could not infer the request body. Enter JSON manually.'); return '{}';
    }
  }
  async function editRequest(target) {
    const file = await requestPath(target);
    try { await fs.access(file); }
    catch { await fs.writeFile(file, await inferRequest(target) + '\n', { flag: 'wx' }); }
    await vscode.window.showTextDocument(vscode.Uri.file(file));
  }
  const requestKey = state => JSON.stringify([state.functionId, state.connection]);

  async function testFunction(target, { override, payload: suppliedPayload } = {}) {
    const previous = remembered(target);
    const deployed = Boolean(previous.functionId || previous.workRequestId || previous.applicationId && previous.name);
    let state = override || previous.testTarget || (deployed ? previous : {});
    if (!await prepareConnection(target, state)) return;
    state = { ...state, connection: connections.get(target) };
    if (!state.functionId && !state.workRequestId && !(state.applicationId && state.name)) {
      const functionId = await input('Deployed function OCID to invoke', '', ocid('fnfunc'));
      if (!functionId) return;
      state = { functionId, connection: connections.get(target) };
    }
    if (!await vscode.workspace.saveAll(false)) throw new Error('Save your files before testing.');
    let payload;
    const cached = lastRequests.get(target);
    let saved;
    if (suppliedPayload === undefined) {
      try { saved = await fs.readFile(await requestPath(target), 'utf8'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    if (suppliedPayload !== undefined) {
      payload = suppliedPayload;
    } else if (saved !== undefined) {
      // Always prefer the latest saved file over an earlier in-memory request.
      try { JSON.parse(saved); } catch { throw new Error('Test payload is invalid JSON. Use Edit Request Payload to correct test data.json or test-request.json.'); }
      payload = saved;
    } else if (cached?.key === requestKey(state)) {
      payload = cached.payload;
    } else {
      const sample = await inferRequest(target);
      payload = await input('Review generated JSON request body (invokes the deployed function)', JSON.stringify(JSON.parse(sample)), value => {
        try { JSON.parse(value); return undefined; } catch { return 'Enter valid JSON.'; }
      }, { password: /authorization|password|token|secret/i.test(sample) });
      if (payload === undefined) return;
    }
    if (Buffer.byteLength(payload, 'utf8') > 6 * 1024 * 1024) throw new Error('Test request exceeds the OCI 6 MB request limit.');
    const active = await ready(target, state);
    const started = performance.now();
    let response;
    try {
      response = await cli(target, invokeArgs(active.functionId, payload), 'Invoking deployed OCI function', true);
    } catch (error) {
      results.show(target, { ...active, success: false, durationMs: Math.round(performance.now() - started),
        completedAt: new Date().toISOString(), response: error.diagnostics || error.message });
      throw error;
    }
    results.show(target, { ...active, success: true, durationMs: Math.round(performance.now() - started),
      completedAt: new Date().toISOString(), response });
    lastRequests.set(target, { key: requestKey(active), payload }); // Memory only; never saved in workspace state.
    if (active.functionId === previous.functionId || deployed && !previous.testTarget) {
      await context.workspaceState.update(stateKey(target), { ...previous, functionId: active.functionId, workRequestId: undefined, status: 'Ready', statusCheckedAt: new Date().toISOString() });
    } else {
      await context.workspaceState.update(stateKey(target), { ...previous, statusCheckedAt: new Date().toISOString(), testTarget: { functionId: active.functionId,
        name: active.name, connection: connections.get(target) } });
    }
    statuses.set(target, 'Ready'); await track(target);
    return 'completed';
  }

  async function dispatchTestResult(target, result) {
    if (result !== 'completed') return;
    const action = await vscode.window.showInformationMessage('Invocation completed. See Test Results for the response.',
      'Invoke Function', 'Change target');
    if (action === 'Invoke Function') return vscode.commands.executeCommand('ociFunctions.test', vscode.Uri.file(target));
    if (action === 'Change target') return vscode.commands.executeCommand('ociFunctions.changeTestTarget', vscode.Uri.file(target));
  }

  command('ociFunctions.deploy', async uri => {
    const target = await workingFolder(uri, 'Select function directory to deploy');
    if (!target) return;
    const state = await locked(target, () => deploy(target));
    if (state) {
      const action = await vscode.window.showInformationMessage(`Deployment submitted: ${state.name}.`, 'Invoke Function', 'Deploy to Another Target');
      if (action === 'Invoke Function') return vscode.commands.executeCommand('ociFunctions.test', vscode.Uri.file(target));
      if (action) return vscode.commands.executeCommand('ociFunctions.deployAnother', vscode.Uri.file(target));
    }
  });
  command('ociFunctions.deployAnother', async uri => {
    const target = await workingFolder(uri, 'Select function directory to deploy');
    if (!target) return;
    const state = await locked(target, () => deploy(target, true));
    if (state) vscode.window.showInformationMessage(`Deployment submitted to ${state.name}.`);
  });
  command('ociFunctions.deployAndTest', async uri => {
    const target = await workingFolder(uri, 'Select function directory to deploy and test', { interactive: false });
    if (!target) return;
    const result = await locked(target, async () => {
      const previous = remembered(target);
      if (!previous.functionId || !previous.connection?.region) {
        throw new Error('Deploy and Invoke requires a saved deployment target and region. Run Deploy once to configure this folder.');
      }
      if (!await vscode.workspace.saveAll(false)) throw new Error('Save your files before deploying and testing.');
      let payload;
      try { payload = await fs.readFile(await requestPath(target), 'utf8'); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        throw new Error('Deploy and Invoke requires test data.json (or test-request.json). Use Edit Request Payload to create it before running again.');
      }
      try { JSON.parse(payload); }
      catch { throw new Error('Test payload is invalid JSON. Use Edit Request Payload to correct test data.json or test-request.json.'); }
      if (Buffer.byteLength(payload, 'utf8') > 6 * 1024 * 1024) throw new Error('Test request exceeds the OCI 6 MB request limit.');
      const state = await deploy(target);
      const active = await ready(target, state);
      await context.workspaceState.update(stateKey(target), { ...active, status: 'Ready', statusCheckedAt: new Date().toISOString() });
      return testFunction(target, { override: active, payload });
    });
    if (result === 'completed') vscode.window.showInformationMessage('Deployment and invocation completed. See Test Results for the response.');
  });

  command('ociFunctions.test', async (uri, override) => {
    const target = await workingFolder(uri, 'Select function directory to test');
    if (!target) return;
    const result = await locked(target, () => testFunction(target, { override }));
    await dispatchTestResult(target, result);
  });
  command('ociFunctions.viewLogs', async (uri, override) => {
    const target = await workingFolder(uri, 'Select function directory for logs');
    if (!target) return;
    await locked(target, async () => {
      const previous = remembered(target);
      const state = override || previous.testTarget || previous;
      if (!state.functionId) throw new Error('No function selected. Run Deploy or Select Invocation Target first.');
      if (!await prepareConnection(target, state)) return;
      const details = await functionDetails(target, state.functionId);
      const config = configFor(target);
      const logCompartment = config.get('logCompartmentId', '').trim() || details['compartment-id'];
      const hours = config.get('logLookbackHours', 24);
      const args = logsArgs(logCompartment, state.functionId, new Date(), hours);
      logsOutput.clear();
      logsOutput.show(true);
      logsOutput.appendLine(`\n${details['display-name'] || state.functionId} · ${connections.get(target).profile} · ${connections.get(target).region}`);
      logsOutput.appendLine(`Function: ${state.functionId} · Last ${hours} hours · Latest 100 entries`);
      logsOutput.appendLine(`Log compartment: ${logCompartment}`);
      try {
        const response = await cli(target, args, 'Reading function logs', true);
        logsOutput.appendLine(`Fetched at: ${formatLocalTime(new Date())}`);
        logsOutput.appendLine('Recent invocation output may take time to become searchable in OCI. Run View Function Logs again to refresh.');
        logsOutput.appendLine(formatLogs(response, hours, state.functionId));
      } catch (error) {
        logsOutput.appendLine(error.diagnostics || error.message);
        logsOutput.appendLine('Unable to read logs. Check Logging read permissions and that invocation logging is enabled on the application.');
        throw error;
      } finally {
        // execute() shows the general output channel; restore the requested logs.
        logsOutput.show(true);
      }
    });
  });
  command('ociFunctions.editRequest', async uri => {
    const target = await workingFolder(uri, 'Select function directory');
    if (target) await locked(target, () => editRequest(target));
  });
  command('ociFunctions.changeTestTarget', async uri => {
    const target = await workingFolder(uri, 'Select function directory');
    if (!target) return;
    await locked(target, async () => {
      const previous = remembered(target);
      const connection = await prepareConnection(target, previous.testTarget || previous, true);
      if (!connection) return;
      const application = await selectApplication(target, previous);
      if (!application) return;
      const functions = await listResources(target, ['fn', 'function', 'list', '--application-id', application.applicationId], 'Listing deployed functions');
      const selected = await vscode.window.showQuickPick(functions.filter(f => f['lifecycle-state'] === 'ACTIVE')
        .map(f => ({ label: f['display-name'], description: f.id, id: f.id })), { title: 'Select test function' });
      if (!selected) return;
      await context.workspaceState.update(stateKey(target), { ...previous, statusCheckedAt: new Date().toISOString(), testTarget: { functionId: selected.id, name: selected.label, connection } });
      lastRequests.delete(target); await track(target);
      vscode.window.showInformationMessage(`Invocation target: ${selected.label}. Run Invoke Function to invoke it.`);
    });
  });
  command('ociFunctions.advanced', async uri => {
    const target = await workingFolder(uri, 'Select function directory');
    if (!target) return;
    await locked(target, async () => {
      const previous = remembered(target), defaults = previous.defaults || {};
      const runtime = await input('Managed Python runtime for new functions', defaults.runtime || 'python312.ol9');
      if (!runtime) return;
      const memory = await input('Memory in MiB', defaults.memory || '256', value => /^[1-9]\d*$/.test(value) ? undefined : 'Enter a positive integer.');
      if (!memory) return;
      const handler = await input('Handler for new functions', defaults.handler || 'main.handler', value => /^[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)+$/.test(value) ? undefined : 'Enter module.handler.');
      if (!handler) return;
      await context.workspaceState.update(stateKey(target), { ...previous, defaults: { runtime, memory, handler } });
      await track(target);
      vscode.window.showInformationMessage('New-function defaults saved. Existing function settings are preserved. Match ociFunctions.pythonVersion to the runtime.');
    });
  });
  command('ociFunctions.configureZipRetention', async uri => {
    const target = await workingFolder(uri, 'Select function directory');
    if (!target) return;
    await locked(target, async () => {
      const previous = remembered(target);
      if (!await prepareConnection(target, previous)) return;
      const bucketName = previous.storage?.bucketName || 'ocifunctions';
      let namespace = previous.storage?.namespace;
      if (!namespace) {
        const response = await cli(target, ['os', 'ns', 'get', '--output', 'json'], 'Resolving deployment bucket namespace', true);
        try { namespace = JSON.parse(response).data; } catch { /* Validate below. */ }
      }
      if (typeof namespace !== 'string' || !namespace.trim()) throw new Error('OCI CLI did not return an Object Storage namespace.');
      const location = ['--namespace-name', namespace, '--bucket-name', bucketName];
      // A bucket read distinguishes an absent policy from unauthorized policy access.
      // Never interpret a generic 404 as permission to replace a policy with [].
      const bucketResponse = await cli(target, ['os', 'bucket', 'get', ...location, '--output', 'json'], 'Reading deployment bucket lifecycle details', true);
      let bucket;
      try { bucket = JSON.parse(bucketResponse).data; } catch { /* Validate below. */ }
      if (bucket?.name !== bucketName || !Object.hasOwn(bucket, 'object-lifecycle-policy-etag')
        || bucket['object-lifecycle-policy-etag'] !== null && (typeof bucket['object-lifecycle-policy-etag'] !== 'string' || !bucket['object-lifecycle-policy-etag'].trim())) {
        throw new Error('OCI CLI did not confirm the bucket lifecycle policy state. ZIP retention was not changed.');
      }
      let policy = { rules: [], etag: undefined };
      if (bucket['object-lifecycle-policy-etag'] !== null) {
        policy = readPolicy(await cli(target, ['os', 'object-lifecycle-policy', 'get', ...location, '--output', 'json'], 'Reading ZIP retention policy', true));
      }
      const existing = policy.rules.find(rule => rule.name === RULE_NAME);
      const current = existing?.isEnabled ? `${existing.timeAmount} ${existing.timeUnit?.toLowerCase()}` : 'extension cleanup disabled';
      const choice = await vscode.window.showQuickPick([
        { label: 'Keep indefinitely', description: 'Disable only the extension cleanup rule; other rules still apply', days: 0 },
        { label: 'Delete after N days', description: `All ${PREFIX} objects, including existing and currently deployed ZIPs`, days: undefined }
      ], { title: `Configure Configure ZIP Cleanup — ${bucketName} (bucket-wide)`, placeHolder: `Current: ${current}. Applies to all functions using this bucket.` });
      if (!choice) return;
      let days = choice.days;
      if (days === undefined) {
        const value = await input('Days before deleting all deployment ZIPs (bucket-wide, includes current deployment)',
          existing?.timeUnit === 'DAYS' && validDays(existing.timeAmount) ? String(existing.timeAmount) : '30',
          value => validDays(value) ? undefined : 'Enter a positive whole number of days.');
        if (value === undefined) return;
        days = Number(value);
      }
      const rules = retentionRules(policy.rules, days);
      if (rules) {
        // A file avoids native Windows quoting and command-line length limits.
        const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'oci-zip-retention-'));
        try {
          const file = path.join(temporary, 'rules.json');
          await fs.writeFile(file, JSON.stringify(rules), { mode: 0o600 });
          const condition = policy.etag ? ['--if-match', policy.etag] : ['--if-none-match', '*'];
          await cli(target, ['os', 'object-lifecycle-policy', 'put', ...location, '--items', `file://${file}`,
            ...condition, '--force', '--output', 'json'], 'Updating ZIP retention policy', true);
        } catch (error) {
          throw new Error(`${error.message} ZIP retention was not confirmed. Check lifecycle-policy permissions, Object Storage service permissions, or concurrent policy changes, then retry.`);
        } finally { await fs.rm(temporary, { recursive: true, force: true }); }
      }
      output.show(true);
      const message = days === 0 ? `ZIP retention for ${bucketName}: extension cleanup disabled. Other lifecycle rules still apply.`
        : `ZIP retention for ${bucketName}: delete ${PREFIX} objects after ${days} days, including current deployment ZIPs. OCI performs deletion asynchronously.`;
      output.appendLine(message);
      vscode.window.showInformationMessage(message);
      await track(target);
    });
  });
  command('ociFunctions.refresh', async () => panel.refresh());
  if (vscode.workspace.onDidChangeConfiguration) context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration('ociFunctions')) void health.check(true);
  }));
  if (vscode.workspace.onDidChangeWorkspaceFolders) context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => { void health.check(true); }));
  // Cache until settings change, an authentication/network failure, or an explicit retry.
  if (vscode.workspace.isTrusted && vscode.window.registerTreeDataProvider) void health.check();
}
module.exports = { activate };
