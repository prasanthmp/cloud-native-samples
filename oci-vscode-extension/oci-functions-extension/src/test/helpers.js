const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const functionId = 'ocid1.fnfunc.oc1.test.function';
const applicationId = 'ocid1.fnapp.oc1.test.application';
const flag = (args, name) => args[args.indexOf(name) + 1];
function harness(target, { inputs = [], mode, responses = [], inferred = '{}', inferenceCode = 0, applications = [{ id: applicationId, 'display-name': 'my-function-app', 'lifecycle-state': 'ACTIVE' }], compartments = [{ id: 'ocid1.compartment.oc1.test.example', name: 'Development', 'lifecycle-state': 'ACTIVE' }], selectedApplicationId, cancelPicker, compartmentId = '', listError, buckets = [{ name: 'ocifunctions' }], bucketCreateError = false, functions = [], functionListOutput, functionChoices = [], uploadError = false, bucketCompartmentId = '', initialState = [], configOverrides = {}, informationMessage, workspaceFolders, functionReads = [], workStates = [], headError = false, pickAnswers = {}, healthError, networkReply, applicationReply, retentionRules = null, policyEtag = 'policy-etag', lifecycleGetResponse, lifecycleGetError = false, lifecyclePutError = false, bucketGetError = false, bucketLifecycleState, help = '--namespace --bucket-name --object-name --function-id --functions-runtime-name --handler' } = {}) {
  const handlers = new Map();
  const webviews = [], documents = [], configUpdates = [];
  const commandSnapshots = [], channelShows = [], channelClears = [], channelContents = new Map();
  const healthCalls = [], opened = [], clipboard = [];
  const state = new Map(initialState);
  const calls = [];
  const helpCalls = [];
  const inferenceCalls = [];
  const probeCalls = [];
  const listCalls = [];
  const functionListCalls = [];
  const storageCalls = [];
  const lifecycleWrites = [];
  const lookupCalls = [];
  const workCalls = [], applicationCalls = [], networkCalls = [];
  const orderedCalls = [];
  const pickers = [];
  const prompts = [];
  const messages = [];
  const errors = [];
  const logs = [];
  const config = { update: async (key, value, scope) => { configUpdates.push({ key, value, scope }); configOverrides[key] = value; }, get: (key, fallback) => ({ cliPath: '/usr/local/bin/oci', profile: 'DEV', region: 'us-ashburn-1', compartmentId, bucketCompartmentId, ...configOverrides })[key] ?? fallback };
  const mock = {
    env: { clipboard: { writeText: async value => { clipboard.push(value); } } },
    ConfigurationTarget: { WorkspaceFolder: 3 },
    ViewColumn: { Beside: 2 },
    Uri: { file: fsPath => ({ fsPath }) }, ProgressLocation: { Notification: 15 },
    workspace: { isTrusted: true, workspaceFolders, openTextDocument: async document => { documents.push(document); return document; }, getConfiguration: () => config, saveAll: async () => true },
    window: {
      createWebviewPanel: (type, title, column, options) => {
        let listener, disposed;
        const view = { type, title, column, options, reveals: [], posted: [],
          webview: { html: '', onDidReceiveMessage: action => { listener = action; return { dispose() { listener = undefined; } }; },
            postMessage: async message => view.posted.push(message) },
          onDidDispose: action => { disposed = action; }, reveal: (...args) => view.reveals.push(args),
          dispose: () => disposed?.(), message: async message => listener?.(message) };
        webviews.push(view); return view;
      },
      createOutputChannel: name => {
        channelContents.set(name, '');
        const append = (value, suffix = '') => { logs.push(value); channelContents.set(name, channelContents.get(name) + value + suffix); };
        return { dispose() {}, show() { channelShows.push(name); }, clear() { channelClears.push(name); channelContents.set(name, ''); }, append: value => append(value), appendLine: value => append(value, '\n') };
      },
      withProgress: (_, action) => action(),
      showInputBox: async options => {
        prompts.push(options);
        const value = inputs.shift();
        if (options.prompt.startsWith('Managed Python runtime')) assert.equal(options.value, 'python312.ol9');
        if (options.prompt === 'Memory in MiB') assert.equal(options.value, '256');
        if (value !== undefined) assert.equal(options.validateInput(value), undefined);
        return value;
      },
      showQuickPick: async (items, options) => {
        pickers.push({ items, options });
        if (pickAnswers[options.title]?.length) {
          const answer = pickAnswers[options.title].shift();
          return typeof answer === 'number' ? items[answer] : answer;
        }
        if (options.title === 'Deploy ZIP to OCI Functions') return mode;
        if (options.title === cancelPicker) return undefined;
        if (options.title === 'Function already exists') {
          const action = functionChoices.shift() || 'reuse';
          return items.find(item => item.action === action);
        }
        if (options.canPickMany) return [items.find(item => item.id) || items[0]];
        return selectedApplicationId && options.title === 'Select OCI Functions application'
          ? items.find(item => item.id === selectedApplicationId) : options.title === 'Select OCI Functions application' ? items.find(item => item.id) || items[0] : items[0];
      },
      showTextDocument: async uri => { opened.push(uri.fsPath); },
      showInformationMessage: async text => { messages.push(text); return informationMessage?.(text); },
      showErrorMessage: text => errors.push(text)
    },
    commands: { executeCommand: async (id, ...args) => handlers.get(id)?.(...args), registerCommand: (id, action) => { handlers.set(id, action); return { dispose() {} }; } }
  };
  const spawn = (executable, args, options) => {
    const isNetwork = args.includes('network');
    const isApplication = args.includes('fn') && args.includes('application') && !args.includes('list');
    const isHelp = args.includes('--help');
    const isProbe = args.includes('-c');
    const isList = args.includes('list');
    const isStorage = args.includes('os');
    const isLookup = args.includes('get') && args.includes('function');
    const isWork = args.includes('work-request') && args.includes('get');
    const isFunctionList = isList && args.includes('function');
    orderedCalls.push({ executable, args, options });
    const isInference = args.some(arg => arg.endsWith('infer-payload.py'));
    if (!isHelp && args.includes('--archive-file')) {
      const archivePath = flag(args, '--archive-file');
      assert.equal(path.isAbsolute(archivePath), true);
      assert.equal(fs.existsSync(archivePath), true, 'CLI must receive an existing filesystem path');
    }
    (isProbe ? probeCalls : isHelp ? helpCalls : isInference ? inferenceCalls : isStorage ? storageCalls : isNetwork ? networkCalls : isApplication ? applicationCalls : isLookup ? lookupCalls : isWork ? workCalls : isFunctionList ? functionListCalls : isList ? listCalls : calls).push({ executable, args, options });
    const child = new EventEmitter();
    child.stdin = { end() {} };
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    const isLifecycle = args.includes('object-lifecycle-policy');
    if (isLifecycle && args.includes('put')) {
      const reference = flag(args, '--items');
      lifecycleWrites.push({ rules: JSON.parse(fs.readFileSync(reference.slice(7), 'utf8')), file: reference.slice(7), args });
    }
    const networkVcn = { id: 'ocid1.vcn.oc1.test.existing', 'compartment-id': compartmentId || 'ocid1.compartment.oc1.test.example', 'display-name': 'Existing VCN', 'lifecycle-state': 'AVAILABLE' };
    const networkSubnet = { id: 'ocid1.subnet.oc1.test.existing', 'vcn-id': networkVcn.id, 'display-name': 'Existing subnet', 'lifecycle-state': 'AVAILABLE', 'prohibit-public-ip-on-vnic': true };
    const response = isNetwork ? (networkReply ? networkReply(args) : { stdout: JSON.stringify({ data: args.includes('list') ? [args.includes('vcn') ? networkVcn : networkSubnet] : args.includes('vcn') ? networkVcn : networkSubnet }) })
      : isApplication ? (applicationReply ? applicationReply(args) : { stdout: JSON.stringify({ data: { id: args.includes('get') ? flag(args, '--application-id') : 'ocid1.fnapp.oc1.test.created', 'display-name': flag(args, '--display-name'), 'lifecycle-state': 'ACTIVE' } }) })
      : isLifecycle ? (args.includes('get')
      ? (lifecycleGetError ? { code: 1, stderr: 'NotAuthorizedOrNotFound' } : { stdout: lifecycleGetResponse ?? JSON.stringify({ data: { items: retentionRules || [] }, etag: policyEtag }) })
      : lifecyclePutError ? { code: 1, stderr: 'ServiceError 412 PreconditionFailed' } : { stdout: '{"data":{}}' })
      : isStorage && args.includes('bucket') && args.includes('get')
        ? (bucketGetError ? { code: 1, stderr: 'NotAuthorizedOrNotFound' } : { stdout: JSON.stringify({ data: bucketLifecycleState ?? { name: 'ocifunctions', 'object-lifecycle-policy-etag': retentionRules === null ? null : policyEtag } }) })
      : isProbe ? { stdout: '3.12\n' } : isStorage ? (args.includes('list') ? { stdout: JSON.stringify({ data: buckets }) }
      : args.includes('get') ? { stdout: '{"data":"testnamespace"}' }
      : args.includes('create') ? (bucketCreateError ? { code: 1 } : { stdout: '{"data":{"name":"ocifunctions","storage-tier":"Standard"}}' })
      : args.includes('head') ? (headError ? { code: 1 } : { stdout: '{"etag":"uploaded"}' })
      : uploadError ? { code: 1 } : { stdout: '{"etag":"uploaded"}' })
      : isWork ? { stdout: JSON.stringify({ data: workStates.shift() || { status: 'SUCCEEDED' } }) }
      : isLookup ? { stdout: JSON.stringify({ data: functionReads.shift() || { 'compartment-id': 'ocid1.compartment.oc1.test.actual', 'application-id': applicationId, 'display-name': 'existing-function', 'lifecycle-state': 'ACTIVE' } }) }
      : isFunctionList ? { stdout: functionListOutput ?? JSON.stringify({ data: functions.filter(item => !args.includes('--display-name') || item['display-name'] === flag(args, '--display-name')) }) }
      : isHelp ? { stdout: help } : isInference ? { stdout: inferred, code: inferenceCode }
      : isList ? (listError ? { code: 1 } : { stdout: JSON.stringify({ data: args.includes('iam') ? compartments : applications }) }) : (responses.shift() || (args.includes('create') && args.includes('fn') ? { stdout: JSON.stringify({ data: { id: functionId } }) } : {}));
    child.kill = signal => { response.onKill?.(signal); return true; };
    process.nextTick(() => {
      if (response.hang) return;
      if (response.error) { child.emit('error', new Error(response.error)); return; }
      if (response.stdout) child.stdout.emit('data', Buffer.from(response.stdout));
      if (response.stderr) child.stderr.emit('data', Buffer.from(response.stderr));
      child.emit('close', response.code ?? 0);
    });
    return child;
  };
  const original = Module._load;
  delete require.cache[require.resolve('../extension')];
  Module._load = function (name, ...args) {
    if (name === 'vscode') return mock;
    if (name === 'node:child_process') return { spawn };
    if (name === './panel') return { createPanel: (...args) => ({ refresh() { commandSnapshots.push([...args[5].values()].map(value => ({ ...value }))); } }) };
    if (name === './health') return { ...require('../health'), createConnectionMonitor: options => require('../health').createConnectionMonitor({ ...options,
      settings: async () => { const value = await options.settings(); return { ...value, connection: { ...value.connection, configPresent: undefined } }; },
      run: async (executable, args) => {
        healthCalls.push({ executable, args });
        if (healthError) throw Object.assign(new Error(healthError.message || 'check failed'), healthError);
        return args.includes('--version') ? '3.96.3' : '"testnamespace"';
      }
    }) };
    if (name === './runtime') return { ...require('../runtime'), ociExecutable: async command => command };
    return original.call(this, name, ...args);
  };
  let extension;
  try { extension = require('../extension'); } finally { Module._load = original; }
  extension.activate({ subscriptions: [], asAbsolutePath: file => path.resolve(__dirname, '..', file),
    workspaceState: { get: (key, fallback) => state.get(key) ?? fallback, update: async (key, value) => { state.set(key, value); } } });
  return { applicationCalls, networkCalls, documents, configUpdates, commandSnapshots, channelShows, channelClears, channelContents, webviews, callWithoutUri: command => handlers.get(`ociFunctions.${command}`)(), call: (command, item = { fsPath: target }) => handlers.get(`ociFunctions.${command}`)(item), calls, healthCalls, opened, clipboard, helpCalls, inferenceCalls, listCalls, storageCalls, lookupCalls, workCalls, functionListCalls, lifecycleWrites, orderedCalls, pickers, prompts, state, errors, messages, logs };
}

async function fixture(action) {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'oci-cloud-mock-'));
  try {
    fs.writeFileSync(path.join(target, 'main.py'), '');
    fs.mkdirSync(path.join(target, 'build'));
    fs.writeFileSync(path.join(target, 'build', `${path.basename(target)}.zip`), 'mock archive');
    await action(target);
  } finally { fs.rmSync(target, { recursive: true, force: true }); }
}


module.exports = { harness, fixture, functionId, applicationId, flag };
