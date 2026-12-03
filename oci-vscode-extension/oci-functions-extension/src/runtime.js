const path = require('node:path');
const fs = require('node:fs/promises');

function pythonCandidates(configured, platform = process.platform) {
  const command = configured.trim();
  if (command) return [{ command, args: /^py(?:\.exe)?$/i.test(path.win32.basename(command)) ? ['-3'] : [] }];
  return (platform === 'win32' ? ['py', 'python', 'python3'] : ['python3', 'python'])
    .map(command => ({ command, args: command === 'py' ? ['-3'] : [] }));
}
async function findPython(configured, platform, probe) {
  for (const candidate of pythonCandidates(configured, platform)) {
    try {
      const version = await probe(candidate.command, [...candidate.args, '-c',
        'import sys; print("%s.%s" % sys.version_info[:2])']);
      const match = version.trim().match(/^(\d+)\.(\d+)$/);
      if (match && Number(match[1]) === 3 && Number(match[2]) >= 10) return candidate;
    } catch { /* Try the next interpreter only when auto-discovering. */ }
  }
  throw new Error('Python 3.10+ was not found. Install Python or set ociFunctions.pythonPath to its executable (python.exe or py.exe on Windows).');
}
async function isFile(file) {
  try { return (await fs.stat(file)).isFile(); } catch { return false; }
}
async function ociExecutable(command, platform = process.platform, env = process.env, exists = isFile) {
  if (platform !== 'win32') return command;
  const paths = env[Object.keys(env).find(key => key.toLowerCase() === 'path')] || '';
  const hasPath = /[\\/]/.test(command) || path.win32.isAbsolute(command);
  const ext = path.win32.extname(command).toLowerCase();
  if (ext === '.exe' || ext === '.com') return command;
  // Python's OCI console entry point is oci.exe. Prefer native executables:
  // never interpolate user payloads or JSON into cmd.exe/PowerShell commands.
  const base = ext === '.cmd' || ext === '.bat' ? command.slice(0, -ext.length) : command;
  const candidates = hasPath ? [`${base}.exe`, `${base}.com`]
    : paths.split(';').filter(Boolean).flatMap(dir => ['.exe', '.com'].map(suffix => path.win32.join(dir.replace(/^"|"$/g, ''), base + suffix)));
  for (const candidate of candidates) if (await exists(candidate)) return candidate;
  throw new Error('OCI CLI native executable was not found. Install OCI CLI and set ociFunctions.cliPath to oci.exe. Batch (.cmd/.bat) wrappers are not executed; select the underlying oci.exe.');
}
module.exports = { pythonCandidates, findPython, ociExecutable };
