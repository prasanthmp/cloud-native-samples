const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const { deployArgs, uploadArgs, invokeArgs, supportsArchive, parseListOutput } = require('../oci');

const functionId = 'ocid1.fnfunc.oc1.test.function';
const applicationId = 'ocid1.fnapp.oc1.test.application';
const flag = (args, name) => args[args.indexOf(name) + 1];

test('CLI builders preserve paths and JSON as individual arguments', () => {
  const archive = '/tmp/function with spaces/build/example.zip';
  const source = { namespace: 'namespace', bucketName: 'function-zips', objectName: 'oci-functions/example/unique.zip' };
  const create = deployArgs({ applicationId, name: 'hello', runtime: 'runtime-from-console', memory: 256 }, source);
  assert.deepEqual(create.slice(0, 6), ['fn', 'function', 'create', 'archive-function', 'object-storage', 'fn-update-runtime-config']);
  assert.equal(flag(create, '--namespace'), source.namespace);
  assert.equal(flag(create, '--bucket-name'), source.bucketName);
  assert.equal(flag(create, '--object-name'), source.objectName);
  assert.ok(!create.includes('--archive-file'));
  assert.equal(flag(uploadArgs(source, archive), '--file'), archive);
  assert.equal(flag(create, '--handler'), 'main.handler');
  assert.equal(flag(create, '--application-id'), applicationId);
  const update = deployArgs({ functionId }, source);
  assert.deepEqual(update.slice(0, 4), ['fn', 'function', 'update', 'archive-function']);
  assert.equal(flag(update, '--function-id'), functionId);
  assert.equal(flag(update, '--object-name'), source.objectName);
  assert.ok(!update.includes('--archive-file'));
  assert.ok(update.includes('--force'));
  assert.ok(!update.includes('--memory-in-mbs'));
  const payload = '{"text":"$(touch /tmp/should-never-run); `echo unsafe`"}';
  const invoke = invokeArgs(functionId, payload);
  assert.equal(flag(invoke, '--body'), payload);
  assert.equal(flag(invoke, '--file'), '-');
  assert.equal(flag(invoke, '--fn-invoke-type'), 'sync');
});

const { harness, fixture } = require('./helpers');

test('deploy rebuilds, creates a function, and remembers the returned OCID', async () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', inputs: ['sample', 'runtime-from-console', '256'],
    responses: [{}, { stdout: JSON.stringify({ data: { id: functionId } }) }] });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[0].executable, process.platform === 'win32' ? 'py' : 'python3');
  assert.equal(h.calls[1].executable, '/usr/local/bin/oci');
  assert.equal(flag(h.calls[1].args, '--profile'), 'DEV');
  assert.equal(flag(h.calls[1].args, '--region'), 'us-ashburn-1');
  assert.equal(h.calls[1].options.shell, false);
  assert.equal([...h.state.values()][0].functionId, functionId);
  assert.ok(h.messages[0].includes('Deployment submitted'));
}));

test('deploy updates the specified OCID without creating another function', async () => fixture(async target => {
  const h = harness(target, { mode: 'Update existing function', inputs: [functionId], responses: [{}, { stdout: '{}' }] });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.ok(h.calls[1].args.includes('update'));
  assert.equal(flag(h.calls[1].args, '--function-id'), functionId);
}));

test('failed packaging never calls OCI and never remembers a deployment', async () => fixture(async target => {
  const h = harness(target, { mode: 'Update existing function', inputs: [functionId], responses: [{ code: 1 }] });
  await h.call('deploy');
  assert.equal(h.calls.length, 1);
  assert.equal(h.state.size, 0);
  assert.equal(h.errors.length, 1);
}));

test('canceling deployment makes no subprocess calls', async () => fixture(async target => {
  const h = harness(target);
  await h.call('deploy');
  assert.equal(h.calls.length, 0);
  assert.equal(h.state.size, 0);
}));

test('test invokes deployed function and shows response without logging request body', async () => fixture(async target => {
  const payload = '{"secret":"private-value"}';
  const h = harness(target, { inputs: [functionId, payload], responses: [{ stdout: '{"result":"ok"}' }] });
  await h.call('test');
  assert.deepEqual(h.errors, []);
  assert.equal(h.calls.length, 1);
  assert.equal(flag(h.calls[0].args, '--body'), payload);
  assert.match(h.webviews[0].webview.html, /&quot;result&quot;: &quot;ok&quot;/);
  assert.ok(!h.logs.join('').includes('private-value'));
}));

