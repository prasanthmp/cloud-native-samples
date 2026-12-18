const { randomBytes } = require('node:crypto');
const { reportStyle } = require('./report-style');

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

function renderBulkIngressReview(review, { title, restoring, count, blocked, canProceed, status }) {
  const nonce = randomBytes(24).toString('base64');
  const action = restoring ? 'restore' : 'remove';
  const reviewLabel = restoring
    ? (count ? 'Confirm review and restore' : 'Confirm review and close recovery')
    : 'Review complete';
  const controls = Object.entries(review.controls);
  const sections = controls.map(([id, control]) => `
    <section class="card report-card">
      <header>
        <h2>${escapeHtml(control.name || id)}</h2>
        <p class="muted">${escapeHtml(control.kind)} · ${escapeHtml(control.region)}</p>
        <code>${escapeHtml(id)}</code>
      </header>
      <h3>Attachments (${control.attachments.length})</h3>
      <pre>${escapeHtml(control.attachments.join('\n') || 'None')}</pre>
      ${control.blocked ? `<p class="banner"><strong>Restore blocked.</strong> ${escapeHtml(control.blocked)}</p>` : ''}
      <h3>Rules to ${action} (${control.rules.length})</h3>
      <pre>${escapeHtml(control.rules.length ? JSON.stringify(control.rules, null, 2) : 'None')}</pre>
    </section>`).join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
  <title>${escapeHtml(title)}</title>
  <style nonce="${nonce}">${reportStyle}</style>
</head>
<body>
  <header><div class="wrap hero"><div>
    <h1>${escapeHtml(title)}</h1>
    <p>${count} ${count === 1 ? 'rule' : 'rules'} to ${action} · ${controls.length} network ${controls.length === 1 ? 'control' : 'controls'}${blocked ? ` · ${blocked} blocked` : ''}</p>
  </div></div></header>
  <main class="wrap bulk-review">
    ${status ? `<div class="banner restore-status${status.completed ? ' restore-completed' : ''}" role="status">
      ${status.running ? '<span class="report-spinner" aria-hidden="true"></span>' : ''}
      <strong>${escapeHtml(status.message)}</strong>
    </div>` : ''}
    ${canProceed ? `<aside class="banner review-banner" aria-label="Review instructions">
      <p>Review the details below, then scroll to the end and click <strong>${reviewLabel}</strong>.</p>
      <a href="#review-actions">Jump to the end ↓</a>
    </aside>` : ''}
    <div class="overview">
      <span><strong>Saved ingress file</strong> <code>${escapeHtml(review.file)}</code></span>
      <details><summary>Tenancy</summary><code>${escapeHtml(review.tenancy)}</code></details>
    </div>
    ${sections}
    ${canProceed ? `<footer id="review-actions" class="card report-card review-actions" tabindex="-1">
      <div><h2>Finish reviewing</h2><p>Continue to the VS Code confirmation dialog.</p></div>
      <button id="review-complete" class="primary" type="button">${restoring ? '<span class="report-spinner" aria-hidden="true" hidden></span>' : ''}<span id="review-label">${reviewLabel}</span></button>
    </footer>` : ''}
  </main>
  ${canProceed ? `<script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const button = document.getElementById('review-complete');
    function showSubmitted() {
      button.disabled = true;
      document.getElementById('review-label').textContent = 'Review submitted';
      const spinner = button.querySelector('.report-spinner');
      if (spinner) spinner.hidden = false;
    }
    if (vscode.getState()?.submitted) showSubmitted();
    button.addEventListener('click', () => {
      vscode.setState({ submitted: true });
      showSubmitted();
      vscode.postMessage({ type: 'reviewComplete' });
    });
  </script>` : ''}
</body>
</html>`;
}

module.exports = { renderBulkIngressReview };
