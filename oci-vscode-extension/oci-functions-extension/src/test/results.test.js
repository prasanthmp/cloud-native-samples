const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { harness, fixture, functionId, flag } = require('./helpers');
const { formatResponse, resultHtml } = require('../results');
const { logsArgs, formatLogs } = require('../logs');
const connection = { profile: 'SAVED', region: 'us-ashburn-1', configFile: '/example/config', auth: 'api_key' };
const key = target => `ociFunctions.deployment:${target}`;
const saved = { functionId, name: 'sample', connection };

function prepared(target, options = {}) {
  fs.writeFileSync(path.join(target, 'test-request.json'), '{}');
  return harness(target, { initialState: [[key(target), saved]], ...options });
}

test('result rendering escapes untrusted content, uses CSP, and handles JSON, text, and empty bodies', () => {
  const html = resultHtml({ success: false, name: '<img src=x onerror=alert(1)>', response: '</pre><script>alert(1)</script>', durationMs: 5 }, 'nonce123');
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;/pre&gt;&lt;script&gt;'));
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(html.includes("script-src 'nonce-nonce123'"));
  assert.ok(html.includes('Invocation failed'));
  assert.equal(formatResponse('{"value":1}'), '{\n  "value": 1\n}');
  assert.equal(formatResponse('plain text'), 'plain text');
  assert.match(formatResponse('{"id":9007199254740993}'), /9007199254740993/);
  const nested = '{"empty":{},"array":[[],{"text":"comma, colon: quote \\" newline\\n"}]}';
  assert.deepEqual(JSON.parse(formatResponse(nested)), JSON.parse(nested));
  assert.equal(formatResponse(''), '(Empty response)');
});

test('successful tests open one reusable results tab, copy raw response, and do not persist responses', async () => fixture(async target => {
  const h = prepared(target, { responses: [{ stdout: '{"result":"first-private-response"}' }, { stdout: 'second-response' }] });
  await h.call('test');
  assert.deepEqual(h.errors, []);
  assert.equal(h.webviews.length, 1);
  const view = h.webviews[0];
  assert.equal(view.options.enableScripts, true);
  assert.deepEqual(view.options.localResourceRoots, []);
  assert.match(view.webview.html, /first-private-response/);
  assert.match(view.webview.html, /SAVED/);
  assert.match(view.webview.html, /Duration/);
  await view.message({ action: 'copy' });
  assert.deepEqual(h.clipboard, ['{"result":"first-private-response"}']);
  assert.deepEqual(view.posted, [{ type: 'copied' }]);
  await h.call('test');
  assert.equal(h.webviews.length, 1);
  await view.message({ action: 'copy' });
  assert.equal(h.clipboard[1], 'second-response');
  assert.ok(!view.webview.html.includes('first-private-response'));
  assert.ok(!JSON.stringify([...h.state]).includes('private-response'));
  const count = h.calls.length;
  await view.message({ action: 'unexpected', command: 'malicious' });
  assert.equal(h.calls.length, count);
  view.dispose();
  await h.call('test');
  assert.equal(h.webviews.length, 2);
}));

test('failed invocation opens error result with recovery actions and preserves failure reporting', async () => fixture(async target => {
  const h = prepared(target, { responses: [{ code: 1, stderr: 'FunctionInvokeExecutionFailed' }] });
  await h.call('test');
  assert.equal(h.errors.length, 1);
  assert.equal(h.webviews.length, 1);
  assert.match(h.webviews[0].webview.html, /Invocation failed/);
  assert.match(h.webviews[0].webview.html, /FunctionInvokeExecutionFailed/);
  assert.match(h.webviews[0].webview.html, /View Function Logs/);
}));

