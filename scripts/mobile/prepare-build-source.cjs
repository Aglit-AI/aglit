'use strict';
// The normal package dependency installer owns versions and downloads. This
// reusable preflight rejects a mixed workspace, generates declared interfaces,
// and can exercise the real Metro bundle before native compilation begins.
const fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
function installedPackage(name, from) {
  // Inspect metadata along Node's real resolution search order; no package
  // entrypoint is executed or private export imported by this build check.
  const resolve = createRequire(path.join(from, 'package.json')).resolve;
  for (const directory of resolve.paths(name) ?? []) {
    const file = path.join(directory, name, 'package.json');
    if (fs.existsSync(file)) return { root: fs.realpathSync(path.dirname(file)), manifest: JSON.parse(fs.readFileSync(file, 'utf8')) };
  }
  throw Object.assign(Error('Prepare the locked mobile dependency: ' + name), { code: 'MODULE_NOT_FOUND' });
}
// pnpm injects peer-specific workspace copies into this source's own store.
// Admit only the identical manifest and complete native source tree; Metro's
// existing workspace aliases continue to consume the authored source directory.
function identicalInjectedWorkspace(root, authored, installed) {
  if (!installed.startsWith(path.join(root, 'node_modules/.pnpm') + path.sep)
      || fs.realpathSync(authored) !== authored) return false;
  if (!fs.readFileSync(path.join(authored, 'package.json')).equals(fs.readFileSync(path.join(installed, 'package.json')))) return false;
  let count = 0, bytes = 0;
  function compare(left, right) {
    if (!fs.existsSync(left) || !fs.existsSync(right)) return false;
    const a = fs.lstatSync(left), b = fs.lstatSync(right);
    if (a.isSymbolicLink() || b.isSymbolicLink() || ++count > 4096) return false;
    if (a.isDirectory() && b.isDirectory()) {
      const names = fs.readdirSync(left).sort(), other = fs.readdirSync(right).sort();
      return JSON.stringify(names) === JSON.stringify(other) && names.every(name => compare(path.join(left, name), path.join(right, name)));
    }
    if (!a.isFile() || !b.isFile() || a.size !== b.size || (bytes += a.size) > 64 * 1024 * 1024) return false;
    return fs.readFileSync(left).equals(fs.readFileSync(right));
  }
  return compare(path.join(authored, 'src'), path.join(installed, 'src'));
}
function validateBuildDependencies(root) {
  root = fs.realpathSync(root);
  const mobile = path.join(root, 'packages/mobile-app');
  const visited = new Set();
  function workspace(directory) {
    if (visited.has(directory)) return;
    visited.add(directory);
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    for (const [name, pin] of Object.entries(manifest.dependencies ?? {})) {
      if (!name.startsWith('@aglit-ai/') || !String(pin).startsWith('workspace:')) continue;
      const installed = installedPackage(name, directory);
      const authored = path.join(root, 'packages', name.split('/')[1]);
      if (installed.manifest.name !== name || installed.root !== authored && !identicalInjectedWorkspace(root, authored, installed.root)) throw Error('Mobile workspace dependency differs from selected source: ' + name);
      workspace(authored);
    }
  }
  workspace(mobile);
  const opaquePin = JSON.parse(fs.readFileSync(path.join(root, 'packages/crypto/package.json'), 'utf8')).dependencies?.['@serenity-kit/opaque'];
  let opaque;
  try { opaque = installedPackage('@serenity-kit/opaque', path.join(root, 'packages/crypto')); }
  catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; opaque = installedPackage('@serenity-kit/opaque', mobile); }
  if (!/^\d+\.\d+\.\d+$/.test(opaquePin ?? '') || opaque.manifest.name !== '@serenity-kit/opaque' || opaque.manifest.version !== opaquePin) throw Error('Prepare the locked mobile dependency @serenity-kit/opaque@' + opaquePin);
  return { root, mobile };
}
function prepareBuildSource(root, { bundleOutput } = {}) {
  const selected = validateBuildDependencies(root);
  root = selected.root;
  const mobile = selected.mobile;
  const types = path.join(root, 'packages/types');
  const scripts = JSON.parse(fs.readFileSync(path.join(types, 'package.json'), 'utf8')).scripts;
  const commands = [], visiting = new Set();
  function expand(name) {
    if (visiting.has(name) || typeof scripts[name] !== 'string') throw Error('Invalid mobile interface preparation script');
    visiting.add(name);
    for (const command of scripts[name].split(/\s*&&\s*/)) {
      const nested = /^pnpm run ([a-z0-9:-]+)$/.exec(command);
      if (nested) { expand(nested[1]); continue; }
      const node = /^node (\.\.\/\.\.\/scripts\/sync\/[a-z0-9-]+\.js)$/.exec(command);
      if (!node || commands.length >= 32) throw Error('Unsupported mobile interface preparation command');
      const file = path.resolve(types, node[1]);
      if (fs.realpathSync(file) !== file) throw Error('Original interface generator source required');
      commands.push(file);
    }
    visiting.delete(name);
  }
  expand('generate:interfaces');
  const env = { ...process.env, EXPO_NO_DOTENV: '1', CI: '1' };
  for (const file of commands) execFileSync(process.execPath, [file], { cwd: types, env, stdio: 'inherit', timeout: 120000 });
  execFileSync(process.execPath, [path.join(root, 'scripts/mobile/build-local-ui-assets.cjs')], { cwd: root, env, stdio: 'inherit', timeout: 120000 });
  if (bundleOutput !== undefined) {
    if (!path.isAbsolute(bundleOutput) || path.resolve(bundleOutput).startsWith(root + path.sep) || fs.existsSync(bundleOutput)) throw Error('New external mobile bundle preflight directory required');
    fs.mkdirSync(bundleOutput, { mode: 0o700 });
    const expoPackage = require.resolve('@expo/cli/package.json', { paths: [mobile] });
    execFileSync(process.execPath, [path.join(path.dirname(expoPackage), 'build/bin/cli'), 'export:embed', '--entry-file', path.join(mobile, 'index.js'), '--platform', 'ios', '--dev', 'false', '--bundle-output', path.join(bundleOutput, 'main.jsbundle'), '--assets-dest', path.join(bundleOutput, 'assets'), '--minify', 'false'], { cwd: mobile, env, stdio: 'inherit', timeout: 10 * 60 * 1000 });
    if (fs.statSync(path.join(bundleOutput, 'main.jsbundle')).size < 1) throw Error('Mobile bundle preflight produced no JavaScript');
  }
  return { interfaceGenerators: commands.length, bundleOutput: bundleOutput ?? null };
}
module.exports = { prepareBuildSource, validateBuildDependencies };
if (require.main === module) {
  if (process.argv.length !== 4 || process.argv[2] !== '--bundle-output') throw Error('Usage: prepare-build-source.cjs --bundle-output ABSOLUTE_NEW_OUTPUT');
  console.log(JSON.stringify(prepareBuildSource(path.resolve(__dirname, '../..'), { bundleOutput: process.argv[3] })));
}