test('missing OCI CLI reports failure without saving a target', async () => fixture(async target => {
  const h = harness(target, { inputs: [functionId, '{}'], responses: [{ error: 'spawn ENOENT' }] });
  await h.call('test');
  assert.equal(h.errors.length, 1);
  assert.match(h.errors[0], /Unable to run/);
  assert.equal(h.state.size, 0);
}));

test('auto-prompt is removed from deployment and invocation environments, including False', async () => {
  const original = process.env.OCI_CLI_AUTO_PROMPT;
  try {
    for (const value of ['True', 'False']) {
      process.env.OCI_CLI_AUTO_PROMPT = value;
      await fixture(async target => {
        const h = harness(target, { mode: 'Update existing function', inputs: [functionId, '{}'] });
        await h.call('deploy');
        await h.call('test');
        assert.deepEqual(h.errors, []);
        assert.equal(h.calls.length, 3); // build, deploy, invoke
        for (const call of h.calls) {
          assert.equal(Object.hasOwn(call.options.env, 'OCI_CLI_AUTO_PROMPT'), false);
          assert.equal(call.options.env.PYTHON_VERSION, '3.12');
        }
        assert.equal(process.env.OCI_CLI_AUTO_PROMPT, value);
      });
    }
  } finally {
    if (original === undefined) delete process.env.OCI_CLI_AUTO_PROMPT;
    else process.env.OCI_CLI_AUTO_PROMPT = original;
  }
});

test('legacy OCI CLI is rejected before building or attempting cloud deployment', async () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', help: 'oci fn function create [OPTIONS]\n--image --memory-in-mbs' });
  await h.call('deploy');
  assert.equal(h.helpCalls.length, 1);
  assert.equal(h.calls.length, 0);
  assert.equal(h.state.size, 0);
  assert.equal(h.errors.length, 1);
  assert.match(h.errors[0], /Upgrade this OCI CLI installation/);
  assert.match(h.errors[0], /ociFunctions.cliPath/);
}));

test('capability check supports rendered help and detects missing create options', () => {
  const bold = text => [...text].map(char => `${char}\b${char}`).join('');
  assert.equal(supportsArchive(bold('--namespace --bucket-name --object-name --functions-runtime-name --handler'), false), true);
  assert.equal(supportsArchive('--namespace --bucket-name --object-name --function-id', true), true);
  assert.equal(supportsArchive('--image --application-id --memory-in-mbs', false), false);
  assert.equal(supportsArchive('--function-id', true), false);
});

test('test prefills inferred JSON and invokes with the edited body', async () => fixture(async target => {
  const h = harness(target, { inputs: [functionId, '{"name":"Edited"}'], inferred: '{"name":"World"}' });
  await h.call('test');
  assert.deepEqual(h.errors, []);
  assert.equal(h.inferenceCalls.length, 1);
  assert.ok(h.inferenceCalls[0].args.includes('-I'));
  assert.equal(h.prompts[1].value, '{"name":"World"}');
  assert.equal(flag(h.calls[0].args, '--body'), '{"name":"Edited"}');
}));

test('failed inference falls back to editable empty JSON', async () => fixture(async target => {
  const h = harness(target, { inputs: [functionId, '{}'], inferenceCode: 1 });
  await h.call('test');
  assert.deepEqual(h.errors, []);
  assert.equal(h.prompts[1].value, '{}');
  assert.ok(h.logs.join('').includes('Enter JSON manually'));
}));

test('canceling the generated JSON prompt never invokes OCI', async () => fixture(async target => {
  const h = harness(target, { inputs: [functionId], inferred: '{"name":"World"}' });
  await h.call('test');
  assert.equal(h.calls.length, 0);
  assert.equal(h.state.size, 0);
}));

