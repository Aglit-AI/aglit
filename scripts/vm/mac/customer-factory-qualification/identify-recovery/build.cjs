#!/usr/bin/env node
'use strict';
// Private build tooling. A new seal is mandatory: never alters or launches the accepted app.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');
const { createRequire, builtinModules } = require('node:module');
const { execFileSync, spawnSync } = require('node:child_process');
const { hasHardenedCodeDirectory } = require('../../../../deploy/customer-mac-factory-bundle.cjs');
const c = require('../build-contract.cjs');
const { tooling: t } = require('../build.cjs');
const supervision = require('../build-supervision.cjs');
const buildSchema = require('./build-input.schema.json');
const recoverySchema = require('./recovery-input.schema.json');
const { describeSignedPayload } = require('./signed-payload.cjs');
const repo = path.resolve(__dirname, '../../../../..');
const desktop = path.join(repo, 'packages/desktop-app');
const flag = '--confirm-native-preserved-identify-build';
const helperNames = ['customer-tart-channel', 'customer-mac-vnc-client', 'customer-guest-desktop-observer', 'customer-tart-lifetime'];
const recoveryName = 'customer-identify-recovery.json';
const materialName = 'customer-mac-factory-qualification.json';
const reserve = 16 * 1024 ** 3;
let phase = 'qualification-inputs';
function options(argv) {
  c.need((argv.length === 2 || argv.length === 4) && argv[0] === '--input' && path.isAbsolute(argv[1]) && !/[\0\r\n]/.test(argv[1]));
  c.need(argv.length === 2 || argv[2] === '--build' && argv[3] === flag);
  return { input: argv[1], build: argv.length === 4 };
}
function closed(value, schema) { c.validate(value, schema); return value; }
function ownedAncestors(custody, file) {
  const home = os.userInfo().homedir;
  c.need(file === home || file.startsWith(home + path.sep));
  const relative = path.relative(home, file); custody.directory(home);
  let current = home;
  for (const name of relative.split(path.sep).filter(Boolean)) { current = path.join(current, name); custody.directory(current); }
}
function capacity(candidate, extra = 0) {
  const s = fs.statfsSync(candidate); const available = s.bavail * s.bsize;
  c.need(Number.isSafeInteger(available) && Number.isSafeInteger(extra) && extra >= 0 && available >= reserve + extra);
  return available;
}
function appBytes(app) {
  let total = 0; let count = 0;
  const visit = directory => {
    for (const name of fs.readdirSync(directory)) {
      c.need(++count <= 20000); const file = path.join(directory, name); const s = fs.lstatSync(file);
      c.need(s.uid === process.getuid());
      if (s.isSymbolicLink()) c.need(fs.realpathSync(file).startsWith(app + path.sep));
      else {
        c.need(!(s.mode & 0o022));
        if (s.isDirectory()) visit(file);
        else { c.need(s.isFile() && s.nlink === 1); total += s.size; c.need(total <= 2 * 1024 ** 3); }
      }
    }
  };
  visit(app); return total;
}
function signature(app, requireNotary = true) {
  c.native('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', '-R', c.publisher, app]);
  const details = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', app], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 65536 });
  c.need(!details.error && details.status === 0 && hasHardenedCodeDirectory(details.stderr.toString()));
  if (requireNotary) {
    c.native('/usr/bin/xcrun', ['stapler', 'validate', app], 60000);
    c.need(c.native('/usr/sbin/spctl', ['--status']) === 'assessments enabled');
    c.native('/usr/sbin/spctl', ['--assess', '--type', 'execute', app]);
  }
  const info = path.join(app, 'Contents/Info.plist');
  c.need(c.native('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', info]) === 'ai.aglit.desktop' &&
    c.native('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleExecutable', info]) === 'Aglit AI');
}
function resources(app, rows, historical = false) {
  const custody = new c.Custody();
  try {
    const directory = path.join(app, 'Contents/Resources'); custody.directory(directory);
    for (const row of rows) {
      const item = custody.file(path.join(directory, row.name), row.size);
      c.need(item.size === row.size && custody.hash(item) === row.sha256);
      if (helperNames.includes(row.name)) {
        if (historical && row.name === 'customer-tart-channel') c.signedPublisherHelper(item.file, true);
        else if (!historical && row.name === 'customer-tart-lifetime') c.signedCurrentLifetimeHelper(item.file);
        else c.signedHelper(item.file, row.name === 'customer-tart-lifetime');
      }
    }
    custody.stable();
  } finally { custody.close(); }
}
function assertOriginalApp(app, original, material, rows, custody) {
  const physicalAsar = custody.file(path.join(app, 'Contents/Resources/app.asar'), 2 * 1024 ** 2);
  c.need(custody.hash(physicalAsar) === original.asarSha256 && original.asarSha256 === material.originalAppAsarSha256);
  resources(app, rows, true); signature(app); custody.stable();
}
function heldTarget(custody, recovery, tart) {
  const profile = path.join(recovery.candidateRoot, 'native-profile');
  const directory = path.join(profile, 'customer-mac-factory-v1', recovery.restoreId);
  const clone = path.join(directory, 'tart/vms', recovery.vmId);
  ownedAncestors(custody, clone); custody.directory(clone, true);
  const bindings = [
    [path.join(directory, 'operation.json'), recovery.originalOperationSha256, 65536],
    [path.join(profile, 'customer-local-owner/installation-id'), recovery.installationIdFileSha256, 37],
    [path.join(clone, 'config.json'), recovery.configurationSha256, 65536],
    [path.join(clone, 'nvram.bin'), recovery.postFailedBootNvramSha256, 64 * 1024 ** 2],
    [path.join(clone, 'disk.img'), recovery.postFailedBootDiskSha256, 256 * 1024 ** 3],
  ];
  // Hash the actual stopped post-failure image once before sealing, not its pristine ancestor.
  const state = JSON.parse(execFileSync(tart, ['get', recovery.vmId, '--format', 'json'], {
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: os.userInfo().homedir, TART_HOME: path.join(directory, 'tart') },
    stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 65536 }).toString());
  c.need(state.State === 'stopped' && state.Running === false);
  for (const [file, digest, maximum] of bindings) {
    ownedAncestors(custody, path.dirname(file)); const item = custody.file(file, maximum, true); c.need(custody.hash(item) === digest);
  }
  custody.stable();
}
async function main(argv, worker = false) {
  const cli = options(argv); const custody = new c.Custody(); let esbuild;
  const environment = new Map();
  try {
    if (worker) await supervision.assertOwnedWorker({ repo, entry: __filename, input: cli.input });
    ownedAncestors(custody, path.dirname(cli.input));
    const inputBytes = custody.small(custody.file(cli.input, 65536, true));
    const input = closed(c.parse(inputBytes.toString()), buildSchema);
    c.need(process.platform === 'darwin' && process.arch === 'arm64' && process.getuid() > 0);
    const base = path.join(os.userInfo().homedir, '.aglit-ai/pipelines/artifacts');
    c.need(path.dirname(input.candidateDirectory) === base && /^customer-factory-identify-recovery-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(path.basename(input.candidateDirectory)));
    const candidate = input.candidateDirectory; ownedAncestors(custody, candidate); custody.directory(candidate, true);
    const inputs = path.join(candidate, 'native-inputs'); custody.directory(inputs, true);
    c.need(fs.readdirSync(inputs).join(',') === recoveryName);
    const recoveryItem = custody.file(path.join(inputs, recoveryName), 65536, true); const recoveryBytes = custody.small(recoveryItem);
    c.need(c.sha(recoveryBytes) === input.recoveryInputSha256);
    const recovery = closed(c.parse(recoveryBytes.toString()), recoverySchema);
    c.need(recovery.toolingSourceCommit === input.toolingSourceCommit && recovery.materialSha256 === input.materialSha256 &&
      recovery.originalAcceptanceReceiptSha256 === input.originalAcceptanceReceiptSha256 && path.dirname(recovery.candidateRoot) === base &&
      recovery.candidateRoot !== candidate && input.originalAcceptedApp === path.join(recovery.candidateRoot, 'Aglit AI.app'));
    ownedAncestors(custody, recovery.candidateRoot); custody.directory(recovery.candidateRoot, true);
    c.need(path.dirname(input.originalAcceptanceReceipt) === recovery.candidateRoot && /^retained-artifact-acceptance-[a-f0-9]{7,40}\.json$/.test(path.basename(input.originalAcceptanceReceipt)));
    const acceptedItem = custody.file(input.originalAcceptanceReceipt, 65536, true); const acceptedBytes = custody.small(acceptedItem);
    c.need(c.sha(acceptedBytes) === input.originalAcceptanceReceiptSha256);
    // This exact-hash-bound private operator receipt contains arrays; the closed resource parser deliberately does not.
    const accepted = JSON.parse(acceptedBytes.toString());
    c.need(accepted.kind === 'aglit-retained-qualification-artifact-acceptance-v1' && accepted.signedApp === input.originalAcceptedApp &&
      accepted.notarized === true && accepted.qualificationExecuted === false && accepted.distributionEligible === false &&
      accepted.materialSha256 === input.materialSha256 && accepted.asarSha256 === recovery.originalAppAsarSha256 && /^[a-f0-9]{40}$/.test(accepted.sourceCommit));
    const app = input.originalAcceptedApp; custody.directory(app); ownedAncestors(custody, path.join(app, 'Contents/Resources'));
    custody.file(path.join(app, 'Contents/Info.plist'), 65536); custody.file(path.join(app, 'Contents/MacOS/Aglit AI'), 256 * 1024 ** 2);
    const materialItem = custody.file(path.join(app, 'Contents/Resources', materialName), 65536); const materialBytes = custody.small(materialItem);
    c.need(c.sha(materialBytes) === input.materialSha256); const material = c.materialInput(materialBytes.toString());
    const expected = [material.transportHelperSha256, material.desktopPayload.vncHelperSha256, material.desktopPayload.observerSha256, material.lifetimeHelper.sha256];
    const rows = [{ ...materialItem, name: materialName, sha256: input.materialSha256 }, ...helperNames.map((name, index) => {
      const item = custody.file(path.join(app, 'Contents/Resources', name), 1048576); c.need(custody.hash(item) === expected[index]);
      if (name === 'customer-guest-desktop-observer') c.need(item.size === material.desktopPayload.observerBytes);
      if (name === 'customer-tart-lifetime') c.need(item.size === material.lifetimeHelper.bytes);
      if (name === 'customer-tart-channel') c.signedPublisherHelper(item.file, true);
      else c.signedHelper(item.file, name === 'customer-tart-lifetime');
      return { ...item, name, sha256: expected[index] };
    })];
    assertOriginalApp(app, accepted, recovery, rows, custody);
    // The old material/operation remains immutable. Select only the existing current
    // transport and corrected guardian for the new private diagnostic package.
    ownedAncestors(custody, path.dirname(input.transportHelperFile));
    const transportItem = custody.file(input.transportHelperFile, 1048576);
    c.need(custody.hash(transportItem) === recovery.transportHelperSha256);
    c.signedHelper(transportItem.file, true); custody.stable();
    const currentTransport = { ...transportItem, name: 'customer-tart-channel', sha256: recovery.transportHelperSha256 };
    ownedAncestors(custody, path.dirname(input.lifetimeHelperFile));
    const lifetimeItem = custody.file(input.lifetimeHelperFile, 1048576);
    c.need(custody.hash(lifetimeItem) === recovery.lifetimeHelperSha256);
    c.signedCurrentLifetimeHelper(lifetimeItem.file); custody.stable();
    const currentLifetime = { ...lifetimeItem, name: 'customer-tart-lifetime', sha256: recovery.lifetimeHelperSha256 };
    const tartApp = path.join(recovery.candidateRoot, 'tart.app'); custody.directory(tartApp);
    const tart = path.join(tartApp, 'Contents/MacOS/tart'); c.need(custody.hash(custody.file(tart, 256 * 1024 ** 2)) === recovery.tartSha256);
    c.native('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', '-R', '=identifier "com.github.cirruslabs.tart" and anchor apple generic and certificate leaf[subject.OU] = "9M2P8L4D89"', tartApp]);
    c.native('/usr/sbin/spctl', ['--assess', '--type', 'execute', tartApp]); c.need(/(?:^|\s)2\.32\.1(?:\s|$)/.test(c.native(tart, ['--version'])));
    c.need(!fs.existsSync(path.join(candidate, 'Aglit AI.app'))); t.frozen(input.toolingSourceCommit); custody.stable(); capacity(candidate);
    if (!cli.build) return closed({ kind: 'aglit-customer-mac-identify-recovery-build-plan-v1', sourceCommit: input.toolingSourceCommit,
      recoveryInputSha256: input.recoveryInputSha256, nativeExecuted: false, distributionEligible: false }, buildSchema.$defs.plan);
    const queues = supervision.admitCanonicalQueues(repo);
    if (!worker) return await supervision.runOwnedWorker({ repo, entry: __filename, input: cli.input, deadlineMs: 2700000 });
    heldTarget(custody, recovery, tart);
    c.need(!['SKIP_CODE_SIGNING', 'APPLE_SKIP_NOTARIZE'].some(key => (process.env[key] || '').trim()) && (process.env.CSC_IDENTITY_AUTO_DISCOVERY || '').toLowerCase() !== 'false');
    const directory = path.join(candidate, 'build-' + randomUUID()); fs.mkdirSync(directory, { mode: 0o700 }); custody.directory(directory, true);
    for (const name of ['cache', 'tmp']) fs.mkdirSync(path.join(directory, name), { mode: 0o700 });
    const tmp = path.join(directory, 'tmp'); const caches = path.join(directory, 'cache');
    for (const [key, value] of Object.entries({ TMPDIR: tmp, APP_BUILDER_TMP_DIR: tmp, ELECTRON_CACHE: path.join(caches, 'electron'), ELECTRON_BUILDER_CACHE: path.join(caches, 'electron-builder'), XDG_CACHE_HOME: path.join(caches, 'xdg'), AGLIT_LOW_RESOURCE_LOCK_ROOT: queues.finiteRoot })) {
      if (key.endsWith('CACHE') || key === 'XDG_CACHE_HOME') fs.mkdirSync(value, { mode: 0o700 });
      environment.set(key, process.env[key]); process.env[key] = value;
    }
    phase = 'qualification-dependencies';
    esbuild = t.isolatedTool('esbuild'); const builder = t.isolatedTool('electron-builder', '26.15.3'); const electron = t.isolatedTool('electron');
    const notarizer = t.isolatedTool('@electron/notarize'); const asar = t.isolatedTool('@electron/asar'); const protobuf = t.isolatedTool('protobufjs');
    c.need(typeof asar.module.createPackage === 'function' && typeof asar.module.getRawHeader === 'function' && typeof notarizer.module.notarize === 'function');
    phase = 'qualification-bundle';
    const bundled = await esbuild.module.build({ entryPoints: [path.join(__dirname, 'main.ts')], bundle: true, platform: 'node', target: 'node22', format: 'cjs', write: false, outfile: 'main.js', absWorkingDir: repo, external: ['electron', 'original-fs'], metafile: true, sourcemap: false, minify: false, logLevel: 'silent' });
    c.need(bundled.outputFiles.length === 1); const nativeModules = new Set(builtinModules.flatMap(name => [name, 'node:' + name]));
    for (const output of Object.values(bundled.metafile.outputs)) for (const item of output.imports) if (item.external) c.need(item.path === 'electron' || item.path === 'original-fs' || nativeModules.has(item.path));
    t.bundleSourceClosure(bundled.metafile, protobuf); t.frozen(input.toolingSourceCommit); custody.stable();
    const application = path.join(directory, 'application'); fs.mkdirSync(application, { mode: 0o700 });
    const mainBytes = bundled.outputFiles[0].contents; const sourcePackage = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json')));
    const packageManifest = { name: 'aglit-customer-mac-identify-recovery', version: sourcePackage.version, main: 'main.js', productName: 'Aglit AI', description: 'Private retained Mac identify diagnostic', author: 'Aglit AI, Inc.' };
    const packageBytes = Buffer.from(JSON.stringify(packageManifest) + '\n');
    t.writeNew(path.join(application, 'main.js'), mainBytes); t.writeNew(path.join(application, 'package.json'), packageBytes);
    custody.directory(application, true);
    c.need(custody.hash(custody.file(path.join(application, 'main.js'), 2 * 1048576, true)) === c.sha(mainBytes) &&
      custody.hash(custody.file(path.join(application, 'package.json'), 65536, true)) === c.sha(packageBytes));
    const copy = path.join(directory, 'Aglit AI.app'); capacity(candidate, appBytes(app)); phase = 'qualification-package';
    c.native('/usr/bin/ditto', [app, copy], 300000); signature(copy); assertOriginalApp(app, accepted, recovery, rows, custody);
    const resourcesPath = path.join(copy, 'Contents/Resources'); const newAsar = path.join(resourcesPath, 'app.asar');
    // Remove only the copied app's previous staple ticket before its new seal.
    const previousTicket = path.join(copy, 'Contents/CodeResources');
    if (fs.existsSync(previousTicket)) {
      const ticket = fs.lstatSync(previousTicket);
      c.need(ticket.isFile() && !ticket.isSymbolicLink() && ticket.uid === process.getuid() && ticket.nlink === 1 &&
        !(ticket.mode & 0o022) && ticket.size > 0 && ticket.size <= 1048576 && fs.realpathSync(previousTicket) === previousTicket);
      fs.unlinkSync(previousTicket);
    }
    // Normal packaging into a distinct unsigned output, followed by a new parent seal.
    fs.unlinkSync(newAsar); await asar.module.createPackage(application, newAsar); fs.chmodSync(newAsar, 0o644);
    resources(copy, rows, true);
    fs.unlinkSync(path.join(resourcesPath, 'customer-tart-channel'));
    t.copyHeld(transportItem, path.join(resourcesPath, 'customer-tart-channel'), 0o755);
    fs.unlinkSync(path.join(resourcesPath, 'customer-tart-lifetime'));
    t.copyHeld(lifetimeItem, path.join(resourcesPath, 'customer-tart-lifetime'), 0o755);
    t.copyHeld(recoveryItem, path.join(resourcesPath, recoveryName), 0o600);
    const info = path.join(copy, 'Contents/Info.plist'); const header = asar.module.getRawHeader(newAsar); c.need(typeof header.headerString === 'string');
    const integrity = createHash('sha256').update(header.headerString).digest('hex');
    execFileSync('/usr/bin/python3', ['-I', '-S', '-c', 'import plistlib,sys; p=sys.argv[1]; d=plistlib.load(open(p,"rb")); d["ElectronAsarIntegrity"]={"Resources/app.asar":{"algorithm":"SHA256","hash":sys.argv[2]}}; f=open(p,"wb"); plistlib.dump(d,f); f.flush(); import os; os.fsync(f.fileno()); f.close()', info, integrity], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 65536 });
    const allRows = [...rows.map(row => row.name === 'customer-tart-channel' ? currentTransport : row.name === 'customer-tart-lifetime' ? currentLifetime : row), { ...recoveryItem, name: recoveryName, sha256: input.recoveryInputSha256 }];
    resources(copy, allRows); t.packagedMain(copy, asar.module, mainBytes, packageManifest, 'before-sign'); custody.stable();
    phase = 'qualification-native-sign';
    const requireBuilder = createRequire(require.resolve('electron-builder/package.json', { paths: [desktop] })); const sign = requireBuilder('app-builder-lib/out/codeSign/macCodeSign').sign;
    const pinned = new Set(helperNames.map(name => path.join(resourcesPath, name)));
    await sign({ app: copy, platform: 'darwin', type: 'distribution', version: electron.version, identity: 'Developer ID Application: Aglit AI, Inc. (8DVJD3J343)', identityValidation: true, strictVerify: true, preAutoEntitlements: false,
      ignore: file => pinned.has(file), optionsForFile: file => ({ hardenedRuntime: true, entitlements: path.join(desktop, file === copy ? 'entitlements.mac.plist' : 'entitlements.mac.inherit.plist') }) });
    resources(copy, allRows); t.packagedMain(copy, asar.module, mainBytes, packageManifest, 'after-signing'); custody.stable();
    // This fixed canonical stage stops after physical signing. Notary continuation
    // and physical acceptance consume a hash-held package; no final rename here.
    signature(copy, false); resources(copy, allRows); const packed = t.packagedMain(copy, asar.module, mainBytes, packageManifest, 'final');
    const sealed = new c.Custody();
    try {
      sealed.directory(copy); sealed.directory(path.join(copy, 'Contents')); sealed.directory(resourcesPath);
      sealed.directory(path.join(copy, 'Contents/MacOS')); sealed.directory(path.join(copy, 'Contents/_CodeSignature'));
      const hash = (file, maximum) => sealed.hash(sealed.file(file, maximum));
      const sealedPayload = {
        packageJsonSha256: c.sha(packageBytes),
        infoPlistSha256: hash(info, 65536),
        executableSha256: hash(path.join(copy, 'Contents/MacOS/Aglit AI'), 256 * 1024 ** 2),
        codeResourcesSha256: hash(path.join(copy, 'Contents/_CodeSignature/CodeResources'), 16 * 1024 ** 2),
        transportHelperSha256: recovery.transportHelperSha256, vncHelperSha256: expected[1], observerHelperSha256: expected[2], lifetimeHelperSha256: recovery.lifetimeHelperSha256,
      };
      hash(newAsar, 2 * 1024 ** 2);
      for (const row of allRows) c.need(hash(path.join(resourcesPath, row.name), row.size) === row.sha256);
      assertOriginalApp(app, accepted, recovery, rows, custody); t.frozen(input.toolingSourceCommit); custody.stable(); sealed.stable();
      const signedPayload = describeSignedPayload(copy);
      c.need(/^[a-f0-9]{64}$/.test(signedPayload.sha256) && Number.isSafeInteger(signedPayload.bytes) && signedPayload.bytes > 0 && signedPayload.ticket === null);
      const archive = path.join(directory, 'signed-package.zip'); c.need(!fs.existsSync(archive));
      // Worst-case ZIP storage can exceed raw bytes slightly; preserve reserve
      // for an uncompressed copy plus bounded ZIP/resource-fork overhead.
      capacity(candidate, signedPayload.bytes + 64 * 1024 ** 2);
      phase = 'qualification-package';
      c.native('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', copy, archive], 300000);
      fs.chmodSync(archive, 0o600); const archiveItem = custody.file(archive, 3 * 1024 ** 3, true);
      const archiveBinding = { file: archive, sha256: custody.hash(archiveItem), bytes: archiveItem.size };
      fs.fsyncSync(archiveItem.fd); signature(copy, false); resources(copy, allRows);
      t.packagedMain(copy, asar.module, mainBytes, packageManifest, 'final'); sealed.stable();
      c.need(describeSignedPayload(copy).sha256 === signedPayload.sha256);
      assertOriginalApp(app, accepted, recovery, rows, custody); t.frozen(input.toolingSourceCommit); custody.stable(); capacity(candidate);
      const toolVersions = Object.fromEntries([esbuild, builder, electron, notarizer, asar, protobuf].map((item, index) => [['esbuild', 'electron-builder', 'electron', '@electron/notarize', '@electron/asar', 'protobufjs'][index], item.version]));
      const receipt = closed({ kind: 'aglit-customer-mac-identify-recovery-signed-package-v1', sourceCommit: input.toolingSourceCommit,
        buildInputSha256: c.sha(inputBytes), signedTreeSha256: signedPayload.sha256, originalAcceptanceReceiptSha256: input.originalAcceptanceReceiptSha256,
        originalAsarSha256: accepted.asarSha256, recoveryInputSha256: input.recoveryInputSha256, materialSha256: input.materialSha256,
        mainSha256: packed.mainSha256, asarSha256: packed.asarSha256, signedApp: copy, archive: archiveBinding, sealedPayload, toolVersions,
        copiedAcceptedRuntime: true, notarized: false, nativeExecuted: false, qualificationExecuted: false, distributionEligible: false }, buildSchema.$defs.receipt);
      t.writeNew(path.join(directory, 'signed-package-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
      custody.sync(directory); custody.stable(); sealed.stable(); return receipt;
    } finally { sealed.close(); }
  } finally {
    try { if (esbuild) esbuild.module.stop(); custody.close(); }
    finally { for (const [key, value] of environment) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
  }
}
async function commandLine() {
  const argv = process.argv.slice(2);
  if (argv.length === 5 && argv[4] === '--worker') { options(argv.slice(0, 4)); await supervision.sendWorkerResult(await main(argv.slice(0, 4), true)); }
  else process.stdout.write(JSON.stringify(await main(argv)) + '\n');
}
if (require.main === module) commandLine().catch(async error => {
  if (process.argv.at(-1) === '--worker') await supervision.reportBuildFailure(error, phase, 'worker');
  process.stderr.write('Private identify recovery packaging rejected; original artifact and target remain preserved.\n'); process.exitCode = 1;
});
module.exports = { main, options };
