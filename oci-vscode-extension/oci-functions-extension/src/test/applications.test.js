const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createApplication, waitForApplication, applicationArgs } = require('../applications');
const { harness, fixture, flag, functionId } = require('./helpers');
const compartmentId = 'ocid1.compartment.oc1.test.app';
const vcnId = 'ocid1.vcn.oc1.test.existing';
const subnetId = 'ocid1.subnet.oc1.test.existing';
const appId = 'ocid1.fnapp.oc1.test.new';
const vcn = { id: vcnId, 'display-name': 'Existing VCN', 'compartment-id': compartmentId, 'lifecycle-state': 'AVAILABLE' };
const subnet = { id: subnetId, 'vcn-id': vcnId, 'display-name': 'Existing private subnet', 'lifecycle-state': 'AVAILABLE', 'prohibit-public-ip-on-vnic': true };
function wizard(overrides = {}) {
  const calls = [], saved = [], pickers = [], prompts = [], reviews = [], logs = [], external = [];
  const options = {
    target: '/workspace/sample', compartmentId, applications: [], connection: { profile: 'DEV', region: 'us-ashburn-1' },
    config: { get: (_, fallback) => fallback }, output: { appendLine: value => logs.push(value) },
    input: async (prompt, value, validate) => { prompts.push({ prompt, value, validate }); const result = prompt === 'New application name' ? 'new application' : undefined; if (result !== undefined) assert.equal(validate(result), undefined); return result; },
    vscode: { Uri: { parse: value => value }, env: { openExternal: async url => external.push(url) }, window: {
      showQuickPick: async (items, opts) => { pickers.push({ items, opts }); return opts.canPickMany ? [items.find(item => item.id) || items[0]] : items[0]; },
      showInformationMessage: async (...args) => { reviews.push(args); return 'Create Application'; }
    } },
    list: async args => args.includes('vcn') ? [vcn] : [subnet],
    cli: async args => { calls.push(args); return JSON.stringify({ data: args.includes('vcn') ? vcn : args.includes('subnet') ? subnet : { id: appId, 'lifecycle-state': 'ACTIVE', 'display-name': 'new application' } }); },
    onCreated: async app => saved.push(app), ...overrides
  };
  return { calls, saved, pickers, prompts, reviews, logs, external, options,
    run: extra => createApplication({ ...options, ...extra }) };
}

test('application wizard reuses and validates existing networks, reviews values, and creates only an application', async () => {
  const h = wizard();
  const app = await h.run();
  assert.equal(app.applicationId, appId);
  assert.equal(app.pipPlatform, 'manylinux2014_x86_64');
  assert.equal(h.saved.length, 1);
  assert.equal(h.prompts[0].value, 'sample-app');
  assert.ok(h.pickers.find(item => item.opts.title === 'Select existing subnets').items[0].description.includes('Private'));
  assert.ok(h.reviews[0][0].includes(vcnId));
  assert.ok(h.reviews[0][0].includes(subnetId));
  assert.deepEqual(h.reviews[0].slice(1), [{ modal: true }, 'Create Application']);
  assert.deepEqual(h.calls.filter(args => args.includes('create')), [applicationArgs({ compartmentId, name: 'new application', subnetIds: [subnetId], shape: 'GENERIC_X86' })]);
  assert.ok(h.calls.filter(args => args.includes('network')).every(args => args.includes('get')));
});

test('wizard cancellation before confirmation never creates resources', async () => {
  for (const title of ['VCN compartment', 'Select existing VCN', 'Subnet compartment', 'Select existing subnets', 'Application architecture']) {
    const h = wizard();
    const pick = h.options.vscode.window.showQuickPick;
    h.options.vscode.window.showQuickPick = (items, options) => options.title === title ? undefined : pick(items, options);
    assert.equal(await h.run(), undefined);
    assert.equal(h.saved.length, 0);
    assert.ok(!h.calls.some(args => args.includes('create')));
  }
  const h = wizard();
  h.options.vscode.window.showInformationMessage = async () => undefined;
  assert.equal(await h.run(), undefined);
  assert.equal(h.saved.length, 0);
  assert.ok(!h.calls.some(args => args.includes('create')));
});

