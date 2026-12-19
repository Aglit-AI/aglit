'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

// Keep the Windows-only transport in its original npm files. A minified copy
// loses the package boundary needed to verify the public protocol identifiers.
// Resolve each dependency from its parent (bcrypt-pbkdf uses tweetnacl 0.14).
function windowsSshFiles() {
  const files = [];
  function add(parent, name, version, code) {
    const source = fs.realpathSync(parent.resolve(name + '/package.json'));
    const manifest = JSON.parse(fs.readFileSync(source, 'utf8'));
    if (manifest.name !== name || manifest.version !== version) {
      throw Error('Review the packaged Windows SSH dependency ' + name + ' before updating it');
    }
    const to = name === 'ssh2' ? 'node_modules/ssh2' : 'node_modules/ssh2/node_modules/' + name;
    files.push({ from: path.dirname(source), to, filter: ['package.json', 'LICENSE', code] });
    return createRequire(source);
  }
  const ssh = add(require, 'ssh2', '1.17.0', 'lib/**/*.js');
  const asn = add(ssh, 'asn1', '0.2.6', 'lib/**/*.js');
  add(asn, 'safer-buffer', '2.1.2', 'safer.js');
  const bcrypt = add(ssh, 'bcrypt-pbkdf', '1.0.2', 'index.js');
  add(bcrypt, 'tweetnacl', '0.14.5', 'nacl-fast.js');
  return files;
}

// Electron Builder matches asarUnpack against the input beneath the app
// directory. Hoisted packages outside that directory cannot match directly.
function addWindowsSshRuntime(config, appDir) {
  const cache = path.join(appDir, '.cache');
  fs.mkdirSync(cache, { recursive: true });
  const stage = fs.mkdtempSync(path.join(cache, 'windows-ssh-runtime-'));
  process.once('exit', () => fs.rmSync(stage, { recursive: true, force: true }));
  for (const { from, to, filter } of windowsSshFiles()) {
    const folder = path.join(stage, path.basename(to));
    for (const item of filter) {
      const source = path.join(from, item === 'lib/**/*.js' ? 'lib' : item);
      fs.cpSync(source, path.join(folder, path.basename(source)), {
        recursive: true,
        filter(file) {
          const stat = fs.lstatSync(file);
          if (stat.isSymbolicLink()) throw Error('Unexpected link in Windows SSH runtime');
          return stat.isDirectory() || file === source || file.endsWith('.js');
        },
      });
    }
    config.files.push({ from: folder, to, filter });
  }
  config.asarUnpack.push('.cache/' + path.basename(stage) + '/**');
}

// Require the runtime to resolve from the installed package, even when the
// builder has a working checkout and a second version of the same dependency.
function verifyWindowsSshFiles(unpacked) {
  const root = fs.realpathSync(unpacked);
  const main = createRequire(path.join(root, 'dist-electron/desktop-app/electron/main.js'));
  for (const { from, to } of windowsSshFiles()) {
    const name = path.basename(to);
    const base = name === 'ssh2' ? main : createRequire(main.resolve('ssh2'));
    const manifest = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8'));
    const expected = path.join(root, to, manifest.main);
    if (fs.realpathSync(base.resolve(name)) !== expected) {
      throw Error('Packaged Windows SSH dependency outside its runtime: ' + name);
    }
  }
}

module.exports = { addWindowsSshRuntime, verifyWindowsSshFiles };
