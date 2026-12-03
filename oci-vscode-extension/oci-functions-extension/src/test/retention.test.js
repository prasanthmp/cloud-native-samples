const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { RULE_NAME, PREFIX, readPolicy, retentionRules, validDays } = require('../retention');
const { harness, fixture, flag } = require('./helpers');

const connection = { profile: 'SAVED', region: 'us-ashburn-1', configFile: '/example/config', auth: 'api_key' };
const saved = { connection, storage: { namespace: 'savednamespace', bucketName: 'ocifunctions' } };
const initialState = target => [[`ociFunctions.deployment:${target}`, saved]];
const title = 'Configure Configure ZIP Cleanup — ocifunctions (bucket-wide)';
const other = { name: 'keep-my-archive-rule', action: 'ARCHIVE', target: 'objects', 'is-enabled': true,
  'time-amount': 90, 'time-unit': 'DAYS', 'object-name-filter': { 'inclusion-prefixes': ['documents/'], 'exclusion-patterns': ['*.tmp'] } };

test('retention day validation accepts only positive safe whole numbers', () => {
  for (const value of ['1', '30', '365', 30]) assert.equal(validDays(value), true);
  for (const value of ['', '0', '-1', '1.5', '1e2', ' 30 ', 'Infinity', '9007199254740992']) assert.equal(validDays(value), false);
});

test('policy parsing converts nested keys and merges only the owned cleanup rule', () => {
  const parsed = readPolicy(JSON.stringify({ data: { items: [other] }, etag: 'etag' }));
  const rules = retentionRules(parsed.rules, 30);
  assert.equal(parsed.etag, 'etag');
  assert.deepEqual(rules[0].objectNameFilter, { inclusionPrefixes: ['documents/'], exclusionPatterns: ['*.tmp'] });
  assert.deepEqual(rules[1], { name: RULE_NAME, action: 'DELETE', target: 'objects', isEnabled: true,
    timeAmount: 30, timeUnit: 'DAYS', objectNameFilter: { inclusionPrefixes: [PREFIX] } });
  const changed = retentionRules(rules, 7);
  assert.equal(changed.length, 2);
  assert.equal(changed.find(rule => rule.name === RULE_NAME).timeAmount, 7);
  assert.deepEqual(changed[0], rules[0]);
  const disabled = retentionRules(changed, 0);
  assert.equal(disabled.find(rule => rule.name === RULE_NAME).isEnabled, false);
  assert.deepEqual(disabled[0], rules[0]);
  assert.equal(retentionRules(disabled, 0), undefined);
});

test('malformed policy data and missing ETags never become an empty policy', () => {
  for (const value of ['invalid', '{}', '{"data":{"items":[]}}', '{"data":{"items":[null]},"etag":"tag"}',
    '{"data":{"items":{}},"etag":"tag"}', '{"data":{"items":[{}]},"etag":"tag"}']) {
    assert.throws(() => readPolicy(value), /invalid lifecycle/);
  }
});

test('enable retention creates a prefix-scoped rule with create-only concurrency protection', async () => fixture(async target => {
  const h = harness(target, { initialState: initialState(target), pickAnswers: { [title]: [1] }, inputs: ['30'] });
  await h.call('configureZipRetention');
  assert.deepEqual(h.errors, []);
  assert.equal(h.lifecycleWrites.length, 1);
  const write = h.lifecycleWrites[0];
  assert.equal(flag(write.args, '--if-none-match'), '*');
  assert.equal(flag(write.args, '--namespace-name'), 'savednamespace');
  assert.equal(flag(write.args, '--profile'), 'SAVED');
  assert.ok(write.args.includes('--force'));
  assert.equal(write.rules[0].timeAmount, 30);
  assert.deepEqual(write.rules[0].objectNameFilter.inclusionPrefixes, [PREFIX]);
  assert.equal(fs.existsSync(write.file), false);
  assert.equal(h.storageCalls.some(call => call.args.includes('create')), false); // No new bucket.
  assert.equal(h.storageCalls.some(call => call.args.includes('object-lifecycle-policy') && call.args.includes('get')), false);
  assert.ok(h.messages[0].includes('including current deployment ZIPs'));
}));

