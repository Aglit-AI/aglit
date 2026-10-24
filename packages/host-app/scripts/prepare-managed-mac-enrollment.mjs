#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createPublicKey } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const key = process.argv[i];
  if (!['--device-id','--host-user','--guest-user','--guest-identity-file','--guest-known-hosts-file','--remote-python','--output','--install','--upgrade-config-pin','--recover-config-pin'].includes(key) || args.has(key))
    throw new Error('Closed managed enrollment command required');
  if (key === '--install' || key === '--upgrade-config-pin') args.set(key, true);
  else { const value = process.argv[++i]; if (!value || value.startsWith('--')) throw new Error('Missing enrollment option'); args.set(key,value); }
}
for (const key of ['--device-id','--host-user','--guest-user','--guest-identity-file','--guest-known-hosts-file','--remote-python','--output'])
  if (!args.has(key)) throw new Error('Required enrollment option: ' + key);
const output = args.get('--output');
if (!path.isAbsolute(output) || fs.existsSync(output)) throw new Error('New absolute private output path required');
const registryPath = path.join(root,'packages/pipeline-app/data/managed-device-registry.json');
const registry = JSON.parse(fs.readFileSync(registryPath,'utf8'));
if (!Array.isArray(registry)) throw new Error('Authoritative registry array required');
const matches = registry.filter(device => device.deviceId === args.get('--device-id'));
if (matches.length !== 1) throw new Error('Exactly one registry device required');
const device = matches[0], host = device.rolloutHostDns || device.dns;
if (device.platform !== 'mac' || device.rolloutEnabled !== true || device.runtimeTarget === 'host' ||
    typeof device.vmName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(device.vmName) ||
    typeof host !== 'string' || !/^[a-z0-9-]+\.tailnet\.ts\.net$/.test(host))
  throw new Error('Enabled original Mac VM registry assignment required');
for (const name of ['--host-user','--guest-user']) if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(args.get(name))) throw new Error('Native account name required');
const identity = device.deviceIdentity;
const key = createPublicKey(identity?.publicKey ?? '');
if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
    createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex') !== identity.publicKeyFingerprint)
  throw new Error('Current registry RSA identity and fingerprint must agree');
const python = args.get('--remote-python');
if (python === '/usr/bin/python3' || !path.posix.isAbsolute(python) || !/^\/[A-Za-z0-9/._ -]+$/.test(python)) throw new Error('Existing native Python path required');
let recovery = null;
if (args.has('--recover-config-pin')) {
  if (args.has('--upgrade-config-pin')) throw new Error('Select exactly one config pin operation');
  const file = args.get('--recover-config-pin');
  if (!path.isAbsolute(file) || fs.realpathSync(file) !== file) throw new Error('Canonical private recovery request required');
  const fd = fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || before.uid !== process.getuid() || (before.mode & 0o777) !== 0o600 || before.size > 16384)
      throw new Error('Private bounded recovery request required');
    const raw = fs.readFileSync(fd,'utf8');
    const after = fs.statSync(file), held = fs.fstatSync(fd);
    for (const field of ['dev','ino','size','mtimeMs','ctimeMs','uid','mode','nlink'])
      if (before[field] !== after[field] || before[field] !== held[field]) throw new Error('Recovery request changed');
    recovery = JSON.parse(raw);
    const schema = JSON.parse(fs.readFileSync(new URL('../schema/managed-mac-config-pin-recovery.schema.json',import.meta.url),'utf8'));
    if (!recovery || typeof recovery !== 'object' || Array.isArray(recovery) ||
        Object.keys(recovery).sort().join() !== schema.required.slice().sort().join()) throw new Error('Closed recovery request required');
    // Native worker validates every closed field before any native action. Bind
    // the selected registry here too; claimed IDs never replace native proof.
    if (recovery.deviceId !== device.deviceId || recovery.deviceFingerprint !== identity.publicKeyFingerprint ||
        recovery.hostDns !== host || recovery.vmName !== device.vmName) throw new Error('Recovery differs from original registry assignment');
  } finally { fs.closeSync(fd); }
}
const custody = recovery ? fs.readFileSync(path.join(root,'scripts/deploy/customer-qualification-maintenance-mac.py'),'utf8') : '';
const worker = (recovery ? 'CUSTODY_SOURCE = '+JSON.stringify(custody)+'\n' : '') + fs.readFileSync(new URL('./managed-mac-enrollment-native.py',import.meta.url),'utf8');
const quote = value => "'"+value.replace(/'/g,"'\\''")+"'";
const command = quote(python) + ' -c ' + quote(worker);
const request = {deviceId:device.deviceId,devicePublicKey:identity.publicKey,guestIdentityFile:args.get('--guest-identity-file'),
  guestKnownHostsFile:args.get('--guest-known-hosts-file'),guestUser:args.get('--guest-user'),hostDns:host,
  install:args.has('--install'),upgradeConfigPin:args.has('--upgrade-config-pin'),vmName:device.vmName,...(recovery ? {recoverConfigPin:recovery} : {})};
// Public selected registry metadata only. Existing SSH handles authentication;
// no passwords, OAuth, private device key or private SSH bytes are read/transferred.
const child = spawnSync('/usr/bin/ssh',['-T','-o','BatchMode=yes','-o','ForwardAgent=no','-o','StrictHostKeyChecking=yes',
  args.get('--host-user')+'@'+host,command],{input:JSON.stringify(request),encoding:'utf8',timeout:180000,maxBuffer:65536,stdio:['pipe','pipe','pipe']});
if (child.error || child.status !== 0) {
  const phases = new Set(['native-host','host-assignment','hardware','vm-config','tart-publisher','vm-state','ssh-custody','guest-identity-proof','guest-runtime-port','enrollment-record','install-parents','install-record','recovery-request','recovery-native','recovery-admin','recovery-quiesce','recovery-commit']);
  const classes = new Set(['ENOENT','EACCES','EPERM','EEXIST','ENOSPC','native-check-failed']);
  let diagnostic;
  try { diagnostic = JSON.parse(child.stderr); } catch {}
  const classified = diagnostic && Object.keys(diagnostic).length === 2 && phases.has(diagnostic.phase) && classes.has(diagnostic.errorClass);
  throw new Error('Original-host enrollment refused' + (classified ? ': ' + diagnostic.phase + '/' + diagnostic.errorClass : '; no credential output is reported'));
}
const result = JSON.parse(child.stdout);
if (result.installed !== request.install || result.enrollment?.deviceId !== device.deviceId || result.enrollment?.options?.vmId !== device.vmName || typeof result.enrollment?.vmDirectory !== 'string' || !path.posix.isAbsolute(result.enrollment.vmDirectory))
  throw new Error('Native enrollment result differs from reviewed registry selection');
const fd = fs.openSync(output,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
try { fs.writeFileSync(fd,JSON.stringify(result,null,2)+'\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
console.log(JSON.stringify({deviceId:device.deviceId,prepared:true,installed:result.installed,output}));