test('Invoke Again invokes the original result target with the latest payload', async () => fixture(async target => {
  const h = prepared(target);
  await h.call('test');
  h.state.set(key(target), { ...saved, testTarget: { functionId: 'ocid1.fnfunc.oc1.test.other', connection } });
  fs.writeFileSync(path.join(target, 'test-request.json'), '{"updated":true}');
  await h.webviews[0].message({ action: 'rerun' });
  assert.deepEqual(h.errors, []);
  assert.equal(flag(h.calls[1].args, '--function-id'), functionId);
  assert.equal(flag(h.calls[1].args, '--body'), '{"updated":true}');
}));

test('log query is bounded and rejects query-language injection', () => {
  const args = logsArgs('ocid1.compartment.oc1.test.example', functionId, new Date('2026-11-25T12:00:00Z'));
  assert.equal(flag(args, '--time-start'), '2026-11-24T12:00:00.000Z');
  assert.equal(flag(args, '--time-end'), '2026-11-25T12:00:00.000Z');
  assert.equal(flag(args, '--limit'), '100');
  assert.equal(flag(args, '--search-query'), `search "ocid1.compartment.oc1.test.example" | where type = 'com.oraclecloud.functions.application.functioninvoke' and logContent = '${functionId}' | sort by datetime desc`);
  assert.throws(() => logsArgs('bad" | search "other', functionId), /valid function OCID/);
  assert.throws(() => logsArgs('ocid1.compartment.oc1.test.example', "bad' | search"), /valid function OCID/);
  assert.match(formatLogs('{"data":{"results":[]}}'), /If logs are visible in OCI Console/);
  assert.throws(() => formatLogs('{}'), /results list/);
});

test('log content matches display only events for the exact function, not references in other messages', () => {
  const row = (data) => ({ data: { logContent: { time: '2026-11-25T12:00:00Z', data } } });
  const response = JSON.stringify({ data: { results: [
    row({ functionId, message: 'correct function message' }),
    row({ functionid: functionId, message: 'lowercase event message' }),
    row({ functionId: 'ocid1.fnfunc.oc1.test.other', message: `unrelated reference to ${functionId}` }),
    row({ message: `missing function field ${functionId}` })
  ] } });
  const formatted = formatLogs(response, 24, functionId);
  assert.match(formatted, /correct function message/);
  assert.match(formatted, /lowercase event message/);
  assert.doesNotMatch(formatted, /unrelated reference|missing function field/);
  assert.match(formatLogs(response, 24, 'ocid1.fnfunc.oc1.test.absent'), /No matching log entries/);
});

test('View Function Logs uses the saved test connection and formats returned log messages', async () => fixture(async target => {
  const h = prepared(target, { responses: [{ stdout: JSON.stringify({ data: { results: [
    { data: { logContent: { time: '2026-11-25T12:00:00Z', data: { functionId, message: 'function log line' } } } }
  ] } }) }] });
  await h.call('viewLogs');
  assert.deepEqual(h.errors, []);
  assert.equal(flag(h.calls[0].args, '--profile'), 'SAVED');
  assert.equal(flag(h.calls[0].args, '--region'), 'us-ashburn-1');
  assert.match(flag(h.calls[0].args, '--search-query'), /ocid1.compartment.oc1.test.actual/);
  assert.match(h.logs.join(''), /function log line/);
  assert.equal(h.channelShows.at(-1), 'OCI Function Logs');
  assert.equal(h.prompts.length, 0);
}));

