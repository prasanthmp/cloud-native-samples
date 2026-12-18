const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { resolveConnection, ini } = require('./connection');
const { ociExecutable } = require('./runtime');
const { probe, failureReason, recoveryAction } = require('./health');

const INSTALL_URL = 'https://docs.oracle.com/en-us/iaas/Content/API/SDKDocs/cliinstall.htm';

function createCLIConfiguration(vscode, context, { settings, cwd, output, connectionState = () => ({}), executable = ociExecutable, run = probe }) {
  // Leave setup and credential entry to OCI's own interactive wizard.
  const offerCheck = message => {
    Promise.resolve(vscode.window.showInformationMessage(message, 'Check Connection'))
      .then(choice => choice === 'Check Connection' && vscode.commands.executeCommand('ociExposure.checkConnection'))
      .catch(error => vscode.window.showErrorMessage(`Cloud Surface Scanner: ${error.message}`));
  };
  return async (_uri, preferredAction) => {
    const config = settings();
    const connection = await resolveConnection(config);
    let command, installed = true;
    try {
      command = await executable(config.get('cliPath', 'oci'));
      await run(command, ['--version'], { cwd: cwd() });
    } catch (error) {
      installed = failureReason(error) !== 'OCI CLI not found' && Boolean(command);
    }
    let configPresent = true, availableProfiles = {};
    try { availableProfiles = ini(await fs.readFile(connection.configFile, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      configPresent = false;
    }
    const profileNames = Object.keys(availableProfiles).filter(name => name !== 'DEFAULT' || Object.keys(availableProfiles[name]).length > 0);
    const recommended = installed ? recoveryAction(connectionState().reason) : { action: 'install' };
    const choices = [
      installed
        ? { label: 'Set Up OCI CLI', description: 'Run the interactive OCI configuration wizard', action: 'setup' }
        : { label: 'Install OCI CLI', description: 'Open Oracle installation instructions', action: 'install' },
      ...(profileNames.length ? [{ label: 'Select Existing Profile…', description: 'Use a profile and its region for this workspace', action: 'profile' }] : []),
      ...(configPresent ? [{ label: 'Open OCI Configuration', description: connection.configFile, action: 'open' }] : [])
    ];
    const primary = choices.find(item => item.action === recommended.action);
    if (primary) {
      primary.description = `Recommended · ${primary.description}`;
      choices.splice(choices.indexOf(primary), 1);
      choices.unshift(primary);
    }
    const choice = choices.find(item => item.action === preferredAction) || await vscode.window.showQuickPick(choices, { title: 'Setup OCI CLI',
      placeHolder: connectionState().reason || (installed ? 'Choose how to configure OCI' : 'OCI CLI was not found on the extension host') });
    if (!choice) return;
    if (choice.action === 'install') {
      await vscode.env.openExternal(vscode.Uri.parse(INSTALL_URL));
      offerCheck('Install OCI CLI on the extension host, then check the connection. If needed, set ociExposure.cliPath to its executable and reload VS Code.');
    } else if (choice.action === 'setup') {
      const definition = { type: 'oci-cli-setup', setupId: randomUUID() };
      const task = new vscode.Task(definition, vscode.workspace.workspaceFolders?.[0] || vscode.TaskScope.Global,
        'OCI CLI Setup', 'Cloud Surface Scanner', new vscode.ProcessExecution(command, ['setup', 'config'],
          { cwd: cwd(), env: { OCI_CLI_AUTO_PROMPT: 'False' } }), []);
      task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, focus: true,
        panel: vscode.TaskPanelKind.Dedicated, clear: true, close: false, showReuseMessage: false };
      const listener = vscode.tasks.onDidEndTaskProcess(event => {
        if (event.execution.task.definition.setupId !== definition.setupId) return;
        listener.dispose();
        if (event.exitCode === 0) {
          const message = "OCI CLI setup completed.\n\n• Browser sign-in: If sign-in completed successfully, your public API key is already uploaded.\n• Manual setup: Upload the generated public PEM file to your user’s API Keys in OCI Console. Keep the private PEM file on your computer.\n\nOnce the key is uploaded, wait 1–2 minutes, then check the OCI connection.";
          output?.appendLine(message);
          Promise.resolve(vscode.window.showInformationMessage(message, { modal: true }, 'Open OCI Console'))
            .then(choice => choice === 'Open OCI Console' && vscode.env.openExternal(vscode.Uri.parse('https://cloud.oracle.com/')))
            .catch(error => vscode.window.showErrorMessage(`Cloud Surface Scanner: ${error.message}`));
        } else if (event.exitCode !== undefined) {
          vscode.window.showInformationMessage('OCI setup did not complete successfully. Review the wizard output and run Setup OCI CLI again.');
        }
      });
      let ended;
      const finished = new Promise(resolve => {
        ended = vscode.tasks.onDidEndTask(event => {
          if (event.execution.task.definition.setupId === definition.setupId) resolve();
        });
      });
      context.subscriptions.push(listener, ended);
      try {
        await vscode.tasks.executeTask(task);
        void vscode.window.showInformationMessage(`Complete the wizard in the OCI CLI Setup terminal. Use ${connection.configFile} when asked for the config location. Successful browser sign-in uploads the public key for you; manual setup requires uploading the public PEM to OCI. After the key is uploaded, wait 1–2 minutes before testing the connection.`);
        await finished;
      } finally {
        listener.dispose();
        ended.dispose();
      }
    } else if (choice.action === 'open') {
      try {
        const document = await vscode.workspace.openTextDocument(vscode.Uri.file(connection.configFile));
        await vscode.window.showTextDocument(document, { preview: false });
        offerCheck('Save your OCI configuration changes, then check the connection.');
      } catch (error) {
        if (error.code !== 'ENOENT' && !/FileNotFound|not found|does not exist/i.test(error.message)) throw error;
        vscode.window.showInformationMessage(`No OCI configuration file found. Choose ${installed ? 'Set Up OCI CLI' : 'Install OCI CLI'} in Setup OCI CLI to get started.`);
      }
    } else if (choice.action === 'profile') {
      let profiles;
      try { profiles = ini(await fs.readFile(connection.configFile, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; profiles = {}; }
      const names = Object.keys(profiles).filter(name => name !== 'DEFAULT' || Object.keys(profiles[name]).length > 0);
      if (!names.length) {
        vscode.window.showInformationMessage(`No OCI profiles found. Choose ${installed ? 'Set Up OCI CLI' : 'Install OCI CLI'} in Setup OCI CLI to get started.`);
        return;
      }
      const selected = await vscode.window.showQuickPick(names.map(name => ({ label: name,
        description: profiles[name].region || profiles.DEFAULT?.region || 'Region not configured' })),
      { title: 'Select OCI CLI Profile', placeHolder: 'Use this profile and its region for the workspace default connection' });
      if (!selected) return;
      const target = vscode.workspace.workspaceFolders?.length ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
      await config.update('profile', selected.label, target);
      await config.update('region', '', target);
      await config.update('auth', profiles[selected.label].security_token_file ? 'security_token' : 'api_key', target);
      return () => vscode.commands.executeCommand('ociExposure.connect');
    }
  };
}
module.exports = { createCLIConfiguration };
