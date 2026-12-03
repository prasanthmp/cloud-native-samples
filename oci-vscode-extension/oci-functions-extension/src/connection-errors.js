// Keep only curated, safe diagnostic fields. Never retain raw CLI output,
// config contents, request headers, private keys, or session tokens.
const codes = ['NotAuthenticated', 'InvalidSecurityToken', 'ExpiredToken', 'ConfigFileNotFound',
  'ProfileNotFound', 'NotAuthorizedOrNotFound', 'NotAuthorized', 'Forbidden',
  'ETIMEDOUT', 'ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENOENT', 'EACCES'];
const textLabel = (value, fallback) => typeof value === 'string' && value ? value.replace(/[\r\n\x00-\x1f]/g, ' ').slice(0, 100) : fallback;

function connectionFailure(error, connection = {}, step = 'Check OCI connection') {
  const raw = `${error.code || ''} ${error.message || ''} ${error.diagnostics || ''}`;
  const statusMatch = raw.match(/\b(?:HTTP(?:\/[\d.]+)?\s+|status(?:_code|Code)?["']?\s*[:=]\s*)([45]\d\d)\b/i);
  const statusValue = Number(error.statusCode || error.status || (/^[45]\d\d$/.test(String(error.code)) ? error.code : undefined) || statusMatch?.[1]);
  const status = Number.isInteger(statusValue) && statusValue >= 400 && statusValue <= 599 ? statusValue : undefined;
  const profile = textLabel(connection.profile, 'CLI default');
  const region = textLabel(connection.region, 'Not configured');
  let kind = error.connectionFailureKind;
  if (!kind) {
    if (status === 401 || /NotAuthenticated|InvalidSecurityToken|ExpiredToken/i.test(raw)) kind = 'authentication';
    else if (/\b(?:ETIMEDOUT|ENOTFOUND|ECONN[A-Z]*|EHOST[A-Z]*)\b|timed? ?out|NameResolution|service unreachable|proxyerror|sslerror|certificate verify/i.test(raw)) kind = 'network';
    else if (status === 403 || status === 404 || /NotAuthorizedOrNotFound|NotAuthorized|Forbidden/i.test(raw)) kind = 'permission';
    else if (/ConfigFileNotFound|could not find.*config|config(?:uration)?(?: file)?.*(?:not found|not exist)|no OCI configuration/i.test(raw)) kind = 'configMissing';
    else if (/ProfileNotFound|profile.*(?:not found|not exist|could not be found)|could not find.*profile/i.test(raw)) kind = 'profileMissing';
    else if (/region.*(?:missing|required|not configured)/i.test(raw)) kind = 'regionMissing';
    else if (error.code === 'ENOENT' || /native executable was not found|not recognized|command not found|OCI CLI.*not found/i.test(raw)) kind = 'cliMissing';
    else if (/private.key|pass_phrase|fingerprint|tenancy.*(?:missing|required)|user.*(?:missing|required)|config.*invalid|authentication.*failed/i.test(raw)) kind = 'authentication';
    else kind = 'unknown';
  }
  const profilesExist = Array.isArray(connection.profiles) && connection.profiles.length > 0;
  const types = {
    cliMissing: ['OCI CLI not found', 'OCI CLI not found', 'OCI CLI was not found on the extension host.', 'Install OCI CLI or select its native executable in ociFunctions.cliPath.', 'Install OCI CLI', 'ociFunctions.configureCLI', 'install'],
    configMissing: ['OCI configuration not found', 'Configuration file missing', 'No OCI configuration file was found.', 'Run the OCI CLI configuration wizard to create a configuration file.', 'Set Up OCI CLI', 'ociFunctions.configureCLI', 'setup'],
    profileMissing: ['OCI profile not found', 'Profile not found', `Profile “${profile}” was not found in the OCI configuration.`, 'Select an existing profile, or use setup to create one.', profilesExist ? 'Select Existing Profile…' : 'Set Up OCI CLI', 'ociFunctions.configureCLI', profilesExist ? 'profile' : 'setup'],
    regionMissing: ['OCI region not configured', 'Region not configured', `No region is configured for profile “${profile}”.`, 'Set the region for the workspace default connection.', 'Configure Region…', 'ociFunctions.configureRegion'],
    authentication: ['OCI authentication or configuration failed', 'Authentication failed', `OCI could not authenticate profile “${profile}”. Check your credentials or session.`, 'Review the configuration and authentication method. Renew an expired session using your organization’s sign-in process.', 'Review Authentication…', 'ociFunctions.configureCLI', 'open'],
    network: ['OCI service unreachable', 'Could not reach OCI', `Could not reach OCI${region === 'Not configured' ? '' : ` in ${region}`}.`, 'Check network, VPN, proxy, and certificate access, then retry. Existing configuration is preserved.', 'Retry Connection', 'ociFunctions.checkConnection'],
    permission: ['OCI permission check restricted', 'OCI access restricted', 'OCI responded, but this operation is not permitted or its resource is not visible.', 'Review IAM permissions, the target region, and resource visibility for the affected operation.', 'View Logs', 'ociFunctions.viewConnectionError'],
    unknown: ['OCI CLI check failed', 'Connection check failed', 'The OCI connection check did not complete successfully.', 'Review the failed step and retry. Use Setup OCI CLI if configuration changes are needed.', 'Retry Connection', 'ociFunctions.checkConnection']
  };
  const [reason, title, message, nextStep, label, command, argument] = types[kind] || types.unknown;
  const code = codes.find(code => new RegExp(`\\b${code}\\b`, 'i').test(raw)) || (status ? `HTTP ${status}` : 'Not available');
  return { kind, reason, title, message, nextStep, code, step, profile, region,
    checkedAt: new Date().toISOString(), action: { label, command, argument } };
}

function formatConnectionError(failure) {
  return ['OCI connection diagnostics', '', failure.title, failure.message, '',
    `Profile: ${failure.profile}`, `Region: ${failure.region}`, `Checked at (UTC): ${failure.checkedAt}`,
    `Failed step: ${failure.step}`, `Error code: ${failure.code}`, '', `Next step: ${failure.nextStep}`, '',
    'Raw CLI output and credential values are omitted.'].join('\n');
}
module.exports = { connectionFailure, formatConnectionError };
