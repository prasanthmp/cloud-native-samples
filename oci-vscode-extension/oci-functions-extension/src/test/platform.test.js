const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { pythonCandidates, findPython, ociExecutable } = require('../runtime');
const { scaffold, validateName } = require('../scaffold');
const scripts = path.resolve(__dirname, '../scripts');
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

test('Python discovery supports py -3, explicit paths, fallback, and minimum version', async () => {
  assert.deepEqual(pythonCandidates('', 'win32')[0], { command: 'py', args: ['-3'] });
  assert.deepEqual(pythonCandidates('C:\\Program Files\\Python\\py.exe', 'win32'), [{ command: 'C:\\Program Files\\Python\\py.exe', args: ['-3'] }]);
  assert.equal(pythonCandidates('', 'darwin')[0].command, 'python3');
  assert.equal(pythonCandidates('', 'linux')[0].command, 'python3');
  const seen = [];
  const selected = await findPython('', 'win32', async (command, args) => {
    seen.push([command, args]);
    if (command === 'py') throw new Error('missing');
    return '3.12\n';
  });
  assert.equal(selected.command, 'python');
  assert.equal(seen[0][1][0], '-3');
  await assert.rejects(findPython('old-python', 'linux', async () => '3.9'), /Python 3.10/);
  await assert.rejects(findPython('', 'linux', async () => 'Python not found'), /Python 3.10/);
});

test('Windows OCI resolution uses native executables and never starts a batch shell', async () => {
  const exe = 'C:\\Program Files\\OCI\\oci.exe';
  assert.equal(await ociExecutable('oci', 'win32', { Path: 'C:\\Other;C:\\Program Files\\OCI' }, async file => file === exe), exe);
  assert.equal(await ociExecutable(exe, 'win32'), exe);
  assert.equal(await ociExecutable(exe.replace('.exe', '.cmd'), 'win32', {}, async file => file === exe), exe);
  await assert.rejects(ociExecutable('oci.cmd', 'win32', {}, async () => false), /underlying oci.exe/);
  assert.equal(await ociExecutable('/opt/homebrew/bin/oci', 'darwin'), '/opt/homebrew/bin/oci');
});

test('portable folder names reject Windows device names and path traversal', () => {
  for (const name of ['CON', 'nul', 'COM1', 'LPT9', '../function', 'name with spaces']) assert.ok(validateName(name));
  assert.equal(validateName('hello-function_1'), undefined);
});

test('native scaffolding and packaging handle spaces, Unicode, rebuilds, and missing requirements', async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'oci-native-'));
  try {
    const target = path.join(temp, 'function spaces café');
    await scaffold(target, 'default', scripts);
    assert.equal(fs.existsSync(path.join(target, 'generatezip.sh')), false);
    fs.mkdirSync(path.join(target, 'helpers'));
    fs.writeFileSync(path.join(target, 'helpers/util.py'), 'VALUE = 1\n');
    fs.writeFileSync(path.join(target, '.env'), 'SECRET=do-not-package');
    fs.mkdirSync(path.join(target, 'oci-scripts'));
    fs.writeFileSync(path.join(target, 'oci-scripts/deploy.sh'), '# local tooling');
    const build = () => {
      // Run the real packager with OCI SDK imports explicitly unavailable.
      const result = spawnSync(python, ['-I', '-c', `
import runpy, sys
sys.modules['oci'] = None
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name='__main__')
`, path.join(scripts, 'generatezip.py'), target], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      return result.stdout;
    };
    assert.match(build(), /skipping dependency installation/);
    fs.writeFileSync(path.join(target, 'build/archive/python/stale.py'), 'stale');
    build();
    assert.equal(fs.existsSync(path.join(target, 'build/archive/python/stale.py')), false);
    assert.equal(fs.existsSync(path.join(target, 'requirements.txt')), false);
    const verify = spawnSync(python, ['-c', `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    names = z.namelist()
    assert 'function/main.py' in names
    assert 'function/helpers/util.py' in names
    assert 'python/' in names
    assert not any('oci-scripts/' in name for name in names)
    assert not any('\\\\' in name or '.env' in name or '.package.' in name for name in names)
    assert z.testzip() is None
`, path.join(target, 'build', `${path.basename(target)}.zip`)], { encoding: 'utf8' });
    assert.equal(verify.status, 0, verify.stderr);
    await assert.rejects(scaffold(target, 'default', scripts), /Refusing to overwrite/);
    const basic = path.join(temp, 'basic-auth-template');
    await scaffold(basic, 'basic-authorizer', scripts);
    assert.match(fs.readFileSync(path.join(basic, 'main.py'), 'utf8'), /get_resource_principals_signer/);
    assert.ok(fs.existsSync(path.join(basic, 'requirements.txt')));
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
});

test('packager installs direct and transitive Linux wheels offline and preserves previous ZIP on failure', () => {
  const result = spawnSync(python, ['-I', '-c', `
from pathlib import Path
import os, runpy, sys, tempfile, zipfile, subprocess
module = runpy.run_path(sys.argv[1])
with tempfile.TemporaryDirectory(prefix='oci-wheels-') as temporary:
    root = Path(temporary)
    wheels = root / 'wheels'; wheels.mkdir()
    project = root / 'function with spaces'; project.mkdir()
    (project / 'main.py').write_text('import demo_parent\\n')
    (project / 'requirements.txt').write_text('demo-parent==1.0\\n')
    for name, requires in [('demo_parent', 'Requires-Dist: demo-child==1.0\\n'), ('demo_child', '')]:
        info = f'{name}-1.0.dist-info'
        with zipfile.ZipFile(wheels / f'{name}-1.0-py3-none-any.whl', 'w') as wheel:
            wheel.writestr(f'{name}/__init__.py', '')
            wheel.writestr(f'{info}/METADATA', f'Metadata-Version: 2.1\\nName: {name}\\nVersion: 1.0\\n{requires}')
            wheel.writestr(f'{info}/WHEEL', 'Wheel-Version: 1.0\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n')
            wheel.writestr(f'{info}/RECORD', '')
    os.environ['PIP_NO_INDEX'] = '1'
    os.environ['PIP_FIND_LINKS'] = str(wheels)
    archive = module['package'](project)
    previous = archive.read_bytes()
    with zipfile.ZipFile(archive) as z:
        for name in ('demo_parent', 'demo_child'):
            assert f'python/{name}/__init__.py' in z.namelist()
            assert f'function/{name}/__init__.py' not in z.namelist()
    (project / 'requirements.txt').write_text('package-that-does-not-exist==99999\\n')
    try:
        module['package'](project)
        raise AssertionError('pip failure should stop packaging')
    except subprocess.CalledProcessError:
        pass
    assert archive.read_bytes() == previous
    assert not list((project / 'build').glob('.package.*'))
`, path.join(scripts, 'generatezip.py')], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
