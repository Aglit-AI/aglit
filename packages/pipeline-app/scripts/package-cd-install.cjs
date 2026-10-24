'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');
const { nativePackageManager } = require('../../../scripts/deploy/native-package-manager.cjs');
const localDirectories = ['packages/crypto', 'packages/public-api-client', 'packages/shared-ui', 'packages/types'];
const fail = () => { throw Error('Unproven dependency installation'); };
const digest = value => createHash('sha256').update(value).digest('hex');
const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
const inside = (root, file) => file === root || file.startsWith(root + path.sep);
function installSnapshot(directory, filter, {environment=process.env}={}) {
  try {
    const root = fs.realpathSync(directory), input = createHash('sha256'), metadata = createHash('sha256');
    const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
    const checked = file => { const resolved = fs.realpathSync(file); if (!inside(root, resolved)) fail(); return resolved; };
    const add = (hash, label, bytes) => hash.update(label + '\0' + bytes.length + '\0').update(bytes);
    const read = (hash, relative) => add(hash, relative, fs.readFileSync(checked(path.join(root, relative))));
    const execute = (command, args) => execFileSync(command, args, { cwd: root, env:environment, encoding: 'utf8', timeout: 5000, maxBuffer: 2 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const pm = nativePackageManager('pnpm',{env:environment}), version = execute(pm.executable, [...pm.args, '--version']);
    const node = JSON.parse(execute('node', ['-p', 'JSON.stringify({version:process.version,executable:process.execPath,platform:process.platform,arch:process.arch,modules:process.versions.modules})']));
    const launcher = path.isAbsolute(pm.executable) ? pm.executable : (environment.PATH || '').split(path.delimiter).map(dir => path.join(dir, pm.executable)).find(file => fs.existsSync(file));
    if (!launcher || !/^\d+\.\d+\.\d+$/.test(version) || !node.version || !node.executable || !node.platform || !node.arch || !node.modules) fail();
    const configText = execute(pm.executable, [...pm.args, 'config', 'list', '--json']), config = JSON.parse(configText);
    if (Object.keys(config).some(key => /pnpmfile|hooks/i.test(key))) fail();
    add(input, 'identity', Buffer.from(JSON.stringify({filter,command:['install','--frozen-lockfile'],platform:process.platform,arch:process.arch,node,runnerNode:process.version,pnpm:version,launcher:fs.realpathSync(launcher),args:pm.args,config:ordered(config),env:Object.fromEntries(Object.entries(environment).filter(([key]) => /^(npm_config_|PNPM_|AGLIT_)/i.test(key) && !['AGLIT_PACKAGE_CD_SOURCE_COMMIT','AGLIT_PACKAGE_CD_SOURCE_ADMISSION'].includes(key) || ['CI','NODE_ENV','NODE_OPTIONS'].includes(key)).sort())})));
    const yaml = createRequire(path.join(root, 'package.json'))('yaml');
    const sourceLock = yaml.parseAllDocuments(fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8')).at(-1);
    if (!sourceLock || sourceLock.errors.length) fail();
    const lock = sourceLock.toJSON(), rootPackage = json(path.join(root, 'package.json'));
    if (rootPackage.packageManager !== 'pnpm@' + version || lock.lockfileVersion !== '9.0') fail();
    const directories = Object.values(lock.packages || {}).filter(pkg => pkg.resolution?.type === 'directory' || pkg.resolution?.directory).map(pkg => pkg.resolution.directory).sort();
    if (JSON.stringify(directories) !== JSON.stringify(localDirectories)) fail();
    const files = execute('git', ['ls-files', '-z', '--', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', '.pnpmfile.cjs', '.pnpmfile.mjs', '.pnpmfile.js', ':(glob)packages/**/.npmrc', ':(glob)packages/*/package.json', 'packages/sdk/typescript/package.json', 'patches', 'scripts/install', 'packages/desktop-app/scripts/run-electron-builder-install-app-deps.js', 'packages/desktop-app/scripts/patch-gradient-string.js']).split('\0').filter(Boolean).sort();
    if (!files.includes('pnpm-lock.yaml') || !files.includes('pnpm-workspace.yaml')) fail();
    for (const file of files) { if (fs.existsSync(path.join(root, file))) read(input, file); else add(input, file, Buffer.from('absent')); }
    for (const file of ['.npmrc', '.pnpmfile.cjs', '.pnpmfile.mjs', '.pnpmfile.js']) {
      if (file.includes('pnpmfile') && fs.existsSync(path.join(root, file))) fail();
      if (!files.includes(file) && fs.existsSync(path.join(root, file))) read(input, file);
    }
    const workspace = yaml.parse(fs.readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8'));
    if (Object.keys(workspace).some(key => /pnpmfile|hooks/i.test(key))) fail();
    for (const patch of Object.values({...rootPackage.pnpm?.patchedDependencies,...workspace.patchedDependencies})) { if (typeof patch !== 'string' || path.isAbsolute(patch)) fail(); read(input, patch); }
    const metadataFiles = ['node_modules/.modules.yaml', 'node_modules/.pnpm/lock.yaml', 'node_modules/.pnpm-workspace-state-v1.json'];
    for (const file of metadataFiles) read(metadata, file);
    const modules = yaml.parse(fs.readFileSync(path.join(root, metadataFiles[0]), 'utf8'));
    const current = yaml.parse(fs.readFileSync(path.join(root, metadataFiles[1]), 'utf8'));
    const state = json(path.join(root, metadataFiles[2]));
    if (modules.layoutVersion !== 5 || modules.nodeLinker !== 'hoisted' || modules.packageManager !== 'pnpm@' + version || !Array.isArray(modules.pendingBuilds) || modules.pendingBuilds.length || modules.ignoredBuilds !== undefined && (!Array.isArray(modules.ignoredBuilds) || modules.ignoredBuilds.length) || !Array.isArray(state.pnpmfiles) || state.pnpmfiles.length || !state.projects || current.lockfileVersion !== '9.0') fail();
    if (!['dependencies','devDependencies','optionalDependencies'].every(key => modules.included?.[key] === true)) fail();
    if (!modules.hoistedLocations || !Object.keys(modules.hoistedLocations).length) fail();
    for (const locations of Object.values(modules.hoistedLocations)) for (const location of locations) {
      const file = checked(path.join(root, location, 'package.json')); if (!fs.statSync(file).isFile()) fail();
    }
    const projectFiles = [path.join(root, 'package.json'), ...Object.keys(state.projects).map(project => path.join(checked(project), 'package.json'))];
    const projects = new Map([...new Set(projectFiles)].map(file => [json(file).name, {file,pkg:json(file)}]));
    const selected = new Set([path.join(root, 'package.json')]);
    const visit = name => { const entry = projects.get(name); if (!entry || selected.has(entry.file)) return; selected.add(entry.file); for (const dependency of Object.keys({...entry.pkg.dependencies,...entry.pkg.devDependencies,...entry.pkg.optionalDependencies})) visit(dependency); };
    if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+\.\.\.$/.test(filter) || !projects.has(filter.slice(0,-3))) fail();
    visit(filter.slice(0,-3));
    for (const file of new Set(projectFiles)) {
      read(input, path.relative(root, file));
      const project = json(file), cwd = path.dirname(file);
      for (const [hook, command] of Object.entries(project.scripts || {})) if (['preinstall','install','postinstall','prepare','prepublish','pnpm:devPreinstall'].includes(hook) && !['node ../../scripts/install/ensure-pnpm.js','node scripts/run-electron-builder-install-app-deps.js && pnpm run patch:gradient-string'].includes(command)) fail();
      if (project.scripts?.postinstall && project.scripts['patch:gradient-string'] !== 'node scripts/patch-gradient-string.js') fail();
      const projectConfig = path.join(cwd, '.npmrc'); if (fs.existsSync(projectConfig) && !files.includes(path.relative(root, projectConfig))) read(input, path.relative(root, projectConfig));
      // Only the selected closure and root were required to be materialized.
      if (!selected.has(file)) continue;
      for (const name of Object.keys({...project.dependencies,...project.devDependencies})) {
        let parent = cwd, found;
        while (inside(root, parent)) { const dependency = path.join(parent, 'node_modules', name, 'package.json'); if (fs.existsSync(dependency)) { found = checked(dependency); break; } if (parent === root) break; parent = path.dirname(parent); }
        if (!found) fail();
        const dependency = json(found), bins = typeof dependency.bin === 'string' ? [dependency.name.split('/').at(-1)] : Object.keys(dependency.bin || {});
        for (const bin of bins) {
          if (!/^[A-Za-z0-9._-]+$/.test(bin)) fail();
          let base = cwd, present = false;
          while (inside(root, base)) { const file = path.join(base, 'node_modules/.bin', bin + (process.platform === 'win32' ? '.cmd' : '')); if (fs.existsSync(file)) { checked(file); present = true; break; } if (base === root) break; base = path.dirname(base); }
          if (!present) fail();
        }
      }
    }
    const bins = path.join(root, 'node_modules/.bin');
    if (!fs.existsSync(path.join(bins, process.platform === 'win32' ? 'tsc.cmd' : 'tsc'))) fail();
    for (const name of fs.readdirSync(bins)) if (!fs.statSync(checked(path.join(bins, name))).isFile()) fail();
    let walked = 0;
    const tree = (base, relative, hash) => {
      const file = path.join(base, relative);
      if (!fs.existsSync(file)) { add(hash, relative, Buffer.from('absent')); return; }
      if (fs.lstatSync(file).isSymbolicLink()) fail();
      checked(file); const stat = fs.statSync(file);
      if (++walked > 20000) fail();
      if (stat.isDirectory()) { for (const name of fs.readdirSync(file).sort()) tree(base, path.join(relative, name), hash); }
      else if (stat.isFile()) add(hash, relative, fs.readFileSync(file)); else fail();
    };
    for (const directory of localDirectories) {
      const source = checked(path.join(root, directory)), pkg = json(path.join(source, 'package.json'));
      const installed = checked(path.join(root, 'node_modules', pkg.name));
      read(input, directory + '/package.json');
      if (installed === source) continue; // Live authored checkout link, no stale copied payload.
      if (directory !== 'packages/shared-ui' || JSON.stringify(pkg.files) !== JSON.stringify(['src','dist/management'])) fail();
      const sourceHash = createHash('sha256'), installedHash = createHash('sha256');
      for (const file of ['package.json', ...pkg.files]) { tree(source, file, sourceHash); tree(installed, file, installedHash); }
      const bytes = sourceHash.digest('hex'); if (bytes !== installedHash.digest('hex')) fail();
      add(input, directory + '/copied-content', Buffer.from(bytes));
    }
    return { inputsSha256: input.digest('hex'), metadataSha256: metadata.digest('hex') };
  } catch { return null; } // No proof means the canonical frozen install must run.
}
function sameInstall(receipt, snapshot) {
  return !!receipt && !!snapshot && /^[a-f0-9]{64}$/.test(receipt.inputsSha256 || '') && receipt.inputsSha256 === snapshot.inputsSha256 && receipt.metadataSha256 === snapshot.metadataSha256;
}
module.exports = { installSnapshot, sameInstall };