test('refresh replaces an earlier two-entry snapshot and preserves stage logs sharing a timestamp', async () => fixture(async target => {
  const row = message => ({ data: { logContent: { time: '2026-11-28T17:18:07.060Z', data: { functionId, message } } } });
  const initial = ['Served function invocation request', 'Received function invocation request'].map(row);
  const complete = [...initial, ...Array.from({ length: 16 }, (_, i) => row(`Stage ${i + 1}`))];
  const h = prepared(target, { responses: [
    { stdout: JSON.stringify({ data: { results: initial } }) },
    { stdout: JSON.stringify({ data: { results: complete } }) }
  ] });
  await h.call('viewLogs');
  assert.match(h.channelContents.get('OCI Function Logs'), /Showing 2 log entries/);
  await h.call('viewLogs');
  assert.deepEqual(h.errors, []);
  assert.equal(h.calls.length, 2);
  const current = h.channelContents.get('OCI Function Logs');
  assert.match(current, /Fetched at:/);
  assert.match(current, /Showing 18 log entries/);
  assert.doesNotMatch(current, /Showing 2 log entries/);
  assert.match(current, /Stage 16/);
  assert.equal((current.match(/^\[/gm) || []).length, 18);
  assert.deepEqual(h.channelClears, ['OCI Function Logs', 'OCI Function Logs']);
}));

test('results View Function Logs stays pinned to the invoked function after the test target changes', async () => fixture(async target => {
  const h = prepared(target, { responses: [{ stdout: 'ok' }, { stdout: '{"data":{"results":[]}}' }] });
  await h.call('test');
  h.state.set(key(target), { ...saved, testTarget: { functionId: 'ocid1.fnfunc.oc1.test.other', connection } });
  await h.webviews[0].message({ action: 'logs' });
  assert.deepEqual(h.errors, []);
  assert.ok(flag(h.calls[1].args, '--search-query').includes(functionId));
  assert.ok(!flag(h.calls[1].args, '--search-query').includes('ocid1.fnfunc.oc1.test.other'));
}));

test('View Function Logs handles missing target, empty results, denied access, and local mode', async () => fixture(async target => {
  const missing = harness(target);
  await missing.call('viewLogs');
  assert.match(missing.errors[0], /No function selected/);
  assert.equal(missing.calls.length, 0);
  const empty = prepared(target, { responses: [{ stdout: '{"data":{"results":[]}}' }] });
  await empty.call('viewLogs');
  assert.match(empty.logs.join(''), /No matching log entries found/);
  const denied = prepared(target, { responses: [{ code: 1, stderr: 'NotAuthorizedOrNotFound' }] });
  await denied.call('viewLogs');
  assert.equal(denied.errors.length, 1);
  assert.match(denied.logs.join(''), /Logging read permissions/);
  assert.equal(denied.channelShows.at(-1), 'OCI Function Logs');
  const local = harness(target, { healthError: { code: 'ENOENT' } });
  await local.call('viewLogs');
  assert.equal(local.calls.length, 0);
  assert.equal(local.errors.length, 1);
}));

test('caption changes preserve the extension identity and command IDs', () => {
  const manifest = require('../package.json');
  assert.equal(manifest.name, 'oci-function-tools');
  assert.equal(manifest.displayName, 'OCI Functions Toolkit');
  const buildCommand = manifest.contributes.commands.find(c => c.command === 'ociFunctions.generateZip');
  assert.equal(`${buildCommand.category}: ${buildCommand.title}`, 'OCI Functions Toolkit: Build Deployment ZIP');
  assert.ok(manifest.contributes.commands.every(c => /^\$\([\w-]+\)$/.test(c.icon)));
});


test('log search supports a separate log compartment and configurable time window', async () => fixture(async target => {
  const h = prepared(target, { configOverrides: { logCompartmentId: 'ocid1.compartment.oc1.test.central', logLookbackHours: 4 },
    responses: [{ stdout: '{"data":{"results":[]}}' }] });
  await h.call('viewLogs');
  assert.deepEqual(h.errors, []);
  assert.match(flag(h.calls[0].args, '--search-query'), /ocid1.compartment.oc1.test.central/);
  assert.equal(new Date(flag(h.calls[0].args, '--time-end')) - new Date(flag(h.calls[0].args, '--time-start')), 4 * 60 * 60 * 1000);
  assert.match(h.logs.join(''), /last 4 hours/);
  assert.equal(h.channelShows.at(-1), 'OCI Function Logs');
}));
