const { randomBytes } = require('node:crypto');
const { formatLocalTime } = require('./time');

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);
function formatResponse(value) {
  try { JSON.parse(value); } catch { return value || '(Empty response)'; }
  // Format tokens without converting numbers, preserving large integer precision.
  let result = '', depth = 0, quoted = false, escaped = false, previous = '';
  const newline = () => '\n' + '  '.repeat(Math.min(depth, 40));
  const text = value.trim();
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      result += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      previous = char;
      continue;
    }
    if (/\s/.test(char)) continue;
    if (char === '"') { quoted = true; result += char; }
    else if (char === '{' || char === '[') {
      result += char; depth++;
      const next = text.slice(index + 1).match(/\S/)?.[0];
      if (next !== '}' && next !== ']') result += newline();
    } else if (char === '}' || char === ']') {
      depth--;
      if (previous !== '{' && previous !== '[') result += newline();
      result += char;
    } else if (char === ',') result += ',' + newline();
    else if (char === ':') result += ': ';
    else result += char;
    previous = char;
  }
  return result;
}

function resultHtml(result, nonce) {
  const response = formatResponse(result.response);
  const limit = 200000;
  const detail = [
    ['Function', result.name || result.functionId], ['Function ID', result.functionId],
    ['Profile', result.connection?.profile || 'CLI default'], ['Region', result.connection?.region || 'CLI default'],
    ['Completed', formatLocalTime(result.completedAt)], ['Duration', `${result.durationMs} ms`]
  ].map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd${label === 'Completed' ? ` data-local-time="${escapeHtml(result.completedAt)}"` : ''}>${escapeHtml(value)}</dd>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<title>Test Results</title><style nonce="${nonce}">
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background);padding:24px;max-width:1100px;margin:auto}
h1{font-size:24px;margin-bottom:8px} .status{font-weight:600;color:var(--vscode-testing-iconPassed)}
.failed{color:var(--vscode-testing-iconFailed)} dl{display:grid;grid-template-columns:110px 1fr;gap:8px 16px;padding:20px 0}dt{color:var(--vscode-descriptionForeground)}dd{margin:0;overflow-wrap:anywhere}
.actions{display:flex;gap:8px;flex-wrap:wrap}button{font:inherit;padding:8px 14px;border:1px solid var(--vscode-button-border,transparent);background:var(--vscode-button-background);color:var(--vscode-button-foreground);cursor:pointer}button:hover{background:var(--vscode-button-hoverBackground)}button:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--vscode-textCodeBlock-background);padding:16px;border:1px solid var(--vscode-panel-border);font-family:var(--vscode-editor-font-family,monospace)}p{line-height:1.5}#notice{min-height:1.5em}
</style></head><body><h1>Test Results</h1>
<p class="status ${result.success ? '' : 'failed'}" role="status">${result.success ? 'Invocation completed' : 'Invocation failed'}</p>
<p>${result.success ? 'The invocation command completed. Review the response to verify the function’s behavior.' : 'The invocation command failed. Check the details below or view the function logs.'}</p>
<dl>${detail}</dl><div class="actions"><button data-action="copy">Copy Response</button><button data-action="rerun">Invoke Again</button><button data-action="logs">View Function Logs</button></div>
<p id="notice" role="status"></p><h2>${result.success ? 'Response' : 'Error details'}</h2>
${response.length > limit ? '<p>Preview shortened. Copy Response includes the full response.</p>' : ''}
<pre>${escapeHtml(response.slice(0, limit))}</pre>
<script nonce="${nonce}">const vscode=acquireVsCodeApi();
// Format in the UI as well, so remote workspaces use the viewer's local time here.
const localTime=new Intl.DateTimeFormat(undefined,{year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit',timeZoneName:'short'});
document.querySelectorAll('[data-local-time]').forEach(element=>{const date=new Date(element.dataset.localTime);if(Number.isFinite(date.getTime()))element.textContent=localTime.format(date);});
document.querySelectorAll('button[data-action]').forEach(button=>button.addEventListener('click',()=>vscode.postMessage({action:button.dataset.action})));window.addEventListener('message',event=>{if(event.data?.type==='copied')document.getElementById('notice').textContent='Response copied.';});</script></body></html>`;
}
function createResultsView(vscode, context, runAction) {
  // Responses are held only by open webviews, never persisted in workspace state.
  const panels = new Map();
  context.subscriptions.push({ dispose() { for (const panel of panels.values()) panel.dispose(); panels.clear(); } });
  return {
    show(target, result) {
      let panel = panels.get(target);
      if (!panel) {
        panel = vscode.window.createWebviewPanel('ociFunctions.testResults', 'Test Results', vscode.ViewColumn.Beside,
          { enableScripts: true, localResourceRoots: [] });
        panels.set(target, panel);
        panel.onDidDispose(() => { panel.resultListener?.dispose(); panels.delete(target); });
      }
      // Replace the message listener as well as the content when reusing a tab.
      panel.resultListener?.dispose();
      panel.resultListener = panel.webview.onDidReceiveMessage(async message => {
        if (!message || !['copy', 'rerun', 'logs'].includes(message.action)) return;
        try {
          if (message.action === 'copy') {
            await vscode.env.clipboard.writeText(result.response || '');
            await panel.webview.postMessage({ type: 'copied' });
          } else await runAction(message.action, target, result);
        } catch (error) { vscode.window.showErrorMessage(`OCI Functions Toolkit: ${error.message}`); }
      });
      panel.webview.html = resultHtml(result, randomBytes(18).toString('hex'));
      panel.reveal(undefined, true);
    }
  };
}
module.exports = { createResultsView, resultHtml, formatResponse };
