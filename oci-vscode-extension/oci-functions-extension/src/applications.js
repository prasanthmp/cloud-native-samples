const path = require('node:path');

function applicationArgs({ compartmentId, name, subnetIds, shape }) {
  return ['fn', 'application', 'create', '--compartment-id', compartmentId,
    '--display-name', name, '--subnet-ids', JSON.stringify(subnetIds), '--shape', shape, '--output', 'json'];
}
function dataFrom(response, label) {
  let data;
  try { data = JSON.parse(response).data; } catch { /* Use a safe error below. */ }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`OCI CLI did not return ${label} details.`);
  return data;
}
async function waitForApplication(id, { read, initial, timeoutMs = 300000, intervalMs = 2000,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now }) {
  const deadline = now() + timeoutMs;
  let data = initial;
  while (now() < deadline) {
    if (!data) data = await read(id);
    if (data.id !== id) throw new Error('OCI returned a different application identifier.');
    if (data['lifecycle-state'] === 'ACTIVE') return data;
    if (!['CREATING', 'UPDATING', 'FAILED', 'DELETING', 'DELETED', 'INACTIVE'].includes(data['lifecycle-state'])) throw new Error('OCI did not return a valid application lifecycle state.');
    if (['FAILED', 'DELETING', 'DELETED', 'INACTIVE'].includes(data['lifecycle-state'])) {
      throw new Error(`Application ${id} is ${data['lifecycle-state']}; function deployment did not start.`);
    }
    await sleep(intervalMs);
    data = undefined;
  }
  throw new Error(`Timed out waiting for application ${id} to become ACTIVE. It was retained; select it again to retry.`);
}

