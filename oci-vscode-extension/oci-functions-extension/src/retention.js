const RULE_NAME = 'oci-code-only-functions-zip-cleanup';
const PREFIX = 'oci-functions/';

function validDays(value) {
  return /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value));
}

// OCI CLI output uses kebab-case; complex input uses the API's camelCase keys.
function camelKeys(value) {
  if (Array.isArray(value)) return value.map(camelKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), camelKeys(item)]));
}

function readPolicy(response) {
  let policy;
  try { policy = JSON.parse(response); } catch { /* Validate below. */ }
  if (!Array.isArray(policy?.data?.items) || typeof policy.etag !== 'string' || !policy.etag.trim()) {
    throw new Error('OCI CLI returned an invalid lifecycle policy or no ETag. ZIP retention was not changed.');
  }
  const rules = camelKeys(policy.data.items);
  if (rules.some(rule => !rule || typeof rule.name !== 'string' || !rule.name || typeof rule.action !== 'string' || typeof rule.isEnabled !== 'boolean')
    || new Set(rules.map(rule => rule.name)).size !== rules.length) {
    throw new Error('OCI CLI returned invalid lifecycle rules. ZIP retention was not changed.');
  }
  return { rules, etag: policy.etag };
}

function retentionRules(rules, days) {
  if (days !== 0 && !validDays(days)) throw new Error('Enter a positive whole number of days.');
  const existing = rules.find(rule => rule.name === RULE_NAME);
  if (days === 0) {
    if (!existing || !existing.isEnabled) return undefined;
    return rules.map(rule => rule.name === RULE_NAME ? { ...rule, isEnabled: false } : rule);
  }
  const rule = { name: RULE_NAME, action: 'DELETE', target: 'objects', isEnabled: true,
    timeAmount: Number(days), timeUnit: 'DAYS', objectNameFilter: { inclusionPrefixes: [PREFIX] } };
  return [...rules.filter(item => item.name !== RULE_NAME), rule];
}

module.exports = { RULE_NAME, PREFIX, validDays, readPolicy, retentionRules };
