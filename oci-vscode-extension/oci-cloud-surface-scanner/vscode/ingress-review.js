const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const { reportStyle } = require('./report-style');

function sortedKeys(value) {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortedKeys(value[key])]));
}

function reviewRows(draft) {
  return Object.entries(draft.controls).flatMap(([identifier, control]) => {
    const discovery = control.discovery;
    const attachments = [...discovery.attachments].sort();
    const occurrences = new Map();
    return discovery.public_ipv4_rules.map(rule => {
      const digest = createHash('sha256').update(JSON.stringify(sortedKeys([identifier, attachments, rule]))).digest('hex');
      const occurrence = (occurrences.get(digest) ?? 0) + 1;
      occurrences.set(digest, occurrence);
      return { key: `${digest}-${occurrence}`, identifier, rule, attachments,
        name: discovery.name, region: discovery.region, kind: discovery.kind,
        compartment: discovery.compartment, incomplete: discovery.attachment_discovery_incomplete };
    });
  });
}

function removalPolicy(tenancy, rows) {
  const controls = Object.create(null);
  for (const row of rows) {
    const entry = controls[row.identifier] ??= { name: row.name, region: row.region,
      attachments: row.attachments, rules: [] };
    if (JSON.stringify(entry.attachments) !== JSON.stringify(row.attachments)) {
      throw new Error('The list has different attachment snapshots for the same control. Remove stale entries and select the current rules.');
    }
    entry.rules.push(row.rule);
  }
  return { action: 'remove_public_ipv4', tenancy, controls };
}

function renderIngressReview(draft, queued = [], live = false, savedKeys = [], operation = false) {
  const nonce = randomBytes(24).toString('base64');
  const discovery = draft.discovery;
  const data = JSON.stringify({ rows: reviewRows(draft), queued, discovery, live, savedKeys, operation }).replaceAll('<', '\\u003c');
  return fs.readFileSync(path.join(__dirname, 'ingress-review.html'), 'utf8')
    .replaceAll('__NONCE__', nonce)
    .replace('/*__REPORT_CSS__*/', () => reportStyle)
    .replace('/*__MODEL__*/', () => data);
}

if (require.main === module) {
  const [input, output = 'ingress-policies.html'] = process.argv.slice(2);
  if (!input) throw new Error('Usage: node vscode/ingress-review.js DRAFT.json [REPORT.html]');
  const draft = JSON.parse(fs.readFileSync(input, 'utf8'));
  fs.writeFileSync(output, renderIngressReview(draft), { mode: 0o600 });
}

module.exports = { reviewRows, removalPolicy, renderIngressReview };