test('subnets from another VCN, unavailable resources, and more than three subnets are rejected before creation', async () => {
  for (const invalid of [{ ...subnet, 'vcn-id': 'ocid1.vcn.oc1.other' }, { ...subnet, 'lifecycle-state': 'TERMINATED' }]) {
    const h = wizard();
    const cli = h.options.cli;
    await assert.rejects(h.run({ cli: args => args.includes('subnet') ? JSON.stringify({ data: invalid }) : cli(args) }), /Each subnet/);
    assert.ok(!h.calls.some(args => args.includes('create')));
  }
  const h = wizard();
  const pick = h.options.vscode.window.showQuickPick;
  h.options.vscode.window.showQuickPick = (items, options) => options.canPickMany
    ? Array.from({ length: 4 }, (_, index) => ({ id: `${subnetId}${index}` })) : pick(items, options);
  await assert.rejects(h.run(), /between 1 and 3/);
  assert.ok(!h.calls.some(args => args.includes('create')));
});

test('manual network IDs work when listing is restricted and keep the supplied VCN relationship', async () => {
  const h = wizard();
  const input = h.options.input;
  const app = await h.run({ list: async () => { throw new Error('Forbidden'); },
    input: (prompt, value, validate) => prompt === 'Existing VCN OCID' ? vcnId
      : prompt.startsWith('Existing subnet OCIDs') ? subnetId : input(prompt, value, validate) });
  assert.equal(app.applicationId, appId);
  assert.ok(h.logs.some(line => line.includes('Could not list VCNs')));
  assert.ok(h.calls.some(args => args.includes('--vcn-id') && args.includes('get')));
});

test('cross-compartment networks and Arm architecture do not modify existing networking or global settings', async () => {
  const h = wizard();
  const other = 'ocid1.compartment.oc1.test.network';
  const pick = h.options.vscode.window.showQuickPick;
  const input = h.options.input;
  h.options.vscode.window.showQuickPick = (items, opts) => opts.title === 'VCN compartment' ? items.find(item => item.change)
    : opts.title.includes('choose compartment') ? items.find(item => item.manual)
      : opts.title === 'Application architecture' ? items.find(item => item.shape === 'GENERIC_ARM') : pick(items, opts);
  const lists = [];
  const app = await h.run({ input: (prompt, value, validate) => prompt === 'Existing network compartment OCID' ? other : input(prompt, value, validate),
    list: async args => { lists.push(args); return args.includes('iam') ? [] : args.includes('vcn') ? [vcn] : [subnet]; } });
  assert.equal(app.pipPlatform, 'manylinux2014_aarch64');
  assert.ok(lists.some(args => args.includes('--compartment-id') && args.includes(other)));
  assert.ok(h.calls.every(args => !args.includes('delete') && !(args.includes('network') && args.includes('create'))));
});

test('names with spaces and shell punctuation remain one native CLI argument and duplicates are rejected', async () => {
  const h = wizard();
  const name = 'my app $(echo example)';
  const app = await h.run({ input: async (_, __, validate) => { assert.equal(validate(name), undefined); return name; } });
  assert.equal(app.applicationId, appId);
  assert.equal(flag(h.calls.find(args => args.includes('create')), '--display-name'), name);
  const duplicate = wizard({ applications: [{ 'display-name': 'new application', 'lifecycle-state': 'CREATING' }] });
  await assert.rejects(duplicate.run(), /already exists/);
});

test('application readiness preserves the created selection on failures and validates lifecycle responses', async () => {
  let tick = 0, reads = 0;
  const ready = await waitForApplication(appId, { initial: { id: appId, 'lifecycle-state': 'CREATING' }, timeoutMs: 100,
    sleep: async () => { tick++; }, now: () => tick,
    read: async () => { reads++; return { id: appId, 'lifecycle-state': 'ACTIVE' }; } });
  assert.equal(ready.id, appId); assert.equal(reads, 1);
  tick = 0;
  await assert.rejects(waitForApplication(appId, { timeoutMs: 2, sleep: async () => { tick++; }, now: () => tick,
    read: async () => ({ id: appId, 'lifecycle-state': 'CREATING' }) }), /retained/);
  for (const state of ['FAILED', 'DELETED', undefined]) {
    await assert.rejects(waitForApplication(appId, { read: async () => ({ id: appId, 'lifecycle-state': state }) }), /Application|lifecycle/);
  }
  const h = wizard();
  const cli = h.options.cli;
  await assert.rejects(h.run({ cli: args => args.includes('create') ? JSON.stringify({ data: { id: appId, 'lifecycle-state': 'FAILED' } }) : cli(args) }), /FAILED/);
  assert.equal(h.saved[0].applicationId, appId);
});