async function createApplication({ vscode, target, compartmentId, applications, config, connection,
  list, cli, input, output, onCreated, timeoutMs = 300000 }) {
  const validateId = type => value => value.trim().startsWith(`ocid1.${type}.`) ? undefined : `Enter a ${type} OCID.`;
  const name = await input('New application name', `${path.basename(target)}-app`, value => {
    const text = value.trim();
    if (!text || text.length > 255) return 'Enter an application name between 1 and 255 characters.';
    if (applications.some(app => app['display-name'] === text && app['lifecycle-state'] !== 'DELETED')) return 'An application with this name already exists. Select it from the application picker, or choose another name.';
  });
  if (!name) return;
  const compartment = async (defaultId, title, defaultLabel) => {
    const choice = await vscode.window.showQuickPick([
      { label: defaultLabel, description: defaultId, id: defaultId },
      { label: 'Choose another compartment…', change: true }
    ], { title });
    if (!choice) return;
    if (choice.id) return choice.id;
    let values = [];
    try { values = await list(['iam', 'compartment', 'list', '--compartment-id-in-subtree', 'true', '--access-level', 'ACCESSIBLE'], 'Listing network compartments'); }
    catch { output.appendLine('Could not list network compartments; enter an existing compartment OCID.'); }
    const selected = await vscode.window.showQuickPick([
      ...values.filter(item => item.id && item['lifecycle-state'] === 'ACTIVE').map(item => ({ label: item.name || item.id, description: item.id, id: item.id })),
      { label: 'Enter compartment OCID…', manual: true }
    ], { title: `${title}: choose compartment`, matchOnDescription: true });
    if (!selected) return;
    return selected.manual ? input('Existing network compartment OCID', defaultId, value =>
      /^ocid1\.(compartment|tenancy)\./.test(value.trim()) ? undefined : 'Enter a compartment or tenancy OCID.') : selected.id;
  };
  const vcnCompartmentId = await compartment(compartmentId, 'VCN compartment', 'Use application compartment');
  if (!vcnCompartmentId) return;
  let vcns = [];
  try { vcns = await list(['network', 'vcn', 'list', '--compartment-id', vcnCompartmentId], 'Listing existing VCNs'); }
  catch { output.appendLine('Could not list VCNs; you can enter an existing VCN OCID.'); }
  const vcnChoices = vcns.filter(item => item.id && item['lifecycle-state'] === 'AVAILABLE')
    .map(item => ({ label: item['display-name'] || item.id, description: item.id, id: item.id }));
  const chosenVcn = await vscode.window.showQuickPick([
    ...vcnChoices, { label: 'Enter existing VCN OCID…', manual: true },
    ...(!vcnChoices.length ? [{ label: 'Open OCI Console', console: true }] : [])
  ], { title: 'Select existing VCN', placeHolder: vcnChoices.length ? 'Choose an existing network' : 'No VCNs listed. Enter an existing VCN OCID or open OCI Console.', matchOnDescription: true });
  if (!chosenVcn) return;
  if (chosenVcn.console) { await vscode.env.openExternal(vscode.Uri.parse('https://cloud.oracle.com/')); return; }
  const vcnId = chosenVcn.manual ? await input('Existing VCN OCID', '', validateId('vcn')) : chosenVcn.id;
  if (!vcnId) return;
  const vcn = dataFrom(await cli(['network', 'vcn', 'get', '--vcn-id', vcnId, '--output', 'json'], 'Validating existing VCN'), 'VCN');
  if (vcn.id !== vcnId || vcn['lifecycle-state'] !== 'AVAILABLE') throw new Error('The selected VCN is not available in this connection and region.');
  const subnetCompartmentId = await compartment(vcn['compartment-id'] || vcnCompartmentId, 'Subnet compartment', 'Use VCN compartment');
  if (!subnetCompartmentId) return;
  let subnets = [];
  try { subnets = await list(['network', 'subnet', 'list', '--compartment-id', subnetCompartmentId, '--vcn-id', vcnId], 'Listing existing subnets'); }
  catch { output.appendLine('Could not list subnets; you can enter existing subnet OCIDs.'); }
  const candidates = subnets.filter(item => item.id && item['lifecycle-state'] === 'AVAILABLE' && item['vcn-id'] === vcnId)
    .map(item => ({ label: item['display-name'] || item.id,
      description: `${item['prohibit-public-ip-on-vnic'] ? 'Private' : 'Public'} · ${item['availability-domain'] || 'Regional'}`,
      detail: item.id, id: item.id }));
  const selectedSubnets = await vscode.window.showQuickPick([
    ...candidates, { label: 'Enter existing subnet OCIDs…', manual: true },
    ...(!candidates.length ? [{ label: 'Open OCI Console', console: true }] : [])
  ], { title: 'Select existing subnets', canPickMany: true, placeHolder: 'Select 1–3 subnets in the existing VCN; networking must already be configured.', matchOnDetail: true });
  if (!selectedSubnets?.length) return;
  if (selectedSubnets.some(item => item.console)) { await vscode.env.openExternal(vscode.Uri.parse('https://cloud.oracle.com/')); return; }
  let subnetIds = selectedSubnets.filter(item => item.id).map(item => item.id);
  if (selectedSubnets.some(item => item.manual)) {
    const value = await input('Existing subnet OCIDs (comma-separated, maximum 3)', '', text => {
      const ids = text.split(',').map(id => id.trim());
      return ids.length >= 1 && ids.length <= 3 && ids.every(id => id.startsWith('ocid1.subnet.')) ? undefined : 'Enter 1–3 existing subnet OCIDs, separated by commas.';
    });
    if (!value) return;
    subnetIds.push(...value.split(',').map(id => id.trim()));
  }
  subnetIds = [...new Set(subnetIds)];
  if (!subnetIds.length || subnetIds.length > 3) throw new Error('Select between 1 and 3 existing subnets.');
  for (const id of subnetIds) {
    const subnet = dataFrom(await cli(['network', 'subnet', 'get', '--subnet-id', id, '--output', 'json'], 'Validating existing subnet'), 'subnet');
    if (subnet.id !== id || subnet['vcn-id'] !== vcnId || subnet['lifecycle-state'] !== 'AVAILABLE') throw new Error('Each subnet must be available and belong to the selected VCN in this region.');
  }
  const platform = config.get('pipPlatform', 'manylinux2014_x86_64');
  const shapes = [
    { label: 'x86', shape: 'GENERIC_X86', pipPlatform: /x86_64$/.test(platform) ? platform : 'manylinux2014_x86_64' },
    { label: 'Arm', shape: 'GENERIC_ARM', pipPlatform: /aarch64$/.test(platform) ? platform : 'manylinux2014_aarch64' }
  ];
  if (/aarch64$/.test(platform)) shapes.reverse();
  const architecture = await vscode.window.showQuickPick(shapes.map(item => ({ ...item,
    description: item.pipPlatform === platform ? 'Matches current packaging setting' : `Dependencies: ${item.pipPlatform}` })),
  { title: 'Application architecture', placeHolder: 'The dependency platform is saved only for this function folder' });
  if (!architecture) return;
  const review = [`Create OCI Functions application “${name}”?`, `Application compartment: ${compartmentId}`,
    `Profile: ${connection.profile}; region: ${connection.region}`, `VCN: ${vcn['display-name'] || vcnId} (${vcnId})`,
    `Subnets: ${subnetIds.join(', ')}`, `Architecture: ${architecture.label}`,
    `Dependency platform for this function folder: ${architecture.pipPlatform}`,
    'Existing networking is reused. No VCNs, subnets, routes, gateways, or IAM policies will be created or changed.'].join('\n');
  if (await vscode.window.showInformationMessage(review, { modal: true }, 'Create Application') !== 'Create Application') return;
  let data;
  try { data = dataFrom(await cli(applicationArgs({ compartmentId, name, subnetIds, shape: architecture.shape }), 'Creating OCI Functions application'), 'application'); }
  catch (error) { throw new Error(`${error.message} Application creation could not be confirmed. Check the application list in OCI before trying again.`); }
  if (typeof data.id !== 'string' || !data.id.startsWith('ocid1.fnapp.')) throw new Error('OCI did not return a valid application OCID. Check OCI before trying again.');
  const application = { compartmentId, applicationId: data.id, applicationName: data['display-name'] || name,
    pipPlatform: architecture.pipPlatform, shape: architecture.shape };
  output.appendLine(`Application created: ${application.applicationName} (${application.applicationId}). It will be retained if deployment is canceled or fails.`);
  try { await onCreated(application); }
  catch { throw new Error(`Application ${application.applicationId} was created, but its selection could not be saved. Reuse it from the application picker; do not create a duplicate.`); }
  await waitForApplication(data.id, { initial: data, timeoutMs,
    read: async id => dataFrom(await cli(['fn', 'application', 'get', '--application-id', id, '--output', 'json'], 'Waiting for application readiness'), 'application') });
  return application;
}
module.exports = { createApplication, waitForApplication, applicationArgs, dataFrom };