test('deploy lists compartments and applications and uses the chosen application OCID', async () => fixture(async target => {
  const secondId = 'ocid1.fnapp.oc1.test.second';
  const h = harness(target, { mode: 'Create new function', inputs: ['sample', 'python312.ol9', '256'],
    applications: [
      { id: applicationId, 'display-name': 'Shared name', 'lifecycle-state': 'ACTIVE' },
      { id: secondId, 'display-name': 'Shared name', 'lifecycle-state': 'ACTIVE' },
      { id: 'deleted', 'display-name': 'Deleted app', 'lifecycle-state': 'DELETED' }
    ], selectedApplicationId: secondId });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.equal(h.listCalls.length, 2);
  assert.ok(h.listCalls.every(call => call.args.includes('--all')));
  assert.ok(h.listCalls.every(call => flag(call.args, '--profile') === 'DEV'));
  assert.equal(flag(h.listCalls[1].args, '--compartment-id'), 'ocid1.compartment.oc1.test.example');
  const appPicker = h.pickers.find(p => p.options.title === 'Select OCI Functions application');
  assert.equal(appPicker.items.length, 3);
  assert.equal(appPicker.items[1].label, 'Shared name');
  assert.notEqual(appPicker.items[1].description, appPicker.items[2].description);
  assert.equal(flag(h.calls[1].args, '--application-id'), secondId);
  assert.equal([...h.state.values()][0].applicationName, 'Shared name');
  assert.ok(!h.prompts.some(p => p.prompt.includes('application OCID')));
}));

test('configured compartment skips compartment discovery', async () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', inputs: ['sample', 'python312.ol9', '256'], compartmentId: 'ocid1.compartment.oc1.test.configured' });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.equal(h.listCalls.length, 1);
  assert.equal(flag(h.listCalls[0].args, '--compartment-id'), 'ocid1.compartment.oc1.test.configured');
}));

test('no active applications offers creation and canceling its name stops before packaging', async () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', applications: [] });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.equal(h.calls.length, 0);
  assert.equal(h.state.size, 0);
  const picker = h.pickers.find(item => item.options.title === 'Select OCI Functions application');
  assert.ok(picker.items.some(item => item.create));
  assert.match(picker.options.placeHolder, /No active applications/);
}));

test('canceling application selection never builds or deploys', async () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', cancelPicker: 'Select OCI Functions application' });
  await h.call('deploy');
  assert.equal(h.calls.length, 0);
  assert.equal(h.state.size, 0);
}));

test('application list errors stop deployment without choosing a target', async () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', compartmentId: 'ocid1.compartment.oc1.test.configured', listError: true });
  await h.call('deploy');
  assert.equal(h.errors.length, 1);
  assert.equal(h.calls.length, 0);
  assert.equal(h.state.size, 0);
}));

test('manual compartment entry supports the root tenancy', async () => fixture(async target => {
  const tenancy = 'ocid1.tenancy.oc1.test.root';
  const h = harness(target, { mode: 'Create new function', compartments: [], inputs: [tenancy, 'sample', 'python312.ol9', '256'] });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.equal(flag(h.listCalls[1].args, '--compartment-id'), tenancy);
  assert.equal(h.calls.length, 2);
}));

test('canceling compartment selection makes no application or deployment calls', async () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', cancelPicker: 'Select compartment for OCI Functions' });
  await h.call('deploy');
  assert.equal(h.listCalls.length, 1);
  assert.equal(h.calls.length, 0);
}));

test('uploads before deployment and passes the same object reference without an archive path', async () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', inputs: ['sample', 'python312.ol9', '256'] });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  const upload = h.storageCalls.find(c => c.args.includes('put'));
  const deployment = h.calls[1];
  assert.ok(h.orderedCalls.findIndex(c => c.args === upload.args) < h.orderedCalls.findIndex(c => c.args === deployment.args));
  assert.equal(flag(upload.args, '--namespace-name'), 'testnamespace');
  assert.equal(flag(deployment.args, '--namespace'), 'testnamespace');
  assert.equal(flag(upload.args, '--bucket-name'), flag(deployment.args, '--bucket-name'));
  assert.equal(flag(upload.args, '--name'), flag(deployment.args, '--object-name'));
  assert.ok(fs.existsSync(flag(upload.args, '--file')));
  assert.ok(upload.args.includes('--no-overwrite'));
  assert.ok(!deployment.args.includes('--archive-file'));
  assert.ok(!h.pickers.some(p => p.options.title === 'Select Object Storage bucket'));
  assert.equal(flag(upload.args, '--bucket-name'), 'ocifunctions');
  assert.ok(!h.prompts.some(p => /namespace|object name|bucket/i.test(p.prompt)));
  assert.match([...h.state.values()][0].storage.objectName, /^oci-functions\/sample\/.+\.zip$/);
}));

