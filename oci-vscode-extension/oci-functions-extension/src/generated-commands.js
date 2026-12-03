const path = require('node:path');
const { deployArgs, invokeArgs } = require('./oci');

// Quote for Cloud Shell Bash, regardless of the OS hosting VS Code. ANSI-C
// quoting preserves formatted JSON as one physical line without changing numbers.
function cloudShellQuote(value) {
  const text = String(value);
  if (/^[A-Za-z0-9_./:@=-]+$/.test(text)) return text;
  if (/[\r\n\t]/.test(text)) {
    return "$'" + text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
      .replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t') + "'";
  }
  return "'" + text.replace(/'/g, "'\"'\"'") + "'";
}

function generateCommand({ kind, target, state = {}, connection = {}, payload = '{}' }) {
  const selected = kind === 'test' ? state.testTarget || state : state;
  const region = selected.connection?.region || connection.region || 'REPLACE_REGION';
  let args;
  if (kind === 'deploy') {
    args = deployArgs({ functionId: state.functionId,
      applicationId: state.applicationId || 'REPLACE_APPLICATION_OCID',
      name: state.name || path.basename(target), runtime: state.defaults?.runtime || 'python312.ol9',
      memory: state.defaults?.memory || '256', handler: state.defaults?.handler || 'main.handler'
    }, {
      namespace: state.storage?.namespace || 'REPLACE_NAMESPACE',
      bucketName: state.storage?.bucketName || 'ocifunctions',
      objectName: state.storage?.objectName || 'REPLACE_UPLOADED_ZIP_OBJECT_NAME'
    });
  } else if (kind === 'test') {
    try { JSON.parse(payload); } catch { throw new Error('Test payload is invalid JSON. Use Edit Test Payload to correct it.'); }
    if (Buffer.byteLength(payload, 'utf8') > 6 * 1024 * 1024) throw new Error('Test request exceeds the OCI 6 MB request limit.');
    args = invokeArgs(selected.functionId || 'REPLACE_FUNCTION_OCID', payload);
  } else throw new Error('Unknown command type.');
  // Cloud Shell supplies its own executable, profile, config, and authentication.
  return ['oci', ...args, '--region', region].map(cloudShellQuote).join(' ');
}
module.exports = { generateCommand, cloudShellQuote };
