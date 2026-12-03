const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const vm = require('node:vm');
const { formatLocalTime } = require('../time');
const { formatLogs, logsArgs } = require('../logs');
const { resultHtml } = require('../results');
const instant = '2026-11-25T12:00:00.000Z';

test('local time formatting follows the host timezone and handles daylight saving time', () => {
  const winter = formatLocalTime(instant, { locale: 'en-US', timeZone: 'America/New_York' });
  assert.match(winter, /7:00:00/);
  assert.match(winter, /EST/);
  const summer = formatLocalTime('2026-07-25T12:00:00Z', { locale: 'en-US', timeZone: 'America/New_York' });
  assert.match(summer, /8:00:00/);
  assert.match(summer, /EDT/);
  for (const timeZone of ['America/New_York', 'Asia/Kolkata']) {
    const script = `process.stdout.write(require(${JSON.stringify(path.resolve(__dirname, '../time.js'))}).formatLocalTime(${JSON.stringify(instant)}, {locale:'en-US'}))`;
    const child = spawnSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: timeZone }, encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, formatLocalTime(instant, { locale: 'en-US', timeZone }));
  }
  assert.notEqual(formatLocalTime(instant, { locale: 'en-US' }), formatLocalTime(instant, { locale: 'de-DE' }));
});

test('timestamps handle missing and invalid values without dropping log messages', () => {
  assert.equal(formatLocalTime(undefined), 'Unknown time');
  assert.equal(formatLocalTime('not-a-timestamp'), 'not-a-timestamp');
  assert.ok(!formatLocalTime(0).includes('Unknown'));
  const logs = formatLogs(JSON.stringify({ data: { results: [{ data: { logContent: {
    time: instant, data: { message: 'Original message with 2026-11-25T12:00:00Z' }
  } } }] } }));
  assert.ok(logs.split('\n')[1].startsWith(`[${formatLocalTime(instant)}]`));
  assert.ok(logs.includes('Original message with 2026-11-25T12:00:00Z'));
});

test('results localize completion time in the viewer and preserve raw response timestamps', () => {
  const html = resultHtml({ completedAt: instant, response: '{"time":"2026-11-25T12:00:00Z"}', success: true }, 'testnonce');
  assert.ok(html.includes(formatLocalTime(instant)));
  assert.ok(html.includes(`data-local-time="${instant}"`));
  const script = html.match(/<script nonce="testnonce">([\s\S]*?)<\/script>/)[1];
  const element = { dataset: { localTime: instant }, textContent: '' };
  vm.runInNewContext(script, {
    acquireVsCodeApi: () => ({}),
    Intl: { DateTimeFormat: class {
      constructor(locale, options) { assert.equal(locale, undefined); assert.equal(options.timeZone, undefined); }
      format(date) { assert.equal(date.toISOString(), instant); return 'Viewer local time'; }
    } },
    document: { querySelectorAll: selector => selector === '[data-local-time]' ? [element] : [] },
    window: { addEventListener() {} }
  });
  assert.equal(element.textContent, 'Viewer local time');
  assert.ok(html.includes('&quot;time&quot;: &quot;2026-11-25T12:00:00Z&quot;'));
});

test('OCI log search requests still use UTC RFC3339 timestamps', () => {
  const args = logsArgs('ocid1.compartment.oc1.test.example', 'ocid1.fnfunc.oc1.test.example', new Date(instant));
  assert.equal(args[args.indexOf('--time-end') + 1], instant);
  assert.equal(args[args.indexOf('--time-start') + 1], '2026-11-24T12:00:00.000Z');
});
