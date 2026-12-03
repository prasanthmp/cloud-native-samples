const fs = require('node:fs');
const path = require('node:path');
for (const name of ['create-function.sh', 'generatezip.sh', 'basic-auth-template.py']) {
  fs.copyFileSync(path.join(__dirname, '..', name), path.join(__dirname, 'scripts', name));
}

fs.cpSync(path.join(__dirname, '..', 'templates'),
  path.join(__dirname, 'scripts', 'templates'), { recursive: true });

// Shared code templates serve CLI users too. Bundle the extension's own guides.
for (const template of ['default', 'basic-auth-template', 'auth-db-template']) {
  fs.mkdirSync(path.join(__dirname, 'scripts', 'templates', template), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'docs', 'templates', template, 'README.txt'),
    path.join(__dirname, 'scripts', 'templates', template, 'README.txt'));
}

// Adapt the standalone helper's VS Code command hint to the bundled manifest.
const buildCommand = require('./package.json').contributes.commands.find(command => command.command === 'ociFunctions.generateZip');
const buildTitle = `${buildCommand.category}: ${buildCommand.title}`;
const createScript = path.join(__dirname, 'scripts', 'create-function.sh');
fs.writeFileSync(createScript, fs.readFileSync(createScript, 'utf8').replace('OCI Code-only Functions: Build ZIP', buildTitle));

// The extension owns its Python starters so optional logging survives asset sync.
fs.copyFileSync(path.join(__dirname, 'templates', 'default', 'main.py'),
  path.join(__dirname, 'scripts', 'templates', 'default', 'main.py'));
fs.copyFileSync(path.join(__dirname, 'templates', 'basic-auth-template', 'main.py'),
  path.join(__dirname, 'scripts', 'basic-auth-template.py'));

// The database authorizer and its supporting files are extension-owned.
for (const file of ['main.py', 'requirements.txt', 'test-request.json']) {
  fs.copyFileSync(path.join(__dirname, 'templates', 'auth-db-template', file),
    path.join(__dirname, 'scripts', 'templates', 'auth-db-template', file));
}
