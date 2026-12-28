'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const pin = require('./codex-computer-use-release.json');
const requirement = '=identifier "com.openai.sky.CUAService" and anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2"';
const relative = 'codex-computer-use/Codex Computer Use.app';
const pinnedCache = path.join(os.homedir(), '.aglit-ai', 'pipeline', 'codex-helper-releases', pin.bundleSha256);

function digest(bundle) {
  const root = fs.realpathSync(bundle), hash = crypto.createHash('sha256');
  if (root !== path.resolve(bundle) || !fs.lstatSync(root).isDirectory()) throw Error('Canonical Codex helper bundle required');
  function visit(directory) {
    for (const name of fs.readdirSync(directory).sort()) {
      const file = path.join(directory, name), stat = fs.lstatSync(file);
      const entry = path.relative(root, file).split(path.sep).join('/');
      if (stat.isSymbolicLink()) {
        const resolved = fs.realpathSync(file);
        if (resolved !== root && !resolved.startsWith(root + path.sep)) throw Error('Codex helper link escapes bundle');
        hash.update(JSON.stringify(['link', entry, fs.readlinkSync(file)]) + '\n');
      } else if (stat.isDirectory()) {
        hash.update(JSON.stringify(['directory', entry, stat.mode & 0o777]) + '\n');
        visit(file);
      } else if (stat.isFile() && stat.nlink === 1) {
        const bytes = fs.readFileSync(file);
        hash.update(JSON.stringify(['file', entry, stat.mode & 0o777, bytes.length,
          crypto.createHash('sha256').update(bytes).digest('hex')]) + '\n');
      } else throw Error('Unexpected Codex helper bundle entry');
    }
  }
  visit(root); return hash.digest('hex');
}
function inspect(bundle, { signatureTimeoutMs = 30000 } = {}) {
  if (process.platform !== 'darwin') throw Error('Native macOS helper inspection required');
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R', requirement, bundle], {stdio:'pipe', timeout:signatureTimeoutMs});
  const version = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(bundle, 'Contents/Info.plist')], {encoding:'utf8', timeout:5000}).trim();
  const sha256 = digest(bundle);
  if (version !== pin.version || sha256 !== pin.bundleSha256) throw Error('Codex helper differs from pinned release');
  return {version, sha256};
}
function stage(bundle, resources) {
  const expected = inspect(bundle), destination = path.join(resources, relative);
  if (fs.existsSync(destination)) throw Error('Codex helper destination already exists; preserved');
  fs.mkdirSync(path.dirname(destination), {recursive:true});
  fs.cpSync(bundle, destination, {recursive:true, dereference:false, verbatimSymlinks:true, preserveTimestamps:true, errorOnExist:true, force:false});
  // cpSync creates directories subject to the runner's umask. The pinned
  // digest includes their modes. Restore real files and directories in this new copy.
  function restoreModes(from, to) {
    if (!fs.lstatSync(to).isDirectory()) throw Error('Expected copied Codex helper directory');
    for (const entry of fs.readdirSync(from, {withFileTypes:true})) {
      const source = path.join(from, entry.name), copy = path.join(to, entry.name);
      if (entry.isDirectory()) restoreModes(source, copy);
      if (entry.isFile()) {
        const stat = fs.lstatSync(copy);
        if (!stat.isFile() || stat.nlink !== 1) throw Error('Expected copied Codex helper file');
        fs.chmodSync(copy, fs.lstatSync(source).mode & 0o777);
      }
    }
    fs.chmodSync(to, fs.lstatSync(from).mode & 0o777);
  }
  restoreModes(bundle, destination);
  const copied = inspect(destination);
  if (inspect(bundle).sha256 !== expected.sha256 || copied.sha256 !== expected.sha256) throw Error('Codex helper changed during copy');
  return {destination, ...copied};
}
function configure(config, packageDirectory) {
  if (process.platform !== 'darwin') return;
  const cached = path.join(pinnedCache, relative);
  const source = process.env.AGLIT_CODEX_COMPUTER_USE_BUNDLE || (fs.existsSync(cached)
    ? cached : path.join(os.homedir(), '.codex/computer-use/Codex Computer Use.app'));
  const hook = value => {
    if (value === undefined) return async () => {};
    const loaded = typeof value === 'function' ? value : require(path.resolve(packageDirectory, value));
    const callable = typeof loaded === 'function' ? loaded : loaded.default;
    if (typeof callable !== 'function') throw Error('Callable Desktop packaging hook required');
    return callable;
  };
  const before = hook(config.beforePack), after = hook(config.afterPack), signed = hook(config.afterSign);
  const resources = context => path.join(context.appOutDir, context.packager.appInfo.productFilename + '.app', 'Contents/Resources');
  config.beforePack = async context => { inspect(source); await before(context); inspect(source); };
  config.afterPack = async context => { await after(context); stage(source, resources(context)); };
  config.afterSign = async context => { await signed(context); inspect(path.join(resources(context), relative)); };
  // Keep the original OpenAI signatures on the helper and all its nested apps.
  const previousIgnore = config.mac?.signIgnore;
  config.mac = {...config.mac, signIgnore: [...(previousIgnore == null ? [] : Array.isArray(previousIgnore) ? previousIgnore : [previousIgnore]), '/Contents/Resources/codex-computer-use/']};
}
module.exports = {relative, pinnedCache, digest, inspect, stage, configure};
