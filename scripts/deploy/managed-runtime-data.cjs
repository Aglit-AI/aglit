'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createPublicKey } = require('node:crypto');

// Deployment-private metadata; never add this payload to an application archive.
function runtimeDataBase64(repoRoot, deviceId) {
  const read = name => JSON.parse(fs.readFileSync(path.join(repoRoot, 'packages/pipeline-app/data', name + '.json'), 'utf8'));
  const sourceRegistry = read('managed-device-registry');
  const own = sourceRegistry.filter(entry => entry.deviceId === deviceId);
  if (!/^[a-f0-9]{16}$/.test(deviceId) || own.length !== 1 || !own[0].deviceIdentity?.publicKey) {
    throw new Error('Managed runtime setup requires one registered key-bound device');
  }
  createPublicKey(own[0].deviceIdentity.publicKey);
  if (sourceRegistry.some(entry => !['mac', 'win', 'linux'].includes(entry.platform))) {
    throw new Error('Managed runtime setup requires a known registered device platform');
  }
  // Runtime ownership and directory lookups need these fields, not phone passcodes,
  // account records, host bootstrap settings, or any private identity material.
  const registry = sourceRegistry.map(entry => ({
    deviceId: entry.deviceId,
    deviceName: entry.deviceName,
    platform: entry.platform,
    sourceAccess: entry.sourceAccess,
    tags: entry.tags,
    emailTaskTriggers: entry.emailTaskTriggers && {
      enabled: entry.emailTaskTriggers.enabled,
      forwardingMailbox: entry.emailTaskTriggers.forwardingMailbox,
    },
    agentEmailBoxes: entry.agentEmailBoxes?.map(box => ({
      agentId: box.agentId,
      actualEmail: box.actualEmail,
      emailAlias: box.emailAlias,
    })),
    workspaces: entry.workspaces,
    remoteAccess: entry.remoteAccess,
    deviceIdentity: entry.deviceIdentity && {
      publicKey: entry.deviceIdentity.publicKey,
      publicKeyFingerprint: entry.deviceIdentity.publicKeyFingerprint,
    },
  }));
  const workspaces = read('generated-enterprise-workspaces');
  const catalog = read('registered-device-catalog');
  if (registry.length > 50 || !Array.isArray(workspaces.workspaces) || !Array.isArray(catalog.devices) ||
      !catalog.devices.some(entry => entry.descriptor?.deviceId === deviceId)) {
    throw new Error('Managed runtime configuration is incomplete');
  }
  const bytes = Buffer.from(JSON.stringify({ version: 1, deviceId, registry, workspaces, catalog }));
  if (bytes.length > 128000) throw new Error('Managed runtime configuration exceeds runtime limit');
  return bytes.toString('base64');
}

// Runs as the existing runtime user through the installer's private stdin transport.
const seedScript = String.raw`
import base64
import json
import os
import stat
import subprocess
import sys
import tempfile

def stamp(info):
    return (info.st_dev, info.st_ino, info.st_mtime_ns, info.st_ctime_ns, info.st_size, info.st_mode, info.st_uid)

root = os.path.expanduser(os.path.join('~/Library/Application Support', sys.argv[1]))
raw = base64.b64decode(os.environ['AGLIT_MANAGED_RUNTIME_DATA_B64'], validate=True)
data = json.loads(raw)
if len(raw) > 128000 or data.get('version') != 1:
    raise RuntimeError('Invalid managed runtime setup payload')
os.makedirs(root, mode=0o700, exist_ok=True)
root_stat = os.lstat(root)
if not stat.S_ISDIR(root_stat.st_mode) or root_stat.st_uid != os.getuid():
    raise RuntimeError('Managed runtime root custody mismatch')
key = os.path.join(root, 'app-rsa-key.pem')
key_stat = os.lstat(key)
if not stat.S_ISREG(key_stat.st_mode) or key_stat.st_uid != os.getuid() or key_stat.st_mode & 0o077:
    raise RuntimeError('Managed runtime identity custody mismatch')
own = [entry for entry in data['registry'] if entry.get('deviceId') == data['deviceId']]
if len(own) != 1:
    raise RuntimeError('Managed runtime identity is ambiguous')
actual = subprocess.run(['/usr/bin/openssl', 'pkey', '-in', key, '-pubout', '-outform', 'DER'], capture_output=True, check=True).stdout
expected = subprocess.run(['/usr/bin/openssl', 'pkey', '-pubin', '-outform', 'DER'], input=own[0]['deviceIdentity']['publicKey'].encode(), capture_output=True, check=True).stdout
if actual != expected:
    raise RuntimeError('Managed runtime identity does not match registered key')
file = os.path.join(root, 'managed-device-data.json')
previous = None
if os.path.lexists(file):
    previous = os.lstat(file)
    if not stat.S_ISREG(previous.st_mode) or previous.st_uid != os.getuid() or previous.st_mode & 0o077:
        raise RuntimeError('Managed runtime data custody mismatch')
    with open(file, 'rb') as handle:
        old = handle.read(128001)
    if len(old) > 128000 or json.loads(old).get('version') != 1:
        raise RuntimeError('Unsupported existing managed runtime data')
    if old == raw:
        raise SystemExit(0)
fd, temporary = tempfile.mkstemp(prefix='.managed-device-data-', dir=root)
try:
    with os.fdopen(fd, 'wb') as handle:
        os.fchmod(handle.fileno(), 0o600)
        handle.write(raw)
        handle.flush()
        os.fsync(handle.fileno())
    current_key = os.lstat(key)
    if stamp(current_key) != stamp(key_stat) or os.lstat(root)[:3] != root_stat[:3]:
        raise RuntimeError('Managed runtime custody changed during installation')
    if os.path.lexists(file) != (previous is not None) or previous is not None and stamp(os.lstat(file)) != stamp(previous):
        raise RuntimeError('Managed runtime data changed during installation')
    os.replace(temporary, file)
finally:
    if os.path.exists(temporary):
        os.unlink(temporary)
`;
module.exports = { runtimeDataBase64, seedScriptBase64: Buffer.from(seedScript).toString('base64') };
