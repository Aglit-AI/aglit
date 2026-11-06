#!/usr/bin/env node
'use strict';

// Explicit original-profile operator entry. Never invoked automatically by a
// build, SDK tool, task continuation, startup recovery or deployment workflow.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const storeApi = require('../../packages/desktop-app/api/src/services/core/pipeline-maintenance-checkpoint-store.cjs');
const schema = require('../../packages/types/schema/pipeline-maintenance-checkpoint.schema.json');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const check = (condition, message) => { if (!condition) throw Error(message); };
const root = path.resolve(__dirname, '../..');
const userData = path.join(os.homedir(), 'Library/Application Support/Aglit AI');

function validate(input) {
  check(input && typeof input === 'object' && !Array.isArray(input), 'Closed maintenance request required');
  check(Object.keys(input).every(key => Object.hasOwn(schema.properties, key)) &&
    schema.required.every(key => Object.hasOwn(input, key)), 'Unknown or missing maintenance input');
  for (const [key, value] of Object.entries(input)) {
    const rule = schema.properties[key];
    check((!rule.type || (rule.type === 'integer' ? Number.isSafeInteger(value) : typeof value === rule.type)) &&
      (!Object.hasOwn(rule, 'const') || value === rule.const) && (!rule.enum || rule.enum.includes(value)) &&
      (!rule.pattern || new RegExp(rule.pattern).test(value)) &&
      (rule.minimum === undefined || value >= rule.minimum) &&
      (rule.minLength === undefined || value.length >= rule.minLength) &&
      (rule.maxLength === undefined || value.length <= rule.maxLength), 'Invalid maintenance input: ' + key);
  }
  for (const clause of schema.allOf) if (clause.if.properties.action.enum.includes(input.action))
    check(clause.then.required.every(key => Object.hasOwn(input, key)), 'Original inspection hash required');
  check(input.ownerPid !== input.providerPid && input.ownerPid !== process.pid && input.providerPid !== process.pid,
    'Distinct original owner/provider required');
}