test('an existing policy is preserved and updated with its ETag', async () => fixture(async target => {
  const own = retentionRules([], 14)[0];
  const h = harness(target, { initialState: initialState(target), retentionRules: [other, own],
    pickAnswers: { [title]: [1] }, inputs: ['7'] });
  await h.call('configureZipRetention');
  assert.deepEqual(h.errors, []);
  assert.equal(h.prompts[0].value, '14');
  const write = h.lifecycleWrites[0];
  assert.equal(flag(write.args, '--if-match'), 'policy-etag');
  assert.ok(!write.args.includes('--if-none-match'));
  assert.equal(write.rules.length, 2);
  assert.equal(write.rules.find(rule => rule.name === RULE_NAME).timeAmount, 7);
  assert.equal(write.rules.find(rule => rule.name === other.name).action, 'ARCHIVE');
}));

test('keep indefinitely disables only the owned rule without deleting the bucket policy', async () => fixture(async target => {
  const h = harness(target, { initialState: initialState(target), retentionRules: [other, retentionRules([], 30)[0]] });
  await h.call('configureZipRetention');
  assert.deepEqual(h.errors, []);
  assert.equal(h.lifecycleWrites.length, 1);
  assert.equal(h.lifecycleWrites[0].rules.find(rule => rule.name === RULE_NAME).isEnabled, false);
  assert.equal(h.lifecycleWrites[0].rules.find(rule => rule.name === other.name).isEnabled, true);
  assert.equal(h.storageCalls.some(call => call.args.includes('delete')), false);
}));

test('keep indefinitely without an owned rule performs no policy write', async () => fixture(async target => {
  for (const rules of [null, [other]]) {
    const h = harness(target, { initialState: initialState(target), retentionRules: rules });
    await h.call('configureZipRetention');
    assert.deepEqual(h.errors, []);
    assert.equal(h.lifecycleWrites.length, 0);
  }
}));

test('canceling either retention prompt performs no policy write', async () => fixture(async target => {
  for (const pick of [undefined, 1]) {
    const h = harness(target, { initialState: initialState(target), pickAnswers: { [title]: [pick] } });
    await h.call('configureZipRetention');
    assert.deepEqual(h.errors, []);
    assert.equal(h.lifecycleWrites.length, 0);
  }
}));

test('unreadable or ambiguous policy state never triggers replacement', async () => fixture(async target => {
  for (const options of [{ bucketGetError: true }, { bucketLifecycleState: { name: 'ocifunctions' } },
    { retentionRules: [other], lifecycleGetError: true },
    { retentionRules: [other], lifecycleGetResponse: 'invalid JSON' },
    { retentionRules: [other], lifecycleGetResponse: '{"data":{"items":[]}}' }]) {
    const h = harness(target, { ...options, initialState: initialState(target), pickAnswers: { [title]: [1] }, inputs: ['30'] });
    await h.call('configureZipRetention');
    assert.equal(h.errors.length, 1);
    assert.equal(h.lifecycleWrites.length, 0);
  }
}));

test('conflicting updates fail and remove the temporary rules file', async () => fixture(async target => {
  const h = harness(target, { initialState: initialState(target), retentionRules: [other], lifecyclePutError: true,
    pickAnswers: { [title]: [1] }, inputs: ['30'] });
  await h.call('configureZipRetention');
  assert.equal(h.errors.length, 1);
  assert.match(h.errors[0], /not confirmed/);
  assert.equal(h.lifecycleWrites.length, 1);
  assert.equal(fs.existsSync(h.lifecycleWrites[0].file), false);
}));

test('retention command is blocked in Local mode and offered only inside Advanced Options', async () => fixture(async target => {
  const h = harness(target, { initialState: [['ociFunctions.disconnected', true]] });
  await h.call('configureZipRetention');
  assert.match(h.errors[0], /Disconnected from OCI/);
  assert.equal(h.storageCalls.length, 0);
  const menus = require('../package.json').contributes.menus;
  assert.equal(menus.commandPalette.find(item => item.command === 'ociFunctions.configureZipRetention').when, 'false');
  for (const name of ['explorer/context', 'view/title']) assert.ok(!menus[name].some(item => item.command === 'ociFunctions.configureZipRetention'));
}));
