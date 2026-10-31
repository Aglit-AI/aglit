'use strict';
// A native Host observation can replace an expired guest->host SSH agent.
// The already enrolled host key signs only this closed read-only namespace.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const crypto = require('node:crypto'), {spawnSync, execFileSync} = require('node:child_process');
const contract = require('../../host-setup-shared/src/contracts/original-mac-host-custody.cjs');
const policy = require('./original-mac-host-custody-policy.cjs');
const directory = path.join(os.homedir(), '.aglit-ai/pipelines/device/original-host-custody');
function ownedDirectory(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || stat.mode & 0o077 || fs.realpathSync(file) !== file)
    throw Error('Original private host custody directory required');
}
function held(file) {
  let before;
  try { before = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== process.getuid() || before.mode & 0o077 || before.size < 1 || before.size > 16384)
    throw Error('Original private host custody record required');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(fd), bytes = fs.readFileSync(fd), after = fs.lstatSync(file), last = fs.fstatSync(fd);
    if (['dev','ino','size','uid','mode','nlink','mtimeMs','ctimeMs'].some(key => [opened,after,last].some(stat => stat[key] !== before[key])))
      throw Error('Original host custody record changed');
    return bytes;
  } finally { fs.closeSync(fd); }
}
function writeRequest(request) {
  const temporary = path.join(directory, 'request-' + crypto.randomUUID() + '.tmp');
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try { fs.writeFileSync(fd, contract.canonical('request', request)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(temporary, path.join(directory, 'request.json'));
}
function readOriginalMacHostCustody() {
  require('./original-agle-pipeline-identity.cjs').assertOriginalAglePipelineIdentity();
  ownedDirectory(path.dirname(directory));
  try { fs.mkdirSync(directory, {mode:0o700}); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  ownedDirectory(directory);
  const bootSession = execFileSync('/usr/sbin/sysctl', ['-n','kern.bootsessionuuid'], {encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).trim();
  const requestBytes = held(path.join(directory, 'request.json'));
  let request = requestBytes ? contract.parse('request', JSON.parse(requestBytes)) : undefined;
  if (!request || request.bootSession !== bootSession || request.expiresAt < Date.now()) {
    const createdAt = Date.now();
    request = contract.parse('request', {kind:'aglit-original-host-custody-request-v1',deviceId:policy.deviceId,
      nonce:crypto.randomBytes(32).toString('hex'),bootSession,createdAt,expiresAt:createdAt+90000});
    writeRequest(request);
  }
  const bytes = held(path.join(directory, 'response.json'));
  // Older Hosts retain the existing authenticated SSH path while the native
  // capability is absent. An invalid signed record never authorizes fallback.
  if (!bytes) return null;
  const envelope = contract.parse('envelope', JSON.parse(bytes)), proof = envelope.proof;
  if (proof.deviceId !== policy.deviceId || proof.physicalHostUuid !== policy.physicalHostUuid ||
      proof.enrollmentSha256 !== policy.enrollmentSha256 || proof.nonce !== request.nonce || proof.bootSession !== bootSession ||
      Date.now() - proof.observedAt > 5000 || proof.observedAt - Date.now() > 2000 || proof.observedAt < request.createdAt)
    throw Error('Fresh original native host custody observation required');
  const verification = fs.mkdtempSync(path.join(directory, 'verify-'));
  const signers = path.join(verification, 'allowed-signers'), signature = path.join(verification, 'proof.sig');
  try {
    fs.writeFileSync(signers, 'original-host ' + policy.publicKey + '\n', {flag:'wx',mode:0o600});
    fs.writeFileSync(signature, envelope.signature, {flag:'wx',mode:0o600});
    const result = spawnSync('/usr/bin/ssh-keygen', ['-Y','verify','-f',signers,'-I','original-host','-n',contract.namespace,'-s',signature],
      {input:contract.canonical('proof',proof),timeout:5000,maxBuffer:4096,stdio:['pipe','pipe','pipe'],env:{PATH:'/usr/bin:/bin'}});
    if (result.error || result.status !== 0) throw Error('Original native host custody signature denied');
    // The v1 native census also counts unrelated finite builds and dev shells.
    // A verified zero proves admission is idle. A verified nonzero requires the
    // existing authenticated SSH inventory to identify actual queue admitters.
    // Invalid, stale or untrusted envelopes still throw above; no such record
    // can authorize fallback.
    if (proof.ownerCount) return null;
    return {scope:policy.physicalHost,sha256:proof.inventorySha256,observedAt:new Date(proof.observedAt).toISOString()};
  } finally {
    for (const file of [signers,signature]) { try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
    fs.rmdirSync(verification);
  }
}
module.exports = {readOriginalMacHostCustody};