function readOwned(filename, maximum, privateFile = false) {
  const before = fs.lstatSync(filename);
  check(before.isFile() && !before.isSymbolicLink() && before.uid === process.getuid() &&
    (before.mode & (privateFile ? 0o077 : 0o022)) === 0 && before.size <= maximum,
  'Original-profile file custody required');
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    check(stat.dev === before.dev && stat.ino === before.ino && stat.size === before.size, 'File custody changed');
    const bytes = Buffer.alloc(maximum + 1); let length = 0, count;
    while (length < bytes.length && (count = fs.readSync(fd, bytes, length, bytes.length - length, null)) > 0) length += count;
    const after = fs.fstatSync(fd);
    check(length <= maximum && after.size === stat.size && after.mtimeMs === stat.mtimeMs && after.ctimeMs === stat.ctimeMs,
      'File changed during bounded read');
    return bytes.subarray(0, length);
  } finally { fs.closeSync(fd); }
}
function requireDirectory(directory, privateDirectory = false) {
  const stat = fs.lstatSync(directory);
  check(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === process.getuid() &&
    fs.realpathSync(directory) === path.resolve(directory) && (stat.mode & (privateDirectory ? 0o077 : 0o022)) === 0,
  'Original-profile directory custody required');
}
function processIdentity(pid) {
  let output;
  try { output = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'pid=,ppid=,lstart=,comm='],
    { encoding: 'utf8', timeout: 3000, maxBuffer: 4096 }); }
  catch (error) { if (error.status === 1 && !error.stdout?.toString().trim()) return null; throw Error('Native process inspection unavailable'); }
  const match = output.trim().match(/^(\d+)\s+(\d+)\s+(.{24})\s+(.+)$/);
  check(match, 'Exact native process identity unavailable');
  return { pid: Number(match[1]), parentPid: Number(match[2]), birth: match[3].trim().replace(/\s+/g, ' '), executable: match[4] };
}
function ownerIdentity(input) {
  const owner = processIdentity(input.ownerPid);
  check(owner?.executable === `/Applications/.aglit-deploys/generations/${input.generationId}/Aglit AI.app/Contents/MacOS/Aglit AI`,
    'Original immutable app owner changed');
  return owner;
}
function providerIdentity(input, allowExited = false) {
  const provider = processIdentity(input.providerPid);
  if (!provider && allowExited) return null;
  check(provider?.parentPid === input.ownerPid && provider.birth === input.providerBirth &&
    provider.executable === path.join(os.homedir(), '.grok/bin/grok'), 'Exact held cleanup provider changed');
  return provider;
}
function registryIdentity(input, allowExited = false) {
  const filename = path.join(userData, 'runtime/active-provider-invocations', input.sessionId + '.json');
  requireDirectory(path.dirname(filename));
  let record;
  try { record = JSON.parse(readOwned(filename, 65536)); }
  catch (error) { if (allowExited && error.code === 'ENOENT') return; throw error; }
  check(record.employeeId === 'root-agent' && record.sessionId === input.sessionId && record.streamId === input.sessionId &&
    record.taskId === input.taskId && record.pid === input.providerPid && record.ownerProcessPid === input.ownerPid &&
    record.provider === 'grok' && record.startTime === input.providerStartTime &&
    ['active', 'releasing'].includes(record.status), 'Original provider registry binding changed');
}
async function inventory(input) {
  const ipc = path.join(userData, 'ipc'); requireDirectory(ipc, true);
  const sdk = JSON.parse(readOwned(path.join(ipc, 'sdk-ipc.json'), 16384, true));
  check(/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(sdk.httpBaseUrl) && typeof sdk.token === 'string' && sdk.token.length > 16,
    'Private stable SDK endpoint required');
  const response = await fetch(sdk.httpBaseUrl + '/__aglit/deploy/inventory', {
    headers: { 'x-aglit-sdk-authorization': sdk.token }, signal: AbortSignal.timeout(8000) });
  check(response.ok, 'Authenticated supervisor inventory unavailable');
  const value = await response.json();
  check(value.deviceId === input.deviceId && value.activeGenerationId === input.generationId && value.operationState === 'idle' &&
    value.liveRuntimeCount === 1 && value.untrackedRuntimeCount === 0 &&
    value.generations?.some(row => row.id === input.generationId && row.pid === input.ownerPid && row.live === true),
  'Original idle single-runtime inventory required');
}
function custody(input, approvals) {
  const directory = path.join(userData, 'pipeline-maintenance'); requireDirectory(directory, true);
  const journalBytes = readOwned(path.join(directory, input.jobId + '.json'), 65536, true);
  const journal = JSON.parse(journalBytes), receipt = journal.receipt;
  check(journal.deviceId === input.deviceId && journal.jobId === input.jobId && journal.taskId === input.taskId &&
    receipt?.deviceId === input.deviceId && receipt.taskId === input.taskId && receipt.runId === input.runId &&
    receipt.sessionId === input.sessionId && receipt.state === 'requested' && receipt.minimumFreeBytes === 50e9,
  'Original private Pipeline maintenance receipt required');
  const session = path.join(userData, 'agents/root-agent/sessions', input.sessionId); requireDirectory(session);
  const configBytes = readOwned(path.join(session, 'session-config.json'), 65536);
  const config = JSON.parse(configBytes);
  check(config.employeeId === 'root-agent' && config.deviceId === input.deviceId && config.taskId === input.taskId &&
    config.taskRunId === input.runId, 'Original canonical task/run/chat required');
  const canonical = path.join(userData, 'sessions', input.sessionId, 'session-config.json');
  let canonicalSha256 = null;
  if (fs.existsSync(canonical)) {
    requireDirectory(path.dirname(canonical));
    const bytes = readOwned(canonical, 65536), value = JSON.parse(bytes);
    check(value.employeeId === 'root-agent' && value.deviceId === input.deviceId &&
      (!value.taskId || value.taskId === input.taskId) && (!value.taskRunId || value.taskRunId === input.runId), 'Canonical chat scope changed');
    canonicalSha256 = sha(bytes);
  }
  const toolDirectory = path.join(session, 'tool-use'); requireDirectory(toolDirectory);
  const names = fs.readdirSync(toolDirectory); check(names.length <= 5000, 'Approval recovery coverage incomplete');
  check(approvals.length > 0 && approvals.every(row => row.status === 'pending'), 'Original pending approval wait required');
  const files = approvals.flatMap(approval => {
    const matches = names.filter(name => name.endsWith('_' + approval.id + '.json')).sort();
    check(matches.length > 0 && matches.length <= 4, 'Exact pending approval recovery records required');
    return matches.map(name => {
      const bytes = readOwned(path.join(toolDirectory, name), 1024 * 1024), value = JSON.parse(bytes);
      check(value.metadata?.status === 'pending' && value.metadata.employeeId === 'root-agent' &&
        value.metadata.sessionId === input.sessionId && value.metadata.id === approval.id, 'Pending approval recovery binding changed');
      return { name, sha256: sha(bytes) };
    });
  });
  return { journalSha256: sha(journalBytes), configSha256: sha(configBytes), canonicalSha256,
    owner: ownerIdentity(input), approvalFiles: files };
}

