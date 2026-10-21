#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { createRequire, builtinModules } = require('node:module');
const c = require('./build-contract.cjs');
const repo = path.resolve(__dirname, '../../../..');
const desktop = path.join(repo, 'packages/desktop-app');
const helpers = ['customer-tart-channel', 'customer-mac-vnc-client', 'customer-guest-desktop-observer', 'customer-tart-lifetime', 'customer-restore-image'];
const names = ['customer-mac-factory-qualification.json', ...helpers];
let qualificationStage = 'worker-owner-channel';
const packageDiagnosticSchema = require('./build-diagnostic.schema.json');
const packageFailures = new WeakMap();
function packageGate(stage, action) {
  c.need(packageDiagnosticSchema.properties.stage.enum.includes(stage));
  const caller = qualificationStage; qualificationStage = stage;
  try { const result = action(); qualificationStage = caller; return result; }
  catch (error) { if (error && typeof error === 'object' && !packageFailures.has(error)) packageFailures.set(error, qualificationStage); throw error; }
}
function rememberPackageFailure(error) {
  if (error && typeof error === 'object' && !packageFailures.has(error)) packageFailures.set(error, qualificationStage);
}


function options(argv) {
  c.need(argv.length === 2 || argv.length === 4);
  c.need(argv[0] === '--input' && path.isAbsolute(argv[1]) && !/[\0\r\n]/.test(argv[1]));
  c.need(argv.length === 2 || (argv[2] === '--build' && argv[3] === '--confirm-native-qualification-build'));
  return { input: argv[1], build: argv.length === 4 };
}
function frozen(commit) {
  c.need(c.native('/usr/bin/git', ['--no-optional-locks', '-C', repo, '-c', 'core.fsmonitor=false', 'rev-parse', 'HEAD']) === commit);
  c.need(!c.native('/usr/bin/git', ['--no-optional-locks', '-C', repo, '-c', 'core.fsmonitor=false', 'status', '--porcelain', '--untracked-files=normal']));
}
function isolatedTool(name, fixedVersion) {
  const requireDesktop = createRequire(path.join(desktop, 'package.json'));
  // Package exports may intentionally hide package.json (notarize/asar). Read
  // metadata through the admitted own-checkout link, and bind the actual entry.
  const metadata = fs.realpathSync(path.join(desktop, 'node_modules', name, 'package.json'));
  const moduleEntry = fs.realpathSync(requireDesktop.resolve(name));
  c.need(moduleEntry.startsWith(path.dirname(metadata) + path.sep));
  const dependencyRoot = path.join(repo, 'node_modules'); const dependencyStat = fs.lstatSync(dependencyRoot);
  c.need(dependencyStat.isDirectory() && !dependencyStat.isSymbolicLink() && dependencyStat.uid === process.getuid() &&
    !(dependencyStat.mode & 0o022) && fs.realpathSync(dependencyRoot) === dependencyRoot);
  const owned = dependencyRoot + path.sep;
  c.need(metadata.startsWith(owned));
  const links = path.join(desktop, 'node_modules'); const linkStat = fs.lstatSync(links);
  c.need(linkStat.isDirectory() && !linkStat.isSymbolicLink() && linkStat.uid === process.getuid() && !(linkStat.mode & 0o022));
  c.need(fs.realpathSync(path.join(links, name, 'package.json')) === metadata);
  const pkg = JSON.parse(fs.readFileSync(metadata, 'utf8'));
  const lock = fs.readFileSync(path.join(repo, 'pnpm-lock.yaml'), 'utf8');
  const importer = lockBlock(lock, 'importers', 'packages/desktop-app');
  let current; let expected;
  for (const line of importer.split('\n')) {
    const key = /^      (?:'([^']+)'|([^ :]+)):$/.exec(line); if (key) current = key[1] || key[2];
    const version = /^        version: ([^\r\n]+)$/.exec(line);
    if (version && current === name) { c.need(expected === undefined); expected = version[1]; }
  }
  const resolved = /^([0-9]+\.[0-9]+\.[0-9]+)(?:\(|$)/.exec(expected || '')?.[1];
  c.need(typeof pkg.version === 'string' && /^\d+\.\d+\.\d+$/.test(pkg.version) &&
    pkg.version === resolved && (!fixedVersion || pkg.version === fixedVersion));
  return { module: requireDesktop(name), version: pkg.version, metadata, resolution: expected };
}
function lockBlock(raw, section, key) {
  // pnpm may prefix the workspace lock with its package-manager lock. Match
  // the host dependency projection's known one/two-document, final-lock rule.
  const documents = raw.split(/^---\r?$/m);
  if (!documents[0].trim()) documents.shift();
  c.need(documents.length >= 1 && documents.length <= 2);
  for (const document of documents) {
    c.need(!/^(?:\.\.\.|%)/m.test(document));
    const versions = document.match(/^lockfileVersion:[^\n]*$/gm) || [];
    c.need(versions.length === 1 && /^lockfileVersion: (?:'9\.0'|"9\.0")\r?$/.test(versions[0]));
    for (const name of ['importers', 'packages', 'snapshots']) {
      const headers = document.match(new RegExp(`^${name}:[^\\n]*$`, 'gm')) || [];
      c.need(headers.length === 1 && headers[0].replace(/\r$/, '') === `${name}:`);
    }
  }
  raw = documents.at(-1);
  const begin = raw.indexOf(`\n${section}:\n`); c.need(begin >= 0);
  let text = raw.slice(begin + section.length + 3);
  const end = /\n[^ \n][^\n]*:\n/.exec(text); if (end) text = text.slice(0, end.index);
  const heads = [`\n  ${key}:`, `\n  '${key}':`];
  const positions = heads.map(head => text.indexOf(head)).filter(at => at >= 0); c.need(positions.length === 1);
  const head = heads.find(value => text.indexOf(value) === positions[0]); text = text.slice(positions[0] + head.length);
  // Dependency-free pnpm snapshots are serialized inline as `: {}`.
  if (text.startsWith(' {}\n') || text === ' {}') return '';
  c.need(text.startsWith('\n')); text = text.slice(1);
  const next = /\n  [^ \n][^\n]*:(?: \{\})?\n/.exec(text); return next ? text.slice(0, next.index) : text;
}
function dependencyMetadata(requirePackage, name) {
  const owned = path.join(repo, 'node_modules') + path.sep;
  // Type-only dependencies have metadata but no executable module entry.
  try {
    const metadata = fs.realpathSync(requirePackage.resolve(`${name}/package.json`));
    c.need(metadata.startsWith(owned) && JSON.parse(fs.readFileSync(metadata, 'utf8')).name === name);
    return metadata;
  } catch (error) { if (error.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error; }
  const entry = fs.realpathSync(requirePackage.resolve(name)); c.need(entry.startsWith(owned));
  for (let folder = path.dirname(entry), depth = 0; folder.startsWith(owned) && depth < 16; folder = path.dirname(folder), depth++) {
    const metadata = path.join(folder, 'package.json');
    if (!fs.existsSync(metadata)) continue;
    c.need(fs.realpathSync(metadata) === metadata);
    if (JSON.parse(fs.readFileSync(metadata, 'utf8')).name === name) return metadata;
  }
  throw c.reject();
}
function protobufClosure(protobuf) {
  const lock = fs.readFileSync(path.join(repo, 'pnpm-lock.yaml'), 'utf8'); const allowed = new Set();
  const visit = (metadata, resolution) => {
    metadata = fs.realpathSync(metadata); if (allowed.has(path.dirname(metadata))) return;
    c.need(metadata.startsWith(path.join(repo, 'node_modules') + path.sep));
    const pkg = JSON.parse(fs.readFileSync(metadata, 'utf8'));
    const version = /^([0-9]+\.[0-9]+\.[0-9]+)(?:\(|$)/.exec(resolution)?.[1]; c.need(pkg.version === version);
    allowed.add(path.dirname(metadata)); const snapshot = lockBlock(lock, 'snapshots', `${pkg.name}@${resolution}`);
    const requirePackage = createRequire(metadata); let dependencies = false;
    for (const line of snapshot.split('\n')) {
      if (/^    [^ ]/.test(line)) dependencies = line === '    dependencies:';
      if (!dependencies) continue;
      const item = /^      (?:'([^']+)'|([^ :]+)): ([^\r\n]+)$/.exec(line);
      if (item) visit(dependencyMetadata(requirePackage, item[1] || item[2]), item[3]);
    }
  };
  visit(protobuf.metadata, protobuf.resolution); return allowed;
}
function bundleSourceClosure(metafile, protobuf) {
  const dependencies = protobufClosure(protobuf); let protobufIncluded = false; const tracked = [];
  for (const file of Object.keys(metafile.inputs)) {
    const resolved = fs.realpathSync(path.resolve(repo, file)); c.need(resolved.startsWith(repo + path.sep));
    const relative = path.relative(repo, resolved).split(path.sep).join('/');
    if (relative.startsWith('node_modules/')) {
      c.need([...dependencies].some(directory => resolved.startsWith(directory + path.sep)));
      if (resolved.startsWith(path.dirname(protobuf.metadata) + path.sep)) protobufIncluded = true;
      continue;
    }
    c.need(!relative.split('/').some(part => /^(?:\.[^/]+|dist(?:-.+)?|generated|coverage|proof|screenshots|recordings|node_modules|profiles?)$/i.test(part)) &&
      !/(?:^|\/)(?:[^/]+\.env(?:\.[^/]+)?|[^/]+\.(?:mp4|mov|ipsw|tvm|pfx|p12|pem))$/i.test(relative));
    tracked.push(relative);
  }
  c.need(protobufIncluded && tracked.length > 0);
  const actual = c.native('/usr/bin/git', ['--no-optional-locks', '-C', repo, 'ls-files', '-z', '--', ...tracked]).split('\0');
  c.need(tracked.every(file => actual.includes(file)));
}
function copyHeld(item, target, mode) {
  const fd = fs.openSync(target, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, mode);
  try {
    const block = Buffer.alloc(1048576); let at = 0;
    while (at < item.size) {
      const count = fs.readSync(item.fd, block, 0, Math.min(block.length, item.size - at), at); c.need(count > 0);
      let written = 0; while (written < count) written += fs.writeSync(fd, block, written, count - written);
      at += count;
    }
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
}
function writeNew(file, bytes) {
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function copiedResources(resources, admitted, site) {
  c.need(['staged','before-sign','after-signing','after-pack','before-notarize','final'].includes(site));
  const custody = new c.Custody();
  try {
    packageGate(`qualification-${site}-resource-directory`, () => custody.directory(resources));
    for (const row of admitted) {
      const role = row.name === names[0] ? 'material' : 'helper';
      const item = packageGate(`qualification-${site}-resource-${role}-file`, () => custody.file(path.join(resources, row.name), row.size));
      packageGate(`qualification-${site}-resource-size`, () => c.need(item.size === row.size));
      packageGate(`qualification-${site}-resource-digest`, () => c.need(custody.hash(item) === row.sha256));
      if (row.name !== names[0]) packageGate(`qualification-${site}-resource-helper-signature`, () => row.name === 'customer-restore-image'
        ? c.signedRestoreHelper(item.file, row.restoreHelper) : row.name === 'customer-tart-lifetime'
        ? c.signedCurrentLifetimeHelper(item.file) : row.name === 'customer-tart-channel'
          ? c.signedCurrentArchiveCloneHelper(item.file) : c.signedHelper(item.file));
    }
    packageGate(`qualification-${site}-resource-stable`, () => custody.stable());
  } finally { packageGate(`qualification-${site}-resource-close`, () => custody.close()); }
}
function packagedMain(app, asar, mainBytes, manifest, site) {
  c.need(['before-sign','after-signing','after-pack','final'].includes(site));
  const custody = new c.Custody();
  try {
    const resources = path.join(app, 'Contents/Resources');
    packageGate(`qualification-${site}-asar-directory`, () => custody.directory(resources));
    const archive = packageGate(`qualification-${site}-asar-file`, () => custody.file(path.join(resources, 'app.asar'), mainBytes.length + 2 * 1048576));
    const leaves = packageGate(`qualification-${site}-asar-list`, () => asar.listPackage(archive.file).map(file => file.replace(/^\/+/, '')).sort());
    packageGate(`qualification-${site}-asar-layout`, () => c.need(leaves.length === 2 && leaves.join(',') === 'main.js,package.json'));
    packageGate(`qualification-${site}-asar-entry-metadata`, () => {
      const main = asar.statFile(archive.file, 'main.js'); const metadata = asar.statFile(archive.file, 'package.json');
      c.need(!main.unpacked && !main.link && main.size === mainBytes.length && !metadata.unpacked && !metadata.link && metadata.size > 0 && metadata.size <= 65536);
    });
    const actualMainSha256 = packageGate(`qualification-${site}-asar-main-digest`, () => {
      const digest = c.sha(asar.extractFile(archive.file, 'main.js')); c.need(digest === c.sha(mainBytes)); return digest;
    });
    const actual = packageGate(`qualification-${site}-asar-manifest-parse`, () => c.parse(asar.extractFile(archive.file, 'package.json').toString('utf8')));
    packageGate(`qualification-${site}-asar-manifest-fields`, () => c.need(Object.keys(actual).sort().join(',') === Object.keys(manifest).sort().join(',') &&
      Object.entries(manifest).every(([key, value]) => actual[key] === value)));
    const result = { mainSha256: actualMainSha256, asarSha256: packageGate(`qualification-${site}-asar-digest`, () => custody.hash(archive)) };
    packageGate(`qualification-${site}-asar-stable`, () => custody.stable()); return result;
  } finally { packageGate(`qualification-${site}-asar-close`, () => custody.close()); }
}
function originalIgnore(value, file) {
  if (value === undefined || value === null || value === '') return false;
  const entries = Array.isArray(value) ? value : [value];
  return entries.some(entry => {
    if (typeof entry === 'function') return entry(file);
    if (typeof entry === 'string') return Boolean(file.match(entry));
    if (entry instanceof RegExp) { const prior = entry.lastIndex; try { entry.lastIndex = 0; return entry.test(file); } finally { entry.lastIndex = prior; } }
    throw c.reject();
  });
}

async function main(argv, worker = false) {
  const cli = options(argv); const custody = new c.Custody(); const staging = new c.Custody(); let esbuild;
  const previousEnvironment = new Map();
  try {
    if (worker) await require('./build-supervision.cjs').assertOwnedWorker({ repo, entry: __filename, input: cli.input });
    qualificationStage = 'qualification-inputs';
    custody.directory(path.dirname(cli.input));
    const input = c.buildInput(custody.small(custody.file(cli.input, 65536, true)).toString('utf8'));
    c.need(input.kind === 'aglit-customer-mac-factory-qualification-build-input-v2');
    c.need(process.platform === 'darwin' && process.arch === 'arm64' && process.getuid() > 0);
    const base = path.join(os.userInfo().homedir, '.aglit-ai/purgeable-artifacts');
    const candidate = input.candidateDirectory;
    c.need(path.dirname(candidate) === base && /^customer-factory-qualification-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(path.basename(candidate)));
    for (const directory of [os.userInfo().homedir, path.dirname(base), base]) custody.directory(directory);
    custody.directory(candidate, true);
    const sourceDirectory = path.join(candidate, 'native-inputs'); custody.directory(sourceDirectory, true);
    c.need(fs.readdirSync(sourceDirectory).sort().join(',') === [...names].sort().join(','));
    const sourceInput = custody.file(path.join(sourceDirectory, names[0]), 65536, true);
    const sourceRaw = custody.small(sourceInput); c.need(c.sha(sourceRaw) === input.materialSha256);
    const material = c.materialInput(sourceRaw.toString('utf8'));
    const digests = [input.materialSha256, material.transportHelperSha256, material.desktopPayload.vncHelperSha256, material.desktopPayload.observerSha256, material.lifetimeHelper.sha256, input.restoreHelper.sha256];
    const admitted = names.map((name, index) => {
      const item = index === 0 ? sourceInput : custody.file(path.join(sourceDirectory, name), 1048576);
      c.need(custody.hash(item) === digests[index]);
      if (index) {
        if (name === 'customer-restore-image') c.signedRestoreHelper(item.file, input.restoreHelper);
        else if (name === 'customer-tart-lifetime') c.signedCurrentLifetimeHelper(item.file);
        else if (name === 'customer-tart-channel') {
          c.signedCurrentArchiveCloneHelper(item.file);
          c.need(digests[index] === material.transportHelperSha256);
        } else c.signedHelper(item.file);
      }
      if (index === 3) c.need(item.size === material.desktopPayload.observerBytes);
      if (name === 'customer-tart-lifetime') c.need(item.size === material.lifetimeHelper.bytes);
      if (name === 'customer-restore-image') c.need(item.size === input.restoreHelper.bytes);
      return { ...item, name, sha256: digests[index], ...(name === 'customer-restore-image' ? { restoreHelper: input.restoreHelper } : {}) };
    });
    packageGate('qualification-native-archive-clone-capability', () => {
      const channel = admitted.find(row => row.name === 'customer-tart-channel');
      c.need(channel && c.native(channel.file, ['--archive-clone-version']) === 'native-local-archive-clone-v1');
    });
    custody.stable();
    const archive = custody.file(path.join(candidate, 'factory.tvm'), material.archive.bytes, true);
    c.need(archive.size === material.archive.bytes && custody.hash(archive) === material.archive.sha256);
    // Building signs code and binds the later physical VM's policy. It does
    // not create/import that VM or claim capacity on the signing Mac.
    const capacityPolicy = { basis: 'volume-available-capacity-for-important-usage',
      requiredImportantBytes: material.archive.bytes + material.image.diskBytes + 32 * 1024 ** 3,
      rawFloorBytes: 32 * 1024 ** 3, restoreHelper: input.restoreHelper };
    const tartBundle = path.join(candidate, 'tart.app'); custody.directory(tartBundle);
    c.native('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', '-R',
      '=identifier "com.github.cirruslabs.tart" and anchor apple generic and certificate leaf[subject.OU] = "9M2P8L4D89"', tartBundle]);
    c.native('/usr/sbin/spctl', ['--assess', '--type', 'execute', tartBundle]);
    c.need(/(?:^|\s)2\.32\.1(?:\s|$)/.test(c.native(path.join(tartBundle, 'Contents/MacOS/tart'), ['--version'])));
    c.need(!fs.existsSync(path.join(candidate, 'Aglit AI.app')) && !fs.existsSync(path.join(candidate, 'qualification-build-receipt.json')) && !fs.existsSync(path.join(candidate, 'native-profile')) &&
      !fs.existsSync(path.join(candidate, 'qualification-observation.json')) && !fs.existsSync(path.join(candidate, 'qualification-completion.json')));
    frozen(input.toolingSourceCommit); custody.stable();
    if (!cli.build) return c.result({ kind: 'aglit-customer-mac-factory-qualification-build-plan-v2', state: 'admitted-plan',
      sourceCommit: input.toolingSourceCommit, materialSha256: input.materialSha256,
      capacityPolicy, qualificationExecuted: false, distributionEligible: false }, 'plan');

    // Only the independent supervisor starts the actual native build worker.
    // Its environment is sanitized before any dependency tooling is imported.
    const supervision = require('./build-supervision.cjs'); const queues = supervision.admitCanonicalQueues(repo);
    if (!worker) return await supervision.runOwnedWorker({ repo, entry: __filename, input: cli.input, deadlineMs: 2700000 });
    c.need(!['SKIP_CODE_SIGNING', 'APPLE_SKIP_NOTARIZE'].some(key => (process.env[key] || '').trim()) &&
      (process.env.CSC_IDENTITY_AUTO_DISCOVERY || '').trim().toLowerCase() !== 'false');
    const keychainProfile = process.env.APPLE_NOTARY_PROFILE;
    c.need(typeof keychainProfile === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(keychainProfile));
    // Only this admitted worker derives cache paths. Inherited cache aliases
    // remain excluded by the unchanged supervisor environment contract.
    const buildDirectory = path.join(candidate, `build-${randomUUID()}`); fs.mkdirSync(buildDirectory, { mode: 0o700 }); custody.directory(buildDirectory, true);
    const cacheDirectory = path.join(buildDirectory, 'cache'); fs.mkdirSync(cacheDirectory, { mode: 0o700 }); custody.directory(cacheDirectory, true);
    const temporary = path.join(buildDirectory, 'tmp'); fs.mkdirSync(temporary, { mode: 0o700 }); custody.directory(temporary, true);
    const caches = Object.fromEntries(['electron-builder', 'xdg'].map(name => {
      const directory = path.join(cacheDirectory, name); fs.mkdirSync(directory, { mode: 0o700 }); custody.directory(directory, true); return [name, directory];
    }));
    // The parent/guardian own the shared cache lock before this worker starts.
    // Resolve this lock-pinned dependency version before deriving its cache.
    qualificationStage = 'qualification-electron-cache-capacity';
    const electron = isolatedTool('electron'); caches.electron = supervision.electronCache(electron.version);
    qualificationStage = 'qualification-dependencies';
    for (const [key, value] of Object.entries({ ELECTRON_CACHE: caches.electron, ELECTRON_BUILDER_CACHE: caches['electron-builder'],
      XDG_CACHE_HOME: caches.xdg, APP_BUILDER_TMP_DIR: temporary, TMPDIR: temporary,
      // Keep genuine finite-work ownership separate from the new private tmp.
      AGLIT_LOW_RESOURCE_LOCK_ROOT: queues.finiteRoot })) {
      previousEnvironment.set(key, process.env[key]); process.env[key] = value;
    }
    custody.stable();
    qualificationStage = 'qualification-dependencies';
    esbuild = isolatedTool('esbuild'); const builder = isolatedTool('electron-builder', '26.15.3');
    const notarizer = isolatedTool('@electron/notarize');
    const asar = isolatedTool('@electron/asar'); const protobuf = isolatedTool('protobufjs');
    c.need(typeof notarizer.module.notarize === 'function');
    qualificationStage = 'qualification-bundle';
    const bundled = await esbuild.module.build({ entryPoints: [path.join(__dirname, 'main.ts')],
      bundle: true, platform: 'node', target: 'node22', format: 'cjs', write: false,
      outfile: 'main.js', absWorkingDir: repo, external: ['electron', 'original-fs'], metafile: true,
      define: { __AGLIT_QUALIFICATION_RESTORE_HELPER__: JSON.stringify(input.restoreHelper) },
      sourcemap: false, minify: false, logLevel: 'silent' });
    c.need(bundled.outputFiles.length === 1);
    const nativeModules = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));
    for (const output of Object.values(bundled.metafile.outputs)) for (const dependency of output.imports)
      if (dependency.external) c.need(dependency.path === 'electron' || dependency.path === 'original-fs' || nativeModules.has(dependency.path));
    bundleSourceClosure(bundled.metafile, protobuf);
    // In particular protobufjs is bundled from this checkout's lock-pinned
    // dependency closure. Missing imports reject before application output is created.
    frozen(input.toolingSourceCommit); custody.stable();
    qualificationStage = 'qualification-package';
    const application = path.join(buildDirectory, 'application'); fs.mkdirSync(application, { mode: 0o700 });
    const mainBytes = bundled.outputFiles[0].contents;
    writeNew(path.join(application, 'main.js'), mainBytes);
    const sourcePackage = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8'));
    const manifest = { name: 'aglit-customer-factory-qualification',
      version: sourcePackage.version, main: 'main.js', productName: 'Aglit AI', description: 'Native Aglit factory qualification',
      author: 'Aglit AI, Inc.' };
    const packageBytes = Buffer.from(JSON.stringify(manifest) + '\n'); writeNew(path.join(application, 'package.json'), packageBytes);
    staging.directory(application, true);
    const stagedMain = staging.file(path.join(application, 'main.js'), mainBytes.length, true);
    const stagedPackage = staging.file(path.join(application, 'package.json'), packageBytes.length, true);
    c.need(staging.hash(stagedMain) === c.sha(mainBytes) && staging.hash(stagedPackage) === c.sha(packageBytes));
    const stage = path.join(buildDirectory, 'native-resources'); fs.mkdirSync(stage, { mode: 0o700 });
    for (const row of admitted) copyHeld(row, path.join(stage, row.name), row.name === names[0] ? 0o600 : 0o755);
    copiedResources(stage, admitted, 'staged'); custody.stable();
    const outputDirectory = path.join(buildDirectory, 'package-output');
    const requireBuilder = createRequire(require.resolve('electron-builder/package.json', { paths: [desktop] }));
    const sign = requireBuilder('app-builder-lib/out/codeSign/macCodeSign').sign;
    const configuration = { appId: 'ai.aglit.desktop', productName: 'Aglit AI',
      asar: true, forceCodeSigning: true, electronVersion: electron.version, electronDownload: { cache: caches.electron },
      directories: { app: application, output: outputDirectory }, files: ['main.js', 'package.json'],
      extraResources: admitted.map(row => ({ from: path.join(stage, row.name), to: row.name })),
      mac: { identity: 'Aglit AI, Inc. (8DVJD3J343)', hardenedRuntime: true,
        entitlements: path.join(desktop, 'entitlements.mac.plist'), entitlementsInherit: path.join(desktop, 'entitlements.mac.inherit.plist'),
        notarize: false, gatekeeperAssess: false,
        sign: async function qualificationSign(options) {
          try {
          const resources = packageGate('qualification-before-sign-app-path', () => path.join(fs.realpathSync(options.app), 'Contents/Resources'));
          copiedResources(resources, admitted, 'before-sign'); packagedMain(options.app, asar.module, mainBytes, manifest, 'before-sign');
          packageGate('qualification-before-sign-custody', () => custody.stable());
          packageGate('qualification-before-sign-staging', () => staging.stable());
          const pinned = new Set(helpers.map(name => path.join(resources, name)));
          // osx-sign1.3.3 needs a single ignore function; preserve every original
          // ignore while skipping only the five already admitted signed bytes.
          qualificationStage = 'qualification-native-sign';
          await sign({ ...options, preEmbedProvisioningProfile: false,
            ignore: file => pinned.has(file) || originalIgnore(options.ignore, file) });
          copiedResources(resources, admitted, 'after-signing'); packagedMain(options.app, asar.module, mainBytes, manifest, 'after-signing');
          packageGate('qualification-after-signing-custody', () => custody.stable());
          packageGate('qualification-after-signing-staging', () => staging.stable());
          qualificationStage = 'qualification-package-builder';
          } catch (error) { rememberPackageFailure(error); throw error; }
        } },
      beforePack: function qualificationBeforePack() {
        packageGate('qualification-before-pack-custody', () => custody.stable());
        packageGate('qualification-before-pack-staging', () => staging.stable());
      },
      afterPack: function qualificationAfterPack(context) {
        const app = path.join(context.appOutDir, 'Aglit AI.app'); copiedResources(path.join(app, 'Contents/Resources'), admitted, 'after-pack');
        packagedMain(app, asar.module, mainBytes, manifest, 'after-pack');
        packageGate('qualification-after-pack-custody', () => custody.stable());
        packageGate('qualification-after-pack-staging', () => staging.stable());
      },
      afterSign: async function qualificationAfterSign(context) {
        try {
        const app = path.join(context.appOutDir, 'Aglit AI.app'); copiedResources(path.join(app, 'Contents/Resources'), admitted, 'before-notarize');
        qualificationStage = 'qualification-notarize';
        await notarizer.module.notarize({ appPath: app, keychainProfile, tool: 'notarytool' });
        packageGate('qualification-after-notarize-staple', () => c.native('/usr/bin/xcrun', ['stapler', 'validate', app], 60000));
        packageGate('qualification-after-notarize-assessment-status', () => c.need(c.native('/usr/sbin/spctl', ['--status']) === 'assessments enabled'));
        packageGate('qualification-after-notarize-assessment', () => c.native('/usr/sbin/spctl', ['--assess', '--type', 'execute', app]));
        qualificationStage = 'qualification-package-builder';
        } catch (error) { rememberPackageFailure(error); throw error; }
      } };
    qualificationStage = 'qualification-package-builder';
    await builder.module.build({ config: configuration, projectDir: application,
      targets: builder.module.Platform.MAC.createTarget('dir', builder.module.Arch.arm64), publish: 'never' });
    const signedApp = path.join(outputDirectory, 'mac-arm64', 'Aglit AI.app');
    copiedResources(path.join(signedApp, 'Contents/Resources'), admitted, 'final'); const packed = packagedMain(signedApp, asar.module, mainBytes, manifest, 'final');
    packageGate('qualification-final-custody', () => custody.stable()); packageGate('qualification-final-staging', () => staging.stable());
    packageGate('qualification-final-frozen-source', () => frozen(input.toolingSourceCommit));
    packageGate('qualification-final-signature', () => c.native('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', '-R', c.publisher, signedApp]));
    packageGate('qualification-final-staple', () => c.native('/usr/bin/xcrun', ['stapler', 'validate', signedApp], 60000));
    const info = path.join(signedApp, 'Contents/Info.plist');
    packageGate('qualification-final-bundle-identity', () => c.need(c.native('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', info]) === 'ai.aglit.desktop' &&
      c.native('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleExecutable', info]) === 'Aglit AI'));
    qualificationStage = 'qualification-final-rename';
    const finalApp = path.join(candidate, 'Aglit AI.app'); c.need(!fs.existsSync(finalApp));
    c.native('/usr/bin/python3', ['-I', '-S', '-c',
      'import ctypes,sys; lib=ctypes.CDLL("/usr/lib/libSystem.B.dylib",use_errno=True); rename=lib.renamex_np; rename.argtypes=[ctypes.c_char_p,ctypes.c_char_p,ctypes.c_uint]; rename.restype=ctypes.c_int; sys.exit(0 if rename(sys.argv[1].encode(),sys.argv[2].encode(),4)==0 else 1)',
      signedApp, finalApp]);
    packageGate('qualification-final-sync', () => custody.sync(candidate));
    qualificationStage = 'qualification-final-receipt';
    const receipt = c.result({ kind: 'aglit-customer-mac-factory-qualification-build-receipt-v2', sourceCommit: input.toolingSourceCommit,
      materialSha256: input.materialSha256, mainSha256: packed.mainSha256, asarSha256: packed.asarSha256, archiveSha256: material.archive.sha256,
      helpers: Object.fromEntries(admitted.filter(row => row.name !== names[0]).map(row => [row.name, { sha256: row.sha256, bytes: row.size }])),
      capacityPolicy,
      esbuildVersion: esbuild.version, builderVersion: builder.version, electronVersion: electron.version,
      notarizerVersion: notarizer.version, asarVersion: asar.version, protobufVersion: protobuf.version,
      signedApp: finalApp, notarized: true, qualificationExecuted: false, distributionEligible: false }, 'receipt');
    writeNew(path.join(buildDirectory, 'build-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
    // Fixed native output accompanies the same candidate when the signed app is
    // transported to its original physical qualification host.
    writeNew(path.join(candidate, 'qualification-build-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
    packageGate('qualification-final-receipt-sync', () => { custody.sync(buildDirectory); custody.sync(candidate); custody.stable(); }); return receipt;
  } finally {
    try { if (esbuild) esbuild.module.stop(); staging.close(); custody.close(); }
    finally {
      for (const [key, value] of previousEnvironment) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  }
}

async function commandLine() {
  const argv = process.argv.slice(2);
  if (argv.length === 5 && argv[4] === '--worker') {
    options(argv.slice(0, 4)); const supervision = require('./build-supervision.cjs');
    await supervision.sendWorkerResult(await main(argv.slice(0, 4), true));
  } else process.stdout.write(JSON.stringify(await main(argv)) + '\n');
}
if (require.main === module) commandLine().catch(async error => {
  if (process.argv.at(-1) === '--worker') {
    await require('./build-supervision.cjs').reportBuildFailure(error, packageFailures.get(error) || qualificationStage, 'worker');
  }
  process.stderr.write('Native factory qualification build rejected; original inputs and owned partial outputs are preserved.\n'); process.exitCode = 1;
});
// Internal build-only primitives; importing this module never starts compilation.
const tooling = Object.freeze({ frozen, isolatedTool, bundleSourceClosure, copyHeld, writeNew, packagedMain });
module.exports = { main, options, tooling };
