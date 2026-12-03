// Pure CLI argument builders; every value is passed as a separate spawn argument.
function deployArgs({ functionId, applicationId, name, runtime, memory, handler = 'main.handler' }, source) {
  const location = ['--namespace', source.namespace, '--bucket-name', source.bucketName,
    '--object-name', source.objectName];
  if (functionId) {
    return ['fn', 'function', 'update', 'archive-function', '--function-id', functionId,
      ...location, '--force', '--output', 'json'];
  }
  return ['fn', 'function', 'create', 'archive-function', 'object-storage',
    'fn-update-runtime-config', '--application-id', applicationId, '--display-name', name,
    '--functions-runtime-name', runtime, '--memory-in-mbs', String(memory),
    '--handler', handler, ...location, '--output', 'json'];
}
function uploadArgs(source, archive) {
  return ['os', 'object', 'put', '--namespace-name', source.namespace, '--bucket-name', source.bucketName,
    '--name', source.objectName, '--file', archive, '--content-type', 'application/zip',
    '--no-multipart', '--no-overwrite', '--output', 'json'];
}
function invokeArgs(functionId, payload) {
  return ['fn', 'function', 'invoke', '--function-id', functionId, '--body', payload,
    '--file', '-', '--fn-invoke-type', 'sync', '--read-timeout', '300'];
}
function profileArgs(config) {
  const args = [];
  if (config.get('profile', '')) args.push('--profile', config.get('profile'));
  if (config.get('region', '')) args.push('--region', config.get('region'));
  return args;
}
function supportsArchive(help, updating) {
  // OCI's man-page renderer may emit backspace overstrikes for bold text.
  const plain = help.replace(/.\x08/g, '').replace(/\x1b\[[0-9;]*m/g, '');
  const required = ['--namespace', '--bucket-name', '--object-name',
    ...(updating ? ['--function-id'] : ['--functions-runtime-name', '--handler'])];
  return required.every(option => plain.includes(option));
}
module.exports = { deployArgs, uploadArgs, invokeArgs, profileArgs, supportsArchive };

// Successful OCI list commands may emit no stdout when the list is empty.
function parseListOutput(stdout) {
  const text = stdout.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/^\uFEFF/, '').trim();
  if (!text) return [];
  function items(value) {
    if (Array.isArray(value)) return value;
    if (!value || typeof value !== 'object') throw new Error('Expected a JSON list response.');
    if (Object.hasOwn(value, 'data')) {
      if (value.data === null) return [];
      if (Array.isArray(value.data)) return value.data;
      throw new Error('Expected data to contain a list.');
    }
    const headers = new Set(['etag', 'opc-next-page', 'opc-work-request-id', 'opc-total-items', 'opc-next-cursor']);
    if (Object.keys(value).every(key => headers.has(key))) return [];
    throw new Error('Missing data in OCI list response.');
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch {
    // Some CLI installations print warnings around the JSON envelope. Only
    // accept a complete envelope with an explicit data field in that case.
    const candidates = [];
    for (const match of text.matchAll(/(?:^|\n)[ \t]*(\{)/g)) {
      const start = match.index + match[0].length - 1;
      let depth = 0, quoted = false, escaped = false;
      for (let end = start; end < text.length; end++) {
        const char = text[end];
        if (quoted) {
          if (escaped) escaped = false;
          else if (char === '\\') escaped = true;
          else if (char === '"') quoted = false;
        } else if (char === '"') quoted = true;
        else if (char === '{' || char === '[') depth++;
        else if (char === '}' || char === ']') {
          if (--depth === 0) {
            try {
              const value = JSON.parse(text.slice(start, end + 1));
              if (value && Object.hasOwn(value, 'data')) candidates.push(value);
            } catch { /* Not a complete JSON envelope. */ }
            break;
          }
        }
      }
    }
    if (candidates.length !== 1) throw new Error('OCI CLI returned invalid or ambiguous JSON.');
    parsed = candidates[0];
  }
  return items(parsed);
}
module.exports.parseListOutput = parseListOutput;