async function main(input) {
  validate(input);
  check(process.platform === 'darwin' && typeof process.getuid === 'function' && process.getuid() !== 0, 'Original unprivileged macOS profile required');
  const revision = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 3000 }).trim();
  const owned = ['scripts/deploy/pipeline-maintenance-checkpoint.cjs',
    'packages/desktop-app/api/src/services/core/pipeline-maintenance-checkpoint-store.cjs',
    'packages/desktop-app/api/src/services/core/pipeline-maintenance-checkpoint-fence.cjs',
    'packages/types/schema/pipeline-maintenance-checkpoint.schema.json'];
  check(revision === input.sourceRevision && !execFileSync('git', ['-C', root, 'status', '--porcelain', '--untracked-files=no', '--', ...owned],
    { encoding: 'utf8', timeout: 3000 }).trim(), 'Exact clean reviewed native source required');
  requireDirectory(userData);
  const publicDer = crypto.createPublicKey(readOwned(path.join(userData, 'app-rsa-key.pem'), 16384, true)).export({ type: 'spki', format: 'der' });
  check(sha(publicDer) === input.fingerprint, 'Original device key custody changed');
  await inventory(input); ownerIdentity(input);
  const filename = path.join(userData, 'storage-v2.sqlite');
  const databaseStat = fs.lstatSync(filename);
  check(databaseStat.isFile() && !databaseStat.isSymbolicLink() && databaseStat.uid === process.getuid() &&
    (databaseStat.mode & 0o022) === 0, 'Original task database custody required');
  let lock, store;
  try {
    if (input.action !== 'inspect') {
      requireDirectory(path.join(userData, 'pipeline-maintenance'), true);
      lock = fs.openSync(path.join(userData, 'pipeline-maintenance', 'checkpoint.lock'), 'wx', 0o600);
      fs.writeSync(lock, JSON.stringify({ pid: process.pid, checkpointId: input.checkpointId, sourceRevision: input.sourceRevision }));
      fs.fsyncSync(lock);
    }
    store = storeApi.openNative(filename, input.action === 'inspect');
    const observed = store.inspect(input, {});
    const proof = custody(input, observed.approvals);
    if (input.action === 'inspect') {
      providerIdentity(input, Boolean(observed.checkpoint)); registryIdentity(input, Boolean(observed.checkpoint));
      const result = store.inspect(input, proof);
      if (result.checkpoint) store.verifyPaused({ ...input, expectedSnapshotSha256: result.checkpoint.snapshotSha256 }, proof);
      console.log(JSON.stringify({ state: result.checkpoint ? 'checkpointed' : 'running',
        snapshotSha256: result.snapshotSha256 ?? result.checkpoint.snapshotSha256,
        checkpointId: input.checkpointId, pendingApprovalIds: result.approvals.map(row => row.id),
        owner: ownerIdentity(input), provider: providerIdentity(input, Boolean(observed.checkpoint)), mutation: false }));
      return;
    }
    if (input.action === 'checkpoint') {
      providerIdentity(input); registryIdentity(input);
      const receipt = store.checkpoint(input, proof);
      // If a concurrent approval/file decision raced the transaction, preserve
      // the pause and report partial completion; never stop or roll it back.
      store.verifyPaused(input, custody(input, store.inspect(input, {}).approvals));
      console.log(JSON.stringify({ state: 'checkpointed', checkpointId: input.checkpointId,
        snapshotSha256: receipt.snapshotSha256, pendingApprovalIds: receipt.approvals.map(row => row.id), providerSignalled: false }));
      return;
    }
    store.verifyPaused(input, proof); providerIdentity(input, true); registryIdentity(input, true);
    await inventory(input);
    const current = providerIdentity(input, true);
    if (current) {
      store.verifyPaused(input, custody(input, store.inspect(input, {}).approvals));
      registryIdentity(input); providerIdentity(input);
      process.kill(input.providerPid, 'SIGTERM');
    }
    const deadline = Date.now() + 10000;
    while (processIdentity(input.providerPid) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
    check(!processIdentity(input.providerPid), 'Checkpoint retained; exact provider exit unconfirmed');
    ownerIdentity(input); registryIdentity(input, true);
    const receipt = store.finish(input, custody(input, store.inspect(input, {}).approvals));
    console.log(JSON.stringify({ state: 'quiesced', checkpointId: input.checkpointId,
      snapshotSha256: receipt.snapshotSha256, pendingApprovalIds: receipt.approvals.map(row => row.id),
      providerExited: true, ownerPreserved: true, resumed: false }));
  } finally {
    store?.close();
    if (lock !== undefined) {
      const held = fs.fstatSync(lock), filename = path.join(userData, 'pipeline-maintenance', 'checkpoint.lock');
      fs.closeSync(lock);
      const current = fs.lstatSync(filename);
      if (current.dev === held.dev && current.ino === held.ino) fs.unlinkSync(filename);
    }
  }
}

if (require.main === module) {
  let input;
  (async () => {
    const chunks = []; let length = 0;
    for await (const chunk of process.stdin) { length += chunk.length; check(length <= 8192, 'Bounded native request required'); chunks.push(chunk); }
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    await main(input);
  })().catch(error => { console.error(JSON.stringify({ success: false, error: error.message, resumed: false,
    checkpointMayHaveCommitted: input?.action === 'checkpoint',
    providerMayHaveBeenSignalled: input?.action === 'quiesce' })); process.exitCode = 1; });
}
module.exports = { validate };
