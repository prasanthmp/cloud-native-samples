const fs = require('node:fs/promises');
const path = require('node:path');
const { DEFAULT_REQUEST_FILE } = require('./request');

function validateName(name) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name)) return 'Use letters, numbers, hyphens, or underscores; start with a letter or number.';
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(name)) return 'Choose a name that is not reserved by Windows.';
}

async function scaffold(target, template, scripts) {
  // mkdir without recursive prevents overwriting an existing directory or symlink.
  try { await fs.mkdir(target); }
  catch (error) {
    if (error.code === 'EEXIST') {
      const conflict = new Error(`Refusing to overwrite existing path: ${target}`);
      conflict.code = 'EEXIST';
      throw conflict;
    }
    throw error;
  }
  try {
    await fs.mkdir(path.join(target, 'build/archive/function'), { recursive: true });
    await fs.mkdir(path.join(target, 'build/archive/python'), { recursive: true });
    await fs.copyFile(path.join(scripts, template === 'basic-authorizer' ? 'basic-auth-template.py' : `templates/${template === 'auth-db-template' ? 'auth-db-template' : 'default'}/main.py`), path.join(target, 'main.py'));
    const templateDirectory = template === 'basic-authorizer' ? 'basic-auth-template' : template === 'auth-db-template' ? 'auth-db-template' : 'default';
    const instructions = await fs.readFile(path.join(scripts, 'templates', templateDirectory, 'README.txt'), 'utf8');
    if (template === 'basic-authorizer' || template === 'auth-db-template') {
      for (const file of ['requirements.txt', 'test-request.json']) {
        await fs.copyFile(path.join(scripts, 'templates', templateDirectory, file), path.join(target, file));
      }
    }
    if (template === 'default') {
      await fs.writeFile(path.join(target, DEFAULT_REQUEST_FILE), JSON.stringify({ name: 'Oracle cloud' }, null, 2) + '\n');
    }
    await fs.writeFile(path.join(target, 'README.txt'), instructions);
  } catch (error) {
    await fs.rm(target, { recursive: true, force: true });
    throw error;
  }
}
module.exports = { scaffold, validateName };
