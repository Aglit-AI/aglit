'use strict';
// Custody belongs only to a fresh publication copy, never the selected build.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const files = require('./package-receipt-files.cjs');
const { assetNames, releaseAssetNames, parseReceipt, updater } = require('./github-package-contract.cjs');
const LIMIT = Object.freeze({ pending: 8, pendingBytes: 16 * 1024 ** 3, capsules: 4096, reserve: 10000000000, asset: 2 * 1024 ** 3, nativeChildren: 32 });
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const json = value => Buffer.from(JSON.stringify(value) + '\n');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stat = file => fs.lstatSync(file, { bigint: true });
const identity = s => [s.dev, s.ino, s.mode, s.uid, s.gid, s.nlink, s.size, s.birthtimeNs, s.mtimeNs, s.ctimeNs].map(String);
const directoryIdentity = s => [s.dev, s.ino, s.mode, s.uid, s.gid, s.birthtimeNs].map(String);
const need = (value, reason) => { if (!value) throw Error(reason); };
function capture(program, args, maximum = 8 * 1024 ** 2, timeout = 10000) {
  const r = spawnSync(program, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, maxBuffer: maximum,
    env: { PATH: process.env.PATH, LANG: 'C', LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' } });
  need(!r.error && !r.signal && r.status === 0 && !r.stderr && typeof r.stdout === 'string' && Buffer.byteLength(r.stdout) < maximum, 'publication-native-inventory-unavailable');
  return r.stdout;
}
function freeBytes(root) { const s = fs.statfsSync(root, { bigint: true }); return s.bavail * s.bsize; }
function revision(root) { const value = capture('git', ['-C', root, 'rev-parse', 'HEAD'], 4096).trim(); need(/^[a-f0-9]{40}$/.test(value), 'publication-source-unavailable'); return value; }
function tooling() {
 const names=['pipeline-storage-paths.cjs', 'package-publication-stage.cjs', 'clone-package-publication-asset.py', 'github-package-release.cjs', 'release-privacy-policy.cjs','github-release-publisher.cjs','github-release-publisher.schema.json', 'host-release-privacy.cjs', 'pipeline-output-volume.py', 'package-receipt-files.cjs', 'package-publication-owner.cjs', 'package-publication-owner.schema.json', 'package-publication-windows-owner.ps1', 'package-native-publication.schema.json', 'package-publication-windows-retirement.cjs', 'package-publication-windows-retirement.schema.json', 'package-publication-windows-retirement.ps1', 'README-package-publication-windows-retirement.md'].concat(process.platform === 'darwin' ? ['package-source-policy.cjs','package-source-admission.schema.json','package-mac-publication-source-policy.schema.json'] : []).concat(process.platform === 'win32' ? ['package-source-policy.cjs', 'package-source-admission.schema.json', 'package-windows-publication-source-policy.schema.json', 'windows-inactive-publication-retention.cjs', 'windows-inactive-publication-retention.schema.json', 'windows-publication-stage-budget.cjs', 'windows-publication-stage-budget.schema.json', 'package-release-inputs.cjs', 'retire-closed-package-publication.cjs', 'retire-closed-windows-package-publication.cjs', 'retire-closed-windows-package-publication.ps1', 'retire-closed-windows-package-publication.schema.json'] : []);
 if(process.platform==='win32')require('./package-release-inputs.cjs').assertWindowsToolInputCoverage(names.map(name=>'scripts/deploy/'+name));
 return Object.fromEntries(names.map(name=>[name,files.hash(fs.readFileSync(path.join(__dirname,name)))]));
}
function processRows() {
  const rows = new Map();
  for (const line of capture('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,uid=,lstart=,command=']).split('\n').filter(Boolean)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/.exec(line);
    need(m && !rows.has(Number(m[1])), 'publication-native-process-incomplete');
    rows.set(Number(m[1]), { pid: Number(m[1]), parent: Number(m[2]), group: Number(m[3]), uid: Number(m[4]), birth: m[5], command: m[6] });
  }
  need(rows.has(process.pid), 'publication-native-process-incomplete'); return rows;
}
function device(root) {
  const volume = JSON.parse(capture('/usr/bin/python3', [path.join(__dirname, 'pipeline-output-volume.py'), root], 4096)).volumeUuid;
  const hardware = /"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"/.exec(capture('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], 1024 ** 2))?.[1];
  need(UUID.test(volume) && hardware && UUID.test(hardware.toLowerCase()), 'publication-native-device-unavailable');
  return { volume, hardware: hardware.toUpperCase(), uid: process.getuid() };
}
function closed(record, failed = false) {
  const rows = processRows(), owner = rows.get(process.pid);
  need(owner.birth === record.owner.birth && owner.uid === record.owner.uid && record.owner.pid === process.pid, 'publication-owner-changed');
  need(record.nativeChildren.length > 0 && record.nativeChildren.every(r => (r.status === 0 || failed && Number.isSafeInteger(r.status) && r.status > 0 && r.status <= 255) && !r.error && !r.signal && r.isolatedProcessGroup === true && r.groupAbsent === true && Number.isSafeInteger(r.pid) && r.pid > 1 && !rows.has(r.pid) && ![...rows.values()].some(row => row.group === r.pid)), 'publication-native-child-unclosed');
  for (const row of rows.values()) if (row.pid !== process.pid) need(!row.command.includes(record.workspace), 'publication-native-process-present');
  const output = capture('/usr/sbin/lsof', ['-nP', '-Fpcfn'], 32 * 1024 ** 2, 15000); let pid;
  for (const line of output.split('\n').filter(Boolean)) {
    if (line[0] === 'p') { need(/^p\d+$/.test(line), 'publication-native-open-incomplete'); pid = Number(line.slice(1)); }
    else if (line[0] === 'n') { need(pid !== undefined, 'publication-native-open-incomplete'); const name = line.slice(1); if (pid !== process.pid) need(name !== record.workspace && !name.startsWith(record.workspace + path.sep), 'publication-native-reference-present'); }
  }
}
function pendingWindows(root, names, deadline, exclusiveCopy) {
  const budget = () => need(Date.now() < deadline, 'publication-stage-accounting-budget');
  const custody = require('./customer-controller-windows-custody.cjs'), originals = [];
  const rootIdentity = directoryIdentity(stat(root));
  const capsules = names.map(id => {
    budget(); need(UUID.test(id), 'publication-stage-unknown-capsule');
    const file = path.join(root, id); files.canonical(file); const s = stat(file);
    need(s.isDirectory() && !s.isSymbolicLink(), 'Original package evidence directory required');
    return { id, file, identity: directoryIdentity(s) };
  });
  for (let offset = 0; offset < capsules.length; offset += 256) {
    budget(); custody.admitWindowsDirectoryBatch(capsules.slice(offset, offset + 256).map(row => row.file), true); budget();
  }
  function read(paths, reason) {
    const contents = [];
    for (let offset = 0; offset < paths.length; offset += 256) {
      budget(); const selected = paths.slice(offset, offset + 256);
      const rows = selected.map(file => {
        files.canonical(file); let s;
        try { s = stat(file); } catch (error) { if (error.code === 'ENOENT') throw Error(reason); throw error; }
        need(s.isFile() && !s.isSymbolicLink() && s.nlink === 1n && s.size > 0n && s.size <= 65536n, 'Private original package receipt required');
        return { file, identity: identity(s) };
      });
      const bytes = custody.heldPrivateWindowsBatch(selected, 65536); budget();
      need(bytes.length === rows.length, 'publication-stage-unknown-custody');
      for (const row of rows) need(same(identity(stat(row.file)), row.identity), 'Package evidence changed');
      originals.push(...rows); contents.push(...bytes);
    }
    return contents;
  }
  const operations = read(capsules.map(row => path.join(row.file, 'operation.json')), 'publication-stage-unknown-custody');
  let count = 0, bytes = 0, physical = 0; const cleaned = [], retained = [], reconciled = [];
  const retention = require('./windows-inactive-publication-retention.cjs');
  for (const [index, original] of operations.entries()) {
    budget(); const capsule = capsules[index], r = JSON.parse(original);
    need(r.kind === 'aglit-package-publication-stage-v1' && r.version === 1 && r.id === capsule.id && Number.isSafeInteger(r.reservedBytes) && r.reservedBytes > 0 && r.reservedBytes <= 3 * LIMIT.asset + 65536 && ['preparing', 'staging', 'sealed', 'publication-pending', 'published', 'cleanup-deferred', 'cleaned', 'attention', 'reservation-reconciled'].includes(r.state), 'publication-stage-unknown-custody');
    if(r.state==='reservation-reconciled')reconciled.push({...capsule,original});
    else if (r.state !== 'cleaned') {
      // Retention never frees byte reservations or grants continuation authority.
      count++; physical++; bytes += r.reservedBytes;
      const proof = path.join(capsule.file, retention.LEAF);
      if (fs.existsSync(proof)) retained.push({ proof, original, id: capsule.id });
    }
    else cleaned.push({ ...capsule, completionSha256: r.completionSha256 });
  }
  const retentionProofs = read(retained.map(row => row.proof), 'publication-stage-retention-unavailable');
  for (const [index, proof] of retentionProofs.entries()) {
    budget(); const row = retained[index];
    if (retention.qualified(proof, row.original, row.id)) count--;
  }
  const completions = read(cleaned.map(row => path.join(row.file, 'completion.json')), 'publication-stage-completion-unavailable');
  for (const [index, completed] of completions.entries()) {
    budget(); need(cleaned[index].completionSha256 && files.hash(completed) === cleaned[index].completionSha256, 'publication-stage-completion-unavailable');
    const receipt = JSON.parse(completed); need(receipt.kind === 'aglit-package-publication-stage-complete-v1' && receipt.id === cleaned[index].id, 'publication-stage-completion-unavailable');
  }
  for(const row of reconciled){
    budget();const [before,receipt]=read(['operation-before-reconciliation.json','reconciliation.json'].map(leaf=>path.join(row.file,leaf)),'publication-stage-reconciliation-unavailable');
    require('./retire-closed-windows-package-publication.cjs').verifyReconciliation(before,row.original,receipt,row.id);budget();
  }
  need(same(directoryIdentity(stat(root)), rootIdentity) && same(fs.readdirSync(root).filter(name => name !== '.admission-lock').sort(), names.slice().sort()), 'publication-stage-census-changed');
  for (const row of capsules) { files.canonical(row.file); need(same(directoryIdentity(stat(row.file)), row.identity), 'publication-stage-census-changed'); }
  for (const row of originals) need(same(identity(stat(row.file)), row.identity), 'Package evidence changed');
  // Count-only retention never makes an existing physical copy reusable.
  if (exclusiveCopy) need(physical === 0, 'publication-stage-existing-copy');
  budget(); return { count, bytes };
}
function pending(root, exclusiveCopy = false) {
  const deadline = Date.now() + 30000;
  const names = fs.readdirSync(root).filter(name => name !== '.admission-lock');
  need(names.length < LIMIT.capsules, 'publication-stage-capsule-bound'); let count = 0, bytes = 0;
  if (process.platform === 'win32') return pendingWindows(root, names, deadline, exclusiveCopy);
  for (const id of names) {
    need(Date.now() < deadline, 'publication-stage-accounting-budget');
    need(UUID.test(id), 'publication-stage-unknown-capsule'); const capsule = path.join(root, id); files.directory(capsule, true);
    const original = files.read(path.join(capsule, 'operation.json')); need(original, 'publication-stage-unknown-custody');
    const r = JSON.parse(original.bytes);
    need(r.kind === 'aglit-package-publication-stage-v1' && r.version === 1 && r.id === id && Number.isSafeInteger(r.reservedBytes) && r.reservedBytes > 0 && r.reservedBytes <= 3 * LIMIT.asset + 65536 && ['preparing', 'staging', 'sealed', 'publication-pending', 'published', 'cleanup-deferred', 'cleaned', 'attention'].includes(r.state), 'publication-stage-unknown-custody');
    // Admission reserves the full original bytes even when native clones share blocks.
    if (r.state !== 'cleaned') { count++; bytes += r.reservedBytes; }
    else {
      const completed = files.read(path.join(capsule, 'completion.json'));
      need(r.completionSha256 && completed?.sha256 === r.completionSha256, 'publication-stage-completion-unavailable');
      const receipt = JSON.parse(completed.bytes); need(receipt.kind === 'aglit-package-publication-stage-complete-v1' && receipt.id === id, 'publication-stage-completion-unavailable');
    }
  }
  return { count, bytes };
}
async function prepareOriginal({ sourceRoot, directory, packageName, platform, version, source, home = os.homedir() }) {
  need(['darwin', 'win32'].includes(process.platform) && (process.platform === 'darwin' ? platform === 'mac' : platform === 'win'), 'publication-native-platform-required');
  need(/^[a-f0-9]{40}$/.test(source), 'publication-source-required');
  const names = assetNames(version, platform, packageName); files.directory(sourceRoot); files.directory(directory); files.directory(home);
  const windowsRetirement = process.platform === 'win32' ? require('./package-publication-windows-retirement.cjs') : null;
  const retirementToken = windowsRetirement?.preflight({ sourceRoot, directory, packageName, platform, version, source });
  if (windowsRetirement) need(retirementToken && typeof retirementToken === 'object' && !Array.isArray(retirementToken) && typeof retirementToken.then !== 'function', 'publication-windows-retirement-preflight');
  const inputs = await files.holdAssets(directory, names, LIMIT.asset); let unlock, stageBudget;
  try {
    if (process.platform === 'win32') stageBudget = require('./windows-publication-stage-budget.cjs').admit(sourceRoot);
    const reservedBytes = inputs.assets.reduce((n, row) => n + row.size, 65536);
    const artifacts = path.join(home, '.aglit-ai', 'pipelines', 'release-artifacts'); files.canonical(artifacts); fs.mkdirSync(artifacts, { recursive: true, mode: 0o700 }); files.directory(artifacts);
    const root = path.join(artifacts, '.package-publication-staging'); await files.privateDirectory(root);
    const lock = path.join(root, '.admission-lock'); files.exclusiveDirectory(lock);
    const lockFile = path.join(lock, 'owner.json'); files.exclusive(lockFile, json({ kind: 'aglit-publication-admission-v1', pid: process.pid })); const lockOriginal = files.read(lockFile), lockIdentity = directoryIdentity(stat(lock));
    unlock = () => { files.unchanged(lockFile, lockOriginal); need(same(directoryIdentity(stat(lock)), lockIdentity) && fs.readdirSync(lock).join(',') === 'owner.json', 'publication-stage-lock-changed'); fs.unlinkSync(lockFile); fs.rmdirSync(lock); files.syncDirectory(root); };
    const usage = pending(root, process.platform === 'win32');
    if (stageBudget) stageBudget.assertCapacity(usage, reservedBytes);
    else need(usage.count < LIMIT.pending && usage.bytes + reservedBytes <= LIMIT.pendingBytes, 'publication-stage-pending-capacity');
    const release = path.join(require('./pipeline-storage-paths.cjs').buildRoot(home),'staging',packageName+'-'+platform); files.canonical(release); fs.mkdirSync(release, { recursive: true, mode: 0o700 }); files.directory(release);
    need(freeBytes(release) >= BigInt(LIMIT.reserve + reservedBytes), 'publication-stage-disk-capacity');
    stageBudget?.verify();
    const id = crypto.randomUUID(), capsule = path.join(root, id), workspace = require('./pipeline-storage-paths.cjs').publicationWorkspace(packageName,platform,id,home), output = path.join(workspace, 'artifacts');
    files.exclusiveDirectory(capsule);
    const nativeDevice = process.platform === 'darwin' ? device(release) : null;
    const owner = process.platform === 'darwin' ? processRows().get(process.pid) : { pid: process.pid, parent: process.ppid, uid: null, birth: null };
    let record = { kind: 'aglit-package-publication-stage-v1', version: 1, id, packageName, platform, releaseVersion: version, requestedSource: source, sourceRoot, sourceRevision: revision(sourceRoot), sourceIdentity: directoryIdentity(stat(sourceRoot)), tooling: tooling(), device: nativeDevice, owner: { pid: owner.pid, parentPid: owner.parent, uid: owner.uid, birth: owner.birth }, originalDirectory: directory, originalAssets: inputs.assets, workspace, output, reservedBytes, state: 'preparing', createdAt: new Date().toISOString(), nativeChildren: [], nativeDescendantClosureVerified: false };
    if (stageBudget?.evidence) record.stageBudget = stageBudget.evidence;
    const evidence = path.join(capsule, 'operation.json'); files.exclusive(evidence, json(record)); let expected = files.read(evidence), cleanupEligible = true;
    function update(fields) { const next = { ...record, ...fields }; files.replace(evidence, json(next), expected); record = next; expected = files.read(evidence); }
    function run(program, args, options) {
      const isolatedProcessGroup = process.platform === 'darwin';
      const result = spawnSync(program, args, { ...options, detached: isolatedProcessGroup });
      let groupAbsent = false;
      if (isolatedProcessGroup && Number.isSafeInteger(result.pid) && result.pid > 1) {
        try { groupAbsent = ![...processRows().values()].some(row => row.pid === result.pid || row.group === result.pid); }
        catch { /* An incomplete native census protects the staging payload. */ }
      }
      try {
        need(record.nativeChildren.length < LIMIT.nativeChildren, 'publication-native-child-bound');
        update({ nativeChildren: [...record.nativeChildren, { pid: result.pid ?? null, status: result.status ?? null, signal: result.signal || null, error: Boolean(result.error), isolatedProcessGroup, groupAbsent }] });
      } catch { cleanupEligible = false; }
      return result;
    }
    files.exclusiveDirectory(workspace); files.exclusiveDirectory(output);
    update({ state: 'staging', workspaceIdentity: directoryIdentity(stat(workspace)), outputIdentity: directoryIdentity(stat(output)) });
    if (windowsRetirement) {
      const binding = windowsRetirement.capture(retirementToken, record, evidence);
      need(binding && typeof binding === 'object' && !Array.isArray(binding) && typeof binding.then !== 'function', 'publication-windows-retirement-capture');
      update({ windowsRetirement: binding });
    }
    stageBudget?.verify(); unlock(); unlock = null;
    for (const name of names) {
      inputs.assertUnchanged();
      if (process.platform === 'darwin') {
        const result = run('/usr/bin/python3', [path.join(__dirname, 'clone-package-publication-asset.py'), path.join(directory, name), path.join(output, name)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 4096, env: { PATH: process.env.PATH, LANG: 'C', LC_ALL: 'C' } });
        need(!result.error && !result.signal && result.status === 0 && !result.stderr, 'publication-native-clone-unavailable');
        const cloned = JSON.parse(result.stdout); need(cloned.kind === 'aglit-publication-native-clone-v1' && cloned.cloned && cloned.fullCopyFallback === false && cloned.logicalBytes === inputs.assets.find(row => row.name === name).size, 'publication-native-clone-unavailable');
      } else fs.copyFileSync(path.join(directory, name), path.join(output, name), fs.constants.COPYFILE_EXCL);
      inputs.assertUnchanged();
    }
    const copiedFiles = [];
    const copied = await files.holdAssets(output, names, LIMIT.asset);
    try { need(same(copied.assets, inputs.assets), 'publication-stage-copy-changed'); inputs.assertUnchanged(); copied.assertUnchanged(); copiedFiles.push(...copied.assets.map(row => ({ ...row, identity: identity(stat(path.join(output, row.name))) }))); copied.assertUnchanged(); } finally { copied.close(); }
    let sealed = false;
    const terminalFailure = Symbol('owned-terminal-publication-failure');
    const handle = {
      workspace, directory: output, evidence,
      observes(args, options) { return args.some(value => typeof value === 'string' && (value === workspace || value.startsWith(workspace + path.sep))) || options?.cwd === workspace || options?.cwd === output; },
      run,
      async seal(receipt) {
        parseReceipt(receipt); need(receipt.package === packageName && receipt.platform === platform && receipt.version === version && receipt.sourceCommit === source && same(receipt.assets.map(({ name, size, sha256 }) => ({ name, size, sha256 })), record.originalAssets), 'publication-stage-receipt-changed');
        need(stat(path.join(output, `github-release-${platform}.json`)).size <= 65536n && stat(path.join(output, platform === 'mac' ? 'latest-mac.yml' : 'latest.yml')).size <= 16384n, 'publication-stage-metadata-bound');
        const held = await files.holdAssets(output, releaseAssetNames(version, platform, packageName), LIMIT.asset);
        try {
          need(fs.readFileSync(path.join(output, `github-release-${platform}.json`), 'utf8') === JSON.stringify(receipt) + '\n' && fs.readFileSync(path.join(output, platform === 'mac' ? 'latest-mac.yml' : 'latest.yml'), 'utf8') === updater(receipt), 'publication-stage-metadata-changed');
          held.assertUnchanged();
          update({ state: 'sealed', assets: held.assets, outputFiles: held.assets.map(row => ({ ...row, identity: identity(stat(path.join(output, row.name))) })) }); sealed = true;
        } finally { held.close(); }
      },
      pending() { update({ state: 'publication-pending' }); },
      async complete(published, terminal) {
        const failed = terminal === terminalFailure;
        // Cleanup failure must never turn a proven publication into an upload retry.
        let disposition = 'preserved', reason = 'publication-stage-cleanup-unavailable';
        try {
          if (failed) {
            // A failed verifier has closed just as definitively as a successful
            // child. Retire only our disposable copies; the original build and
            // capsule diagnostics remain available for a fresh deployment.
            need(process.platform === 'darwin' && cleanupEligible, 'publication-failed-stage-custody-unavailable');
            if (!sealed) {
              need(same(fs.readdirSync(output).sort(), names.slice().sort()), 'publication-stage-unknown-output');
              const held = await files.holdAssets(output, names, LIMIT.asset);
              try {
                need(same(held.assets, record.originalAssets) && copiedFiles.every(row => same(identity(stat(path.join(output, row.name))), row.identity)), 'publication-stage-copy-changed');
                held.assertUnchanged();
                update({ state: 'attention', assets: held.assets, outputFiles: copiedFiles });
              } finally { held.close(); }
            } else update({ state: 'attention' });
          } else {
            need(sealed && published?.published === true && published.package === packageName && published.platform === platform && published.version === version && published.sourceCommit === source, 'publication-stage-success-unavailable');
            update({ state: 'published', publication: published, publishedAt: new Date().toISOString() });
          }
          if (windowsRetirement) {
            need(cleanupEligible, 'publication-stage-custody-incomplete');
            const result = windowsRetirement.complete(retirementToken, record, expected, published);
            need(result && typeof result === 'object' && !Array.isArray(result) && same(Object.keys(result).sort(), ['completionSha256', 'disposition', 'reason']) && result.disposition === 'removed' && result.reason === 'published-owned-windows-stage-closed' && typeof result.completionSha256 === 'string' && /^[a-f0-9]{64}$/.test(result.completionSha256), 'publication-windows-retirement-incomplete');
            const completed = files.read(path.join(capsule, 'completion.json'));
            need(completed?.sha256 === result.completionSha256, 'publication-stage-completion-unavailable');
            const receipt = JSON.parse(completed.bytes); need(receipt.kind === 'aglit-package-publication-stage-complete-v1' && receipt.id === id, 'publication-stage-completion-unavailable');
            update({ state: 'cleaned', completionSha256: result.completionSha256 });
            return { disposition: result.disposition, reason: result.reason, evidence };
          }
          need(process.platform === 'darwin', 'publication-windows-retirement-unqualified'); need(cleanupEligible, 'publication-stage-custody-incomplete');
          const deadline = Date.now() + 90000;
          const revalidate = remaining => {
            need(Date.now() < deadline, 'publication-stage-cleanup-budget');
            files.unchanged(evidence, expected); files.directory(capsule, true); files.directory(workspace, true); files.directory(output, true);
            need(same(device(release), record.device) && revision(sourceRoot) === record.sourceRevision && same(tooling(), record.tooling) && same(directoryIdentity(stat(sourceRoot)), record.sourceIdentity) && same(directoryIdentity(stat(workspace)), record.workspaceIdentity) && same(directoryIdentity(stat(output)), record.outputIdentity), 'publication-stage-original-identity-changed');
            need(same(fs.readdirSync(output).sort(), remaining.slice().sort()), 'publication-stage-unknown-output'); closed(record, failed);
          };
          revalidate(record.assets.map(row => row.name));
          const freeBytesBefore = freeBytes(release);
          const held = await files.holdAssets(output, record.assets.map(row => row.name), LIMIT.asset);
          try { need(same(held.assets, record.assets) && record.outputFiles.every(row => same(identity(stat(path.join(output, row.name))), row.identity)), 'publication-stage-output-changed'); held.assertUnchanged(); }
          finally { held.close(); }
          const intent = { kind: 'aglit-package-publication-stage-delete-v1', id, device: record.device, owner: record.owner, sourceRevision: record.sourceRevision, workspaceIdentity: record.workspaceIdentity, outputIdentity: record.outputIdentity, files: record.outputFiles, publicationSha256: failed ? null : files.hash(json(published)), terminalFailure: failed };
          const intentFile = path.join(capsule, 'delete-intent.json'); files.exclusive(intentFile, json(intent)); const originalIntent = files.read(intentFile);
          update({ state: failed ? 'attention' : 'published', deleteIntentSha256: originalIntent.sha256 });
          const journal = path.join(capsule, 'deletion.jsonl'); const fd = fs.openSync(journal, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600); files.syncDirectory(capsule);
          try {
            for (let index = 0; index < record.outputFiles.length; index++) {
              const row = record.outputFiles[index];
              revalidate(record.outputFiles.slice(index).map(item => item.name)); files.unchanged(intentFile, originalIntent);
              const held = await files.holdAssets(output, [row.name], LIMIT.asset);
              try {
                need(same(held.assets[0], { name: row.name, size: row.size, sha256: row.sha256 }) && same(identity(stat(path.join(output, row.name))), row.identity), 'publication-stage-output-changed');
                revalidate(record.outputFiles.slice(index).map(item => item.name));
                held.assertUnchanged(); files.unchanged(evidence, expected); files.unchanged(intentFile, originalIntent);
                fs.unlinkSync(path.join(output, row.name));
                fs.writeFileSync(fd, json({ name: row.name, identity: row.identity, sha256: row.sha256, disposition: 'unlinked' })); fs.fsyncSync(fd); files.syncDirectory(output);
              } finally { held.close(); }
            }
          } finally { fs.closeSync(fd); }
          revalidate([]); files.unchanged(intentFile, originalIntent);
          need(same(directoryIdentity(stat(output)), record.outputIdentity) && fs.readdirSync(output).length === 0, 'publication-stage-directory-changed'); fs.rmdirSync(output); files.syncDirectory(workspace);
          const freeBytesAfter = freeBytes(release);
          const completion = json({ kind: 'aglit-package-publication-stage-complete-v1', id, deletedNames: record.assets.map(row => row.name), logicalBytesUnlinked: record.assets.reduce((n, row) => n + row.size, 0), freeBytesBefore: String(freeBytesBefore), freeBytesAfter: String(freeBytesAfter), observedFreeDeltaBytes: String(freeBytesAfter - freeBytesBefore), uniqueReclaimedBytes: null, publicationSha256: failed ? null : files.hash(json(published)), terminalFailure: failed, completedAt: new Date().toISOString(), nativeStageReferenceClosureVerified: true, ownedNativeCommandGroupsClosed: true, nativeDescendantClosureVerified: false });
          files.exclusive(path.join(capsule, 'completion.json'), completion); update({ state: 'cleaned', completionSha256: files.hash(completion) }); disposition = 'removed'; reason = failed ? 'failed-owned-stage-closed' : 'published-owned-stage-closed';
        } catch (error) { reason = /^[a-z-]{1,80}$/.test(error.message) ? error.message : reason; try { update({ state: 'cleanup-deferred', cleanupReason: reason }); } catch { /* Preserve original custody and payload. */ } }
        return { disposition, reason, evidence };
      },
      async attention() {
        try { update({ state: 'attention' }); }
        catch { return { disposition: 'preserved', reason: 'publication-stage-custody-incomplete', evidence }; }
        if (windowsRetirement) {
          try {
            need(cleanupEligible, 'publication-stage-custody-incomplete');
            const result = await windowsRetirement.completeFailure(retirementToken, record, expected);
            need(result.disposition === 'removed' && /^[a-f0-9]{64}$/.test(result.completionSha256), 'publication-windows-retirement-incomplete');
            // The native completion and operation CAS were committed together
            // under the global admission mutex. Do not issue another update.
            return { disposition: 'removed', reason: 'failed-owned-windows-stage-closed', evidence };
          } catch (error) {
            const reason = /^[a-z-]{1,80}$/.test(error.message) ? error.message : 'publication-stage-cleanup-unavailable';
            try { update({ state: 'cleanup-deferred', cleanupReason: reason }); } catch { /* Preserve partial/native completion evidence. */ }
            return { disposition: 'preserved', reason, evidence };
          }
        }
        if (process.platform !== 'darwin') return { disposition: 'preserved', reason: 'publication-failed-stage-unqualified', evidence };
        return handle.complete(null, terminalFailure);
      },
    };
    return handle;
  } finally { try { inputs.close(); } finally { try { stageBudget?.close(); } finally { if (unlock) unlock(); } } }
}
async function prepare(options) {
  if (process.platform === 'darwin' && typeof options?.directory === 'string' && path.isAbsolute(options.directory) && fs.existsSync(path.join(path.dirname(options.directory), 'allocation-owner.json'))) {
    return require('./package-output-use.cjs').withRead(options.directory, 'github-publication-input', () => prepareOriginal(options));
  }
  return prepareOriginal(options);
}
function assertTimingsFile(file, sourceRoot, home = os.homedir()) {
  const workspace = path.dirname(file), id = path.basename(workspace), target = path.basename(path.dirname(workspace));
  const match = /^(desktop-app|host-app)-(mac|win)$/.exec(target);
  if (path.basename(file) !== 'timings.jsonl' || !UUID.test(id) || !match) return false;
  const expected = require('./pipeline-storage-paths.cjs').publicationWorkspace(match[1], match[2], id, home);
  if (workspace !== expected) return false;
  const evidence = path.join(home, '.aglit-ai/pipelines/release-artifacts/.package-publication-staging', id, 'operation.json');
  const held = files.read(evidence); need(held, 'publication-timing-custody-required');
  const record = JSON.parse(held.bytes);
  need(record.kind === 'aglit-package-publication-stage-v1' && record.version === 1 && record.id === id &&
    record.packageName === match[1] && record.platform === match[2] && record.sourceRoot === sourceRoot &&
    record.workspace === workspace && record.owner?.pid === process.pid &&
    ['staging', 'sealed', 'publication-pending'].includes(record.state) &&
    same(record.workspaceIdentity, directoryIdentity(stat(workspace))), 'publication-timing-custody-required');
  files.unchanged(evidence, held);
  return true;
}
module.exports = { prepare, LIMIT, tooling, assertTimingsFile };
