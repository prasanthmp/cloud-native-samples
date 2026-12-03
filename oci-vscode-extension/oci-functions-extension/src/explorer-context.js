const path = require('node:path');

function trackFunctionFolders(vscode, context, output) {
  if (!vscode.workspace.findFiles) return;
  let revision = 0, disposed = false;
  const publish = folders => vscode.commands.executeCommand('setContext', 'ociFunctions.functionFolders', folders);
  const refresh = async () => {
    if (disposed) return;
    const current = ++revision;
    try {
      const files = vscode.workspace.isTrusted
        ? await vscode.workspace.findFiles('**/main.py', '**/{build,.venv,venv,node_modules,.git}/**') : [];
      if (disposed || current !== revision) return;
      // Use full URIs, preserving Windows paths, encoding, and remote authorities.
      const folders = [...new Set(files.map(file => file.with({ path: path.posix.dirname(file.path) }).toString()))];
      await publish(folders);
    } catch {
      if (disposed || current !== revision) return;
      await publish([]);
      output?.appendLine('Could not refresh function-folder context menu shortcuts. Use the Functions panel or Command Palette.');
    }
  };
  const schedule = () => { refresh().catch(() => {}); };
  context.subscriptions.push({ dispose() { disposed = true; revision++; } });
  if (vscode.workspace.createFileSystemWatcher) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/main.py');
    context.subscriptions.push(watcher, watcher.onDidCreate(schedule), watcher.onDidDelete(schedule));
  }
  for (const event of ['onDidChangeWorkspaceFolders', 'onDidGrantWorkspaceTrust']) {
    if (vscode.workspace[event]) context.subscriptions.push(vscode.workspace[event](schedule));
  }
  schedule();
}
module.exports = { trackFunctionFolders };
