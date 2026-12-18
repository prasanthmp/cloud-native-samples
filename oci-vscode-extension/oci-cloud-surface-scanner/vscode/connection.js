const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
function ini(text) {
  const result = Object.assign(Object.create(null), { DEFAULT: Object.create(null) });
  let section = 'DEFAULT';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^[#;]/.test(line)) continue;
    const heading = line.match(/^\[([^\]]+)\]$/);
    if (heading) { section = heading[1]; result[section] ||= Object.create(null); continue; }
    const entry = line.match(/^([^=]+?)\s*=\s*(.*?)\s*$/);
    if (entry) result[section][entry[1].trim()] = entry[2];
  }
  return result;
}
async function resolveConnection(config, env = process.env, home = os.homedir()) {
  const expand = file => file.replace(/^~(?=[\\/]|$)/, home);
  const configFile = path.resolve(expand(config.get('configFile', '') || env.OCI_CLI_CONFIG_FILE || path.join(home, '.oci/config')));
  const read = async file => { try { return ini(await fs.readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return undefined; throw e; } };
  const parsed = await read(configFile);
  const configPresent = parsed !== undefined;
  const profiles = parsed || {};
  const rc = await read(expand(env.OCI_CLI_RC_FILE || path.join(home, '.oci/oci_cli_rc'))) || {};
  const profile = config.get('profile', '') || env.OCI_CLI_PROFILE || rc.OCI_CLI_SETTINGS?.default_profile || 'DEFAULT';
  const region = config.get('region', '') || env.OCI_CLI_REGION || profiles[profile]?.region || profiles.DEFAULT?.region || '';
  return { profile, region, configFile, configPresent,
    tenancy: profiles[profile]?.tenancy || profiles.DEFAULT?.tenancy, auth: config.get('auth', '') || env.OCI_CLI_AUTH || (profiles[profile]?.security_token_file ? 'security_token' : 'api_key'), profiles: Object.keys(profiles).filter(name => name !== 'DEFAULT' || Object.keys(profiles[name]).length > 0) };
}
function connectionArgs(connection) {
  if (!connection) return [];
  return ['--profile', connection.profile, '--region', connection.region,
    '--config-file', connection.configFile, '--auth', connection.auth || 'api_key'];
}
module.exports = { resolveConnection, connectionArgs, ini };
