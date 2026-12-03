const fs = require('node:fs/promises');
const path = require('node:path');
const DEFAULT_REQUEST_FILE = 'test data.json';
const LEGACY_REQUEST_FILE = 'test-request.json';
async function requestPath(target) {
  for (const name of [DEFAULT_REQUEST_FILE, LEGACY_REQUEST_FILE]) {
    const file = path.join(target, name);
    try { await fs.access(file); return file; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return path.join(target, DEFAULT_REQUEST_FILE);
}
module.exports = { requestPath, DEFAULT_REQUEST_FILE, LEGACY_REQUEST_FILE };
