const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function infer(source) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'oci-payload-'));
  try {
    const file = path.join(temp, 'main.py');
    fs.writeFileSync(file, source);
    const result = spawnSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), ['-I', path.resolve(__dirname, '../scripts/infer-payload.py'), file], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

test('scaffold handler infers its name field and default', () => {
  const scaffold = fs.readFileSync(path.resolve(__dirname, '../scripts/create-function.sh'), 'utf8');
  const source = scaffold.split("<<'PY'\n")[1].split('\nPY\n')[0];
  assert.deepEqual(infer(source), { name: 'World' });
});

test('nested request fields, aliases, defaults, and casts generate sample values', () => {
  assert.deepEqual(infer(`
import json as j
# Must not import application dependencies during inference.
import unavailable_package
raise RuntimeError('must not execute module')
def handler(ctx, data):
    payload = j.loads(data.getvalue().decode('utf-8')) if data else {}
    request = payload
    customer = request.get('customer', {})
    name = customer['name']
    active = request.get('active', True)
    amount = float(request['amount'])
    count = int(request.get('count'))
    tags = request.get('tags', ['sample'])
    result = {'unrelated': 1}
    result.get('not_input')
    request['output_only'] = 'value'
`), { customer: { name: 'example' }, active: true, amount: 1.0, count: 1, tags: ['sample'] });
});

test('imported loads and nested list reads are supported', () => {
  assert.deepEqual(infer(`
from json import loads as parse
def handler(ctx, data):
    body = parse(data.read())
    item = body['items'][0]['id']
    title = body.get('title', 'Hello')
`), { items: [{ id: 'example' }], title: 'Hello' });
});

test('unrelated functions and non-request dictionaries do not create fields', () => {
  assert.deepEqual(infer(`
def other(event):
    return event['unrelated']
def handler(ctx, data):
    config = {'url': 'constant'}
    config.get('url')
    def helper(event):
        return event['nested_function']
    return 'hello'
`), {});
});
