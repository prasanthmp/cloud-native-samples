const { spawn } = require('node:child_process');
const { connectionFailure } = require('./connection-errors');

// Bounded, noninteractive probes; never print configuration or response bodies.
function probe(executable, args, { cwd, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'OCI_CLI_AUTO_PROMPT') delete env[key];
    const child = spawn(executable, args, { cwd, env, shell: false, windowsHide: true });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => {
      const error = new Error('OCI connection check timed out.');
      error.code = 'ETIMEDOUT';
      reject(error); child.kill();
    }, timeoutMs);
    child.stdin.end();
    child.stdout.on('data', data => { stdout = (stdout + data).slice(-65536); });
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-65536); });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else { const error = new Error('OCI CLI check failed.'); error.diagnostics = stderr + stdout; reject(error); }
    });
  });
}

function failureReason(error) {
  const failure = connectionFailure(error);
  return failure.kind === 'unknown' ? undefined : failure.reason;
}

function createConnectionMonitor({ settings, executable, args, run = probe, changed = () => {}, initialDisconnected = false }) {
  let disconnected = initialDisconnected;
  let state = disconnected ? { mode: 'local', reason: 'Disconnected from OCI', disconnected: true }
    : { mode: 'checking', reason: 'Checking OCI connection' }, pending, revision = 0;
  const update = value => { state = value; changed(state); return state; };
  const same = connection => connection && state.connection &&
    ['profile', 'region', 'configFile', 'auth'].every(key => connection[key] === state.connection[key]);
  async function check(force = false) {
    if (disconnected) return state;
    if (pending && !force) return pending;
    const current = ++revision;
    update({ mode: 'checking', reason: state.failure ? 'Retrying OCI connection' : 'Checking OCI connection',
      connection: state.connection, failure: state.failure });
    const work = (async () => {
      let connection, step = 'Read connection settings';
      try {
        const options = await settings();
        if (current !== revision) return state;
        connection = options.connection;
        step = 'Locate OCI CLI';
        const command = await executable(options.cliPath);
        if (current !== revision) return state;
        step = 'Read OCI CLI version';
        const version = await run(command, ['--version'], { cwd: options.cwd });
        if (current !== revision) return state;
        if (!/^\s*\d+\.\d+/m.test(version)) throw new Error('OCI CLI returned an invalid version.');
        step = 'Validate connection settings';
        const configuredAuth = ['api_key', 'security_token'].includes(connection.auth || 'api_key');
        const invalid = (kind, message) => Object.assign(new Error(message), { connectionFailureKind: kind });
        if (configuredAuth && connection.configPresent === false) throw invalid('configMissing', 'OCI configuration file not found');
        if (configuredAuth && connection.configPresent === true && !connection.profiles.includes(connection.profile)) throw invalid('profileMissing', 'OCI profile not found');
        if (!connection.region) throw invalid('regionMissing', 'OCI region is required.');
        step = 'Read Object Storage namespace';
        const response = await run(command, [...args(connection), 'os', 'ns', 'get', '--output', 'json', '--query', 'data',
          '--connection-timeout', '5', '--read-timeout', '10', '--max-retries', '0'], { cwd: options.cwd });
        if (typeof JSON.parse(response) !== 'string' || !JSON.parse(response).trim()) throw new Error('OCI CLI returned an invalid namespace.');
        if (current === revision) update({ mode: 'connected', reason: 'Connected to OCI', connection, checkedAt: new Date().toISOString() });
      } catch (error) {
        const failure = connectionFailure(error, connection, step);
        if (current === revision) update({ mode: failure.kind === 'permission' ? 'connected' : 'local',
          reason: failure.reason, connection, ...(failure.kind === 'permission' ? { warning: failure } : { failure }) });
      }
      return state;
    })();
    pending = work;
    try { return await work; } finally { if (pending === work) pending = undefined; }
  }
  return {
    get: () => state, check,
    connect() { disconnected = false; return check(true); },
    disconnect() {
      disconnected = true;
      ++revision;
      return update({ mode: 'local', reason: 'Disconnected from OCI', disconnected: true, connection: state.connection });
    },
    reportFailure(error, connection) {
      if (disconnected) return;
      const reason = failureReason(error);
      if (same(connection) && reason) {
        const failure = connectionFailure(error, state.connection, 'Run OCI operation');
        if (failure.kind === 'permission') {
          update({ ...state, warning: failure });
        } else {
          ++revision; update({ mode: 'local', connection, reason: failure.reason, failure });
        }
      }
    },
    dispose() { ++revision; }
  };
}
function recoveryAction(reason = '') {
  if (reason === 'OCI CLI not found') return { action: 'install', label: 'Install OCI CLI' };
  if (reason === 'OCI profile not found') return { action: 'profile', label: 'Select Existing Profile…' };
  if (reason === 'OCI region not configured') return { action: 'setup', label: 'Configure Region…' };
  if (reason === 'OCI configuration not found') return { action: 'setup', label: 'Set Up OCI CLI' };
  if (reason === 'OCI authentication or configuration failed') return { action: 'setup', label: 'Set Up Configuration' };
  return { action: 'check', label: 'Retry Connection' };
}
module.exports = { probe, failureReason, createConnectionMonitor, recoveryAction };