test('failed upload prevents deployment and leaves deployment state unchanged', async () => fixture(async target => {
  const h = harness(target, { mode: 'Update existing function', inputs: [functionId], uploadError: true });
  await h.call('deploy');
  assert.equal(h.errors.length, 1);
  assert.equal(h.calls.length, 1); // build only
  assert.equal(h.state.size, 0);
}));

test('missing bucket is created privately before upload', async () => fixture(async target => {
  const h = harness(target, { mode: 'Update existing function', inputs: [functionId], buckets: [] });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  const created = h.storageCalls.find(c => c.args.includes('create'));
  assert.ok(created);
  assert.equal(flag(created.args, '--name'), 'ocifunctions');
  assert.equal(flag(created.args, '--public-access-type'), 'NoPublicAccess');
  assert.equal(flag(created.args, '--storage-tier'), 'Standard');
  const upload = h.storageCalls.find(c => c.args.includes('put'));
  assert.ok(h.orderedCalls.findIndex(c => c.args === created.args) < h.orderedCalls.findIndex(c => c.args === upload.args));
}));

test('existing bucket is reused without creating another bucket', async () => fixture(async target => {
  const h = harness(target, { mode: 'Update existing function', inputs: [functionId] });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.equal(h.storageCalls.some(c => c.args.includes('create')), false);
}));

test('failed bucket creation prevents upload and deployment', async () => fixture(async target => {
  const h = harness(target, { mode: 'Update existing function', inputs: [functionId], buckets: [], bucketCreateError: true });
  await h.call('deploy');
  assert.equal(h.errors.length, 1);
  assert.equal(h.storageCalls.some(c => c.args.includes('put')), false);
  assert.equal(h.calls.length, 1);
  assert.match(h.errors[0], /Could not create or reuse bucket/);
}));

test('update resolves the actual function compartment and uses new object names on every deploy', async () => fixture(async target => {
  const h = harness(target, { mode: 'Update existing function', inputs: [functionId, functionId] });
  await h.call('deploy');
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.equal(h.lookupCalls.length, 2);
  const bucketLists = h.storageCalls.filter(c => c.args.includes('list'));
  assert.ok(bucketLists.every(c => flag(c.args, '--compartment-id') === 'ocid1.compartment.oc1.test.actual'));
  const uploads = h.storageCalls.filter(c => c.args.includes('put'));
  assert.equal(uploads.length, 2);
  assert.notEqual(flag(uploads[0].args, '--name'), flag(uploads[1].args, '--name'));
}));

test('bucket compartment setting overrides function compartment without additional prompts', async () => fixture(async target => {
  const h = harness(target, { mode: 'Update existing function', inputs: [functionId], bucketCompartmentId: 'ocid1.compartment.oc1.test.storage' });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.equal(h.lookupCalls.length, 1);
  const list = h.storageCalls.find(c => c.args.includes('list'));
  assert.equal(flag(list.args, '--compartment-id'), 'ocid1.compartment.oc1.test.storage');
}));

test('deployment failure reports retained object and does not mark deployment successful', async () => fixture(async target => {
  const h = harness(target, { mode: 'Update existing function', inputs: [functionId], responses: [{}, { code: 1 }] });
  await h.call('deploy');
  assert.equal(h.errors.length, 1);
  assert.match(h.errors[0], /uploaded archive is retained/);
  assert.match(h.errors[0], /resource principal/);
  assert.equal(h.state.size, 0);
}));

test('matching function name is displayed and reused as an update', async () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', inputs: ['same-name'],
    functions: [{ id: functionId, 'display-name': 'same-name', 'lifecycle-state': 'ACTIVE' }] });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  const picker = h.pickers.find(p => p.options.title === 'Function already exists');
  assert.ok(picker.items[0].label.includes('same-name'));
  assert.equal(picker.items[0].description, functionId);
  assert.ok(h.calls[1].args.includes('update'));
  assert.equal(flag(h.calls[1].args, '--function-id'), functionId);
  assert.equal(flag(h.functionListCalls[0].args, '--application-id'), applicationId);
  assert.ok(!h.prompts.some(p => p.prompt === 'Memory in MiB'));
}));

