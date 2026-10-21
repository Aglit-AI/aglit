'use strict';
// An authenticated one-shot build only. No listeners, installation or upload.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const schema = require('./pipeline-public-desktop-producer.schema.json');
const root = path.resolve(__dirname, '../../..');
const deploy = relative => require(path.join(root, 'scripts/deploy', relative));
const files = deploy('package-receipt-files.cjs');
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function need(ok, message = 'Original public Windows Desktop producer required') { if (!ok) throw Error(message); }
function closed(value, keys) { need(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',')); }
function native() { need(process.platform === 'win32' && process.arch === 'x64'); }
function parse(value) {
  closed(value, schema.required); closed(value.fleetPublicKeys, ['path', 'sha256']);
  need(value.kind === schema.properties.kind.const && value.platform === 'win' && /^[a-f0-9]{40}$/.test(value.sourceCommit ?? '') && JSON.stringify(value.deviceIds) === JSON.stringify(schema.properties.deviceIds.const));
  deploy('pipeline-windows-runtime-publisher.cjs').windowsPath(value.fleetPublicKeys.path);
  need(/^[a-f0-9]{64}$/.test(value.fleetPublicKeys.sha256 ?? ''));
  return value;
}
function assertJob(job, producer) {
  parse(producer);
  need(job && UUID.test(job.id ?? '') && job.action === 'build' && job.sha === producer.sourceCommit && job.deploymentTarget === 'guest-desktop' &&
    job.buildMode === 'native' && JSON.stringify(job.deviceIds) === JSON.stringify(producer.deviceIds) &&
    !job.sourceBranch && !job.listenerUpdateOnly && !job.listenerInspectionOnly && !job.resetPermissions &&
    typeof job.lease === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(job.lease), 'Exact authenticated full Windows Desktop job required');
}
function protectedConfig(configPath) {
  native(); deploy('pipeline-windows-runtime-publisher.cjs').windowsPath(configPath);
  const bytes = deploy('pipeline-windows-private.cjs').heldPrivateBytes(configPath, 65536);
  try {
    const config = JSON.parse(bytes); parse(config.publicDesktopProducer);
    need(path.isAbsolute(config.repo ?? '') && path.isAbsolute(config.stateDirectory ?? '') && typeof config.allowUnsignedWindows === 'boolean');
    return { config, digest: sha(bytes) };
  } finally { bytes.fill(0); }
}
// This admits no work. The normal runner must still claim and authorize a job.
function admitStart({ mode, configPath, job, source }) {
  need(['build', 'execute-build'].includes(mode));
  const { config } = protectedConfig(configPath);
  if (mode === 'execute-build') assertJob(job, config.publicDesktopProducer);
  else need(source === config.publicDesktopProducer.sourceCommit);
  return true;
}
async function admitProfile(configPath) {
  const original = protectedConfig(configPath), nativeProof = deploy('pipeline-windows-runtime-publisher.cjs');
  const profile = await deploy('pipeline-windows-listener-handoff.cjs').captureWindowsListenerProfile({ configurationPath: configPath });
  need(profile.configurationDigest === original.digest, 'Original native Windows profile changed');
  const rows = [];
  try {
    for (const name of ['buildCredentialPath', 'commandCredentialPath', 'ingressCredentialPath']) rows.push(nativeProof.readHeld(original.config[name], 32768));
    await nativeProof.admitWindowsFiles(rows, { configurationPath: configPath });
    const credentialDigests = rows.map(row => row.digest);
    return { config: original.config, profile: { configurationDigest: profile.configurationDigest, publisherKeyId: profile.publisherKeyId, physicalHardwareId: profile.physicalHardwareId, runtimeSid: profile.runtimeSid }, credentialDigests };
  } finally { for (const row of rows) { row.bytes.fill(0); fs.closeSync(row.fd); } }
}
function sourceIdentity(source, revision) {
  files.canonical(source); files.directory(source);
  const git = args => execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=NUL', ...args], { cwd: source, encoding: 'utf8', timeout: 30000, maxBuffer: 1048576, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' } }).trim();
  need(fs.realpathSync(source) === source && git(['rev-parse', 'HEAD']) === revision && !git(['status', '--porcelain', '--untracked-files=normal']), 'Clean exact public package source required');
  for (const leaf of ['packages/pipeline-app/scripts/pipeline-public-desktop-producer.cjs', 'packages/pipeline-app/scripts/pipeline-public-desktop-producer.schema.json', 'packages/pipeline-app/scripts/pipeline-public-desktop-native.ps1', 'scripts/deploy/pipeline-runner.cjs']) {
    const actual = fs.readFileSync(path.join(source, leaf));
    const committed = execFileSync('git', ['--no-optional-locks', 'show', revision + ':' + leaf], { cwd: source, maxBuffer: 1048576, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
    need(actual.equals(committed), 'Committed public package adapter required');
  }
  need(git(['rev-parse', 'HEAD']) === revision);
}
function fleet(producer) {
  const bytes = deploy('customer-controller-windows-custody.cjs').heldProtectedWindowsFileBytes(producer.fleetPublicKeys.path, 3 * 1024 ** 2);
  need(sha(bytes) === producer.fleetPublicKeys.sha256, 'Pinned public fleet input changed');
  // The existing public package scanner independently admits its actual public closure.
  JSON.parse(bytes); return bytes;
}
function capsule(workspace, job, stateDirectory, payload) {
  for (const file of [workspace.root, stateDirectory, payload]) files.canonical(file);
  need(workspace.root === path.join(stateDirectory, 'jobs', job.id) && payload === path.join(stateDirectory, 'candidates', job.id, 'payload'), 'Original Pipeline artifact workspace required');
  files.directory(workspace.root, true);
}
async function produce({ configPath, job, source, workspace, payload, stateDirectory, run, authorize, env }) {
  native(); const selected = await admitProfile(configPath); assertJob(job, selected.config.publicDesktopProducer);
  capsule(workspace, job, stateDirectory, payload); sourceIdentity(source, job.sha); fleet(selected.config.publicDesktopProducer); await authorize();
  const authorization = path.join(workspace.root, 'public-desktop-authorization.json');
  files.exclusive(authorization, Buffer.from(JSON.stringify({ jobId: job.id, lease: job.lease, configPath }) + '\n'));
  const input = path.join(workspace.root, 'public-desktop-input.json');
  files.exclusive(input, Buffer.from(JSON.stringify({ job: { id: job.id, sha: job.sha, action: job.action, deploymentTarget: job.deploymentTarget, ...(job.buildMode === undefined ? {} : { buildMode: job.buildMode }), deviceIds: job.deviceIds, lease: job.lease }, source, workspaceRoot: workspace.root, payload, stateDirectory, configPath, profile: selected.profile, credentialDigests: selected.credentialDigests }) + '\n'));
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(source, 'packages/pipeline-app/scripts/pipeline-public-desktop-native.ps1')], {
    cwd: source, input: JSON.stringify({ node: process.execPath, script: path.join(source, 'packages/pipeline-app/scripts/pipeline-public-desktop-producer.cjs'), input, ownerPid: process.pid, jobId: job.id }), timeout: 7500000,
    env: { ...env, AGLIT_PIPELINE_RELEASE_AUTHORIZATION: authorization, AGLIT_PIPELINE_RESOURCE_JOB_ID: job.id, AGLIT_PACKAGE_CD_SOURCE_COMMIT: job.sha, PSModulePath: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/Modules') },
  });
  await authorize(); sourceIdentity(source, job.sha); fleet(selected.config.publicDesktopProducer);
  const current = await admitProfile(configPath); need(JSON.stringify(current) === JSON.stringify(selected), 'Original producer profile changed during build');
  const nativeClosed = files.read(path.join(workspace.root, 'public-desktop-native-closed.json'));
  const closure = nativeClosed && JSON.parse(nativeClosed.bytes);
  need(closure?.kind === 'aglit-pipeline-public-desktop-native-closed-v1' && closure.jobId === job.id && closure.childrenClosed === true && closure.exitCode === 0, 'Native public package descendants remain held');
  const evidence = files.read(path.join(workspace.root, 'public-desktop-package.json')); need(evidence, 'Real public package receipt unavailable');
  const value = JSON.parse(evidence.bytes);
  closed(value, ['kind', 'jobId', 'sourceCommit', 'buildReceipt', 'inspection', 'archiveSha256', 'windowsSigningPolicy', 'publicUnsignedAcceptance']);
  closed(value.buildReceipt, ['path', 'sha256']);
  need(value.kind === 'aglit-pipeline-public-desktop-package-v1' && value.jobId === job.id && value.sourceCommit === job.sha && value.publicUnsignedAcceptance === false && value.buildReceipt.path === path.join(source, '.deploy-state/desktop-app-package.json'));
  const saved = files.read(value.buildReceipt.path), built = JSON.parse(saved?.bytes ?? 'null');
  deploy('package-build-receipt.cjs').validateBuild(built, 'desktop-app', 'win');
  need(built.source === job.sha && saved.sha256 === value.buildReceipt.sha256 && JSON.stringify(await deploy('package-build-receipt.cjs').assets(built.directory, built.version, 'desktop-app', 'win')) === JSON.stringify(built.assets), 'Public package output changed after native closure');
  return { evidence: path.join(workspace.root, 'public-desktop-package.json'), sha256: evidence.sha256 };
}
async function nativeChild(inputFile) {
  native(); need(process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION, 'Actual Pipeline authorization required');
  const originalInput = files.read(inputFile); need(originalInput, 'Original native producer input required');
  const input = JSON.parse(originalInput.bytes); closed(input, ['job', 'source', 'workspaceRoot', 'payload', 'stateDirectory', 'configPath', 'profile', 'credentialDigests']);
  const { job, source } = input; need(root === source); sourceIdentity(source, job.sha);
  closed(job, ['id', 'sha', 'action', 'deploymentTarget', 'deviceIds', 'lease', ...(Object.hasOwn(job, 'buildMode') ? ['buildMode'] : [])]);
  const selected = await admitProfile(input.configPath); assertJob(job, selected.config.publicDesktopProducer);
  need(JSON.stringify(selected.profile) === JSON.stringify(input.profile) && JSON.stringify(selected.credentialDigests) === JSON.stringify(input.credentialDigests), 'Original Windows producer profile differs');
  capsule({ root: input.workspaceRoot }, job, input.stateDirectory, input.payload); fleet(selected.config.publicDesktopProducer);
  const authorize = async () => { const current = await deploy('pipeline-release-authorize.cjs').authorizePipelineRelease(); need(current?.jobId === job.id, 'Actual queued Pipeline lease required'); };
  await authorize();
  const stateFile = path.join(source, '.deploy-state/desktop-app-package.json'), prior = files.read(stateFile);
  const log = fs.openSync(path.join(input.workspaceRoot, 'public-desktop-build.log'), 'wx', 0o600);
  try {
    const pm = deploy('native-package-manager.cjs').nativePackageManager('pnpm');
    const policy = selected.config.allowUnsignedWindows === true ? 'unsigned-user-accepted' : 'signed';
    await new Promise((resolve, reject) => {
      const child = spawn(pm.executable, [...pm.args, '--dir', 'packages/desktop-app', 'run', 'build'], { cwd: source, env: { ...process.env, AGLIT_GITHUB_WINDOWS_SIGNING_POLICY: policy, AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS: selected.config.publicDesktopProducer.fleetPublicKeys.path }, shell: false, windowsHide: true, stdio: ['ignore', log, log] });
      let expired = false; const timer = setTimeout(() => { expired = true; child.kill(); }, 7200000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('close', code => { clearTimeout(timer); code === 0 && !expired ? resolve() : reject(Error('Native public Desktop package build failed; retain its log and outputs')); });
    });
    await authorize(); sourceIdentity(source, job.sha); files.unchanged(inputFile, originalInput); fleet(selected.config.publicDesktopProducer);
    const receipt = files.read(stateFile); need(receipt && (!prior || receipt.sha256 !== prior.sha256), 'New real package build receipt required');
    const built = JSON.parse(receipt.bytes); deploy('package-build-receipt.cjs').validateBuild(built, 'desktop-app', 'win');
    need(built.source === job.sha && built.continuous === true && built.windowsSigningPolicy === policy, 'Canonical package source and signing policy required');
    const held = await files.holdAssets(built.directory, built.assets.map(row => row.name), 8 * 1024 ** 3);
    try {
      need(JSON.stringify(held.assets) === JSON.stringify(built.assets), 'Public package receipt differs from actual assets');
      // This full scanner checks ZIP/NSIS equality, privacy, source and native policy.
      const inspection = deploy('github-package-release.cjs').inspect(built.directory, 'desktop-app', 'win', built.version, built.source, policy);
      held.assertUnchanged(); files.unchanged(stateFile, receipt); await authorize();
      const zip = built.assets.filter(row => row.name.endsWith('.zip')); need(zip.length === 1);
      deploy('pipeline-archive-candidate.cjs').writeArchiveCandidate(input.payload, job.sha, { win: path.join(built.directory, zip[0].name) });
      const candidate = deploy('pipeline-archive-candidate.cjs').readArchiveCandidate(input.payload, job.sha, 'win');
      deploy('pipeline-release-admission.cjs').admitRelease({ stateDirectory: input.stateDirectory, releaseId: job.id, platform: 'win', archive: candidate.archive, sha256: candidate.sha256, allowUnsignedWindows: selected.config.allowUnsignedWindows === true });
      held.assertUnchanged(); files.unchanged(stateFile, receipt); files.unchanged(inputFile, originalInput); sourceIdentity(source, job.sha); fleet(selected.config.publicDesktopProducer); await authorize();
      files.exclusive(path.join(input.workspaceRoot, 'public-desktop-package.json'), Buffer.from(JSON.stringify({ kind: 'aglit-pipeline-public-desktop-package-v1', jobId: job.id, sourceCommit: job.sha, buildReceipt: { path: stateFile, sha256: receipt.sha256 }, inspection, archiveSha256: candidate.sha256, windowsSigningPolicy: policy, publicUnsignedAcceptance: false }) + '\n'));
    } finally { held.close(); }
  } finally { fs.closeSync(log); }
}
if (require.main === module) {
  (async () => {
    need(process.argv.length === 4 && process.argv[2] === '--native-child');
    // No child/compiler/API work before the native parent assigns its JobObject.
    await new Promise((resolve, reject) => { let text = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', part => { text += part; if (text.length > 16) reject(Error('gate')); }); process.stdin.once('end', () => text === 'run\n' ? resolve() : reject(Error('gate'))); process.stdin.once('error', reject); });
    await nativeChild(process.argv[3]);
  })().catch(() => { console.error('Public Desktop Pipeline build stopped; original private receipts and logs are retained. Nothing was uploaded.'); process.exitCode = 1; });
}
module.exports = { parse, assertJob, admitStart, admitProfile, produce };