test('missing networks can open OCI Console and never create a VCN or subnet', async () => {
  const h = wizard();
  const pick = h.options.vscode.window.showQuickPick;
  h.options.vscode.window.showQuickPick = (items, opts) => opts.title === 'Select existing VCN' ? items.find(item => item.console) : pick(items, opts);
  assert.equal(await h.run({ list: async () => [] }), undefined);
  assert.deepEqual(h.external, ['https://cloud.oracle.com/']);
  assert.deepEqual(h.calls, []);
});

test('Deploy creates an application, binds it to the function, and packages for its architecture', () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', applications: [], inputs: ['new application', 'sample'],
    pickAnswers: { 'Application architecture': [1] },
    informationMessage: text => text.startsWith('Create OCI Functions application') ? 'Create Application' : undefined });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.equal(h.applicationCalls.filter(call => call.args.includes('create')).length, 1);
  assert.equal(flag(h.applicationCalls[0].args, '--shape'), 'GENERIC_ARM');
  const state = h.state.get(`ociFunctions.deployment:${target}`);
  assert.equal(state.applicationId, 'ocid1.fnapp.oc1.test.created');
  assert.equal(state.functionId, functionId);
  assert.equal(state.pendingApplication, undefined);
  assert.equal(state.pipPlatform, 'manylinux2014_aarch64');
  assert.equal(h.calls[0].options.env.PIP_PLATFORM, 'manylinux2014_aarch64');
  assert.deepEqual(h.configUpdates, []);
  assert.ok(h.networkCalls.every(call => call.args.includes('list') || call.args.includes('get')));
}));

test('Deploy retains a created application after packaging failure and reuses it on retry', () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', applications: [], inputs: ['new application', 'sample', 'sample'],
    pickAnswers: { 'Application architecture': [1] }, responses: [{ code: 1, stderr: 'Packaging failed' }],
    informationMessage: text => text.startsWith('Create OCI Functions application') ? 'Create Application' : undefined });
  await h.call('deploy');
  assert.equal(h.errors.length, 1);
  const key = `ociFunctions.deployment:${target}`;
  assert.equal(h.state.get(key).pendingApplication.applicationId, 'ocid1.fnapp.oc1.test.created');
  assert.equal(h.state.get(key).functionId, undefined);
  await h.call('deploy');
  assert.equal(h.errors.length, 1);
  assert.equal(h.applicationCalls.filter(call => call.args.includes('create')).length, 1);
  assert.equal(h.applicationCalls.filter(call => call.args.includes('get')).length, 1);
  assert.equal(h.state.get(key).functionId, functionId);
  assert.equal(h.state.get(key).pendingApplication, undefined);
  assert.equal(h.state.get(key).pipPlatform, 'manylinux2014_aarch64');
  assert.deepEqual(h.configUpdates, []);
}));

test('application creation errors and missing IDs do not persist a fabricated application', async () => {
  for (const reply of [async () => { throw new Error('NotAuthorized'); }, async () => '{"data":{}}']) {
    const h = wizard();
    const cli = h.options.cli;
    await assert.rejects(h.run({ cli: args => args.includes('create') ? reply() : cli(args) }), /confirmed|OCID/);
    assert.deepEqual(h.saved, []);
    assert.ok(!h.calls.some(args => args.includes('delete')));
  }
});

test('failure to save a created application identifies it and never deletes it', async () => {
  const h = wizard();
  await assert.rejects(h.run({ onCreated: async () => { throw new Error('workspace storage failed'); } }), new RegExp(appId));
  assert.ok(h.logs.some(line => line.includes(appId)));
  assert.ok(!h.calls.some(args => args.includes('delete')));
});