test('changing an existing name deploys a new function under the chosen name', async () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function',
    inputs: ['same-name', 'new-name', 'python312.ol9', '256'], functionChoices: ['change'],
    functions: [{ id: functionId, 'display-name': 'same-name', 'lifecycle-state': 'ACTIVE' }] });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.equal(h.functionListCalls.length, 2);
  assert.ok(h.calls[1].args.includes('create'));
  assert.equal(flag(h.calls[1].args, '--display-name'), 'new-name');
}));

test('explicit updates display the deployed name and allow another name', async () => fixture(async target => {
  const h = harness(target, { mode: 'Update existing function',
    inputs: [functionId, 'new-name', 'python312.ol9', '256'], functionChoices: ['change'] });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  const picker = h.pickers.find(p => p.options.title === 'Function already exists');
  assert.ok(picker.items[0].label.includes('existing-function'));
  assert.equal(flag(h.calls[1].args, '--display-name'), 'new-name');
  assert.ok(!h.calls[1].args.includes('--function-id'));
}));

test('canceling function reuse and inactive matches stop before packaging or bucket operations', async () => fixture(async target => {
  for (const options of [{ cancelPicker: 'Function already exists', lifecycle: 'ACTIVE' }, { lifecycle: 'UPDATING' }]) {
    const h = harness(target, { mode: 'Create new function', inputs: ['same-name'],
      ...options, functions: [{ id: functionId, 'display-name': 'same-name', 'lifecycle-state': options.lifecycle }] });
    await h.call('deploy');
    assert.equal(h.calls.length, 0);
    assert.equal(h.storageCalls.length, 0);
    assert.equal(h.state.size, 0);
  }
}));

test('empty list responses and response metadata are valid empty results', () => {
  for (const text of ['', ' \n\t', '{}', '{"data":null}', '{"data":[]}', '{"opc-total-items":"0"}']) {
    assert.deepEqual(parseListOutput(text), []);
  }
  assert.deepEqual(parseListOutput('\uFEFF\u001b[32m{"data":[{"id":"example"}]}\u001b[0m'), [{ id: 'example' }]);
  assert.deepEqual(parseListOutput('Warning: update available\n{"data":[{"id":"brace } inside string"}]}\nNotice: done'), [{ id: 'brace } inside string' }]);
  for (const text of ['not json', '{"message":"Access denied"}', '{"data":"wrong shape"}', 'Warning: {}']) {
    assert.throws(() => parseListOutput(text));
  }
});

test('function lookup with empty stdout proceeds to create rather than failing JSON parsing', async () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', inputs: ['new-function', 'python312.ol9', '256'], functionListOutput: '' });
  await h.call('deploy');
  assert.deepEqual(h.errors, []);
  assert.equal(flag(h.functionListCalls[0].args, '--query'), '@');
  assert.equal(flag(h.calls[1].args, '--display-name'), 'new-function');
}));

test('malformed name lookup output is logged and never interpreted as an absent function', async () => fixture(async target => {
  const h = harness(target, { mode: 'Create new function', inputs: ['new-function'], functionListOutput: 'unexpected CLI response' });
  await h.call('deploy');
  assert.equal(h.errors.length, 1);
  assert.ok(h.logs.join('').includes('unexpected CLI response'));
  assert.equal(h.calls.length, 0);
  assert.equal(h.storageCalls.length, 0);
}));


test('hung invocation is killed and command progress clears so it can run again', async () => fixture(async target => {
  let signal;
  const h = harness(target, { inputs: [functionId, '{}', functionId, '{}'],
    configOverrides: { apiTimeoutSeconds: 1 },
    responses: [{ hang: true, onKill: value => { signal = value; } }, { stdout: '{"ok":true}' }] });
  await h.call('test');
  assert.equal(signal, 'SIGKILL');
  assert.equal(h.errors.length, 1);
  assert.match(h.errors[0], /timed out after 1 seconds/);
  await h.call('checkConnection');
  await h.call('test');
  assert.equal(h.errors.length, 1);
  assert.equal(h.calls.length, 2);
  assert.equal(h.webviews.length, 1);
}));
