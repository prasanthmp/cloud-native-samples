const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { scaffold } = require('../scaffold');

test('generated Python templates default to quiet INFO logs and safely log stages and credential mismatches when enabled', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'oci-template-logging-'));
  const scripts = path.resolve(__dirname, '../scripts');
  try {
    const basic = path.join(directory, 'basic');
    const hello = path.join(directory, 'hello');
    await scaffold(hello, 'default', scripts);
    await scaffold(basic, 'basic-authorizer', scripts);
    const result = spawnSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
      ['-I', '-B', path.join(__dirname, 'template_logging.py'), path.join(hello, 'main.py'), path.join(basic, 'main.py')],
      { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