test('a compatible custom dependency platform is preserved', async () => {
  const h = wizard({ config: { get: () => 'manylinux_2_28_x86_64' } });
  const app = await h.run();
  assert.equal(app.pipPlatform, 'manylinux_2_28_x86_64');
});

test('canceling application review during Deploy makes no application or function write', () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', applications: [], inputs: ['new application'] });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.deepEqual(h.applicationCalls, []);
  assert.deepEqual(h.calls, []);
  assert.equal(h.state.get(`ociFunctions.deployment:${target}`), undefined);
}));

test('a failed application remains reusable and no function packaging starts until it becomes ACTIVE', () => fixture(async target => {
  let fail = true;
  const h = harness(target, { mode: 'Create new function', applications: [], inputs: ['new application', 'sample'],
    applicationReply: args => ({ stdout: JSON.stringify({ data: { id: appId,
      'lifecycle-state': args.includes('create') && fail ? 'FAILED' : 'ACTIVE' } }) }),
    informationMessage: text => text.startsWith('Create OCI Functions application') ? 'Create Application' : undefined });
  await h.call('deploy');
  assert.match(h.errors[0], /FAILED/);
  assert.deepEqual(h.calls, []);
  assert.equal(h.state.get(`ociFunctions.deployment:${target}`).pendingApplication.applicationId, appId);
  fail = false;
  await h.call('deploy');
  assert.equal(h.errors.length, 1);
  assert.equal(h.applicationCalls.filter(call => call.args.includes('create')).length, 1);
  assert.equal(h.state.get(`ociFunctions.deployment:${target}`).applicationId, appId);
}));

test('an invalid function folder cannot create an application', () => fixture(async target => {
  const fs = require('node:fs');
  const path = require('node:path');
  fs.unlinkSync(path.join(target, 'main.py'));
  const h = harness(target, { mode: 'Create new function', applications: [] });
  await h.call('deploy');
  assert.match(h.errors[0], /containing main.py/);
  assert.deepEqual(h.applicationCalls, []);
  assert.deepEqual(h.networkCalls, []);
}));

test('retained applications from another profile are not offered for this connection', () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', applications: [], initialState: [[`ociFunctions.deployment:${target}`,
    { pendingApplication: { applicationId: appId, compartmentId: 'ocid1.compartment.oc1.test.example', applicationName: 'other profile app', connection: { profile: 'OTHER', region: 'us-ashburn-1' } } }]] });
  await h.call('deploy');
  const picker = h.pickers.find(item => item.options.title === 'Select OCI Functions application');
  assert.ok(!picker.items.some(item => item.id === appId));
  assert.deepEqual(h.applicationCalls, []);
}));

test('Build ZIP respects a compatible custom platform for an application with a saved architecture', () => fixture(async target => {
  const h = harness(target, { initialState: [[`ociFunctions.deployment:${target}`, { functionId, pipPlatform: 'manylinux2014_aarch64' }]],
    configOverrides: { pipPlatform: 'manylinux_2_28_aarch64' } });
  await h.call('generateZip');
  assert.deepEqual(h.errors, []);
  assert.equal(h.calls[0].options.env.PIP_PLATFORM, 'manylinux_2_28_aarch64');
}));

test('selecting a different existing application does not inherit an abandoned Arm creation platform', () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', inputs: ['new application', 'sample', 'sample'],
    pickAnswers: { 'Select OCI Functions application': [0, 2], 'Application architecture': [1] },
    responses: [{ code: 1, stderr: 'Packaging failed' }],
    informationMessage: text => text.startsWith('Create OCI Functions application') ? 'Create Application' : undefined });
  await h.call('deploy');
  assert.equal(h.calls[0].options.env.PIP_PLATFORM, 'manylinux2014_aarch64');
  await h.call('deploy');
  assert.equal(h.errors.length, 1);
  assert.equal(h.calls[1].options.env.PIP_PLATFORM, 'manylinux2014_x86_64');
  assert.equal(h.applicationCalls.filter(call => call.args.includes('create')).length, 1);
}));
