'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const derive = key => [...crypto.createHash('sha256').update(key).digest().subarray(0, 16)]
  .map(byte => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join('');

function prepare(resources, userData, managed) {
  const root = path.join(userData, 'deploy', 'chrome-extension-managed');
  const metadataPath = path.join(root, 'metadata.json');
  const keyPath = path.join(root, 'managed-extension.pem');
  const manifest = JSON.parse(fs.readFileSync(path.join(resources, 'manifest.json'), 'utf8'));
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  let publicKey = Buffer.from(manifest.key, 'base64');
  const existing = fs.existsSync(metadataPath);
  if (managed || existing) {
    if (existing && !fs.existsSync(keyPath)) throw new Error('Existing managed extension key is missing; identity must be recovered in place.');
    if (!fs.existsSync(keyPath)) {
      const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
      fs.writeFileSync(keyPath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
    }
    const stat = fs.lstatSync(keyPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384) throw new Error('Invalid managed extension key file.');
    publicKey = crypto.createPublicKey(crypto.createPrivateKey(fs.readFileSync(keyPath))).export({ type: 'spki', format: 'der' });
    if (existing && JSON.parse(fs.readFileSync(metadataPath, 'utf8')).extensionId !== derive(publicKey)) {
      throw new Error('Managed extension identity does not match its existing key.');
    }
  }
  const extensionId = derive(publicKey);
  const target = managed || existing ? path.join(root, 'unpacked') : path.join(userData, 'chrome-extension');
  const lock = path.join(root, '.unpacked-prepare.lock');
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const owner = Number(fs.readFileSync(lock, 'utf8'));
    if (!Number.isSafeInteger(owner) || owner <= 0) throw new Error('Invalid extension preparation lock.');
    try { process.kill(owner, 0); throw new Error('Extension preparation is already running.'); }
    catch (probe) { if (probe.code !== 'ESRCH') throw probe; }
    fs.unlinkSync(lock); fd = fs.openSync(lock, 'wx', 0o600);
  }
  fs.writeFileSync(fd, String(process.pid));
  const stage = path.join(root, `.unpacked-stage-${crypto.randomUUID()}`);
  const hash = crypto.createHash('sha256');
  const browserFiles = ['background.js', 'user-scripts.js', 'popup.html', 'popup.js', 'scripts.html', 'scripts.js', 'managed-update.html', 'managed-update.js'];
  try {
    fs.mkdirSync(stage, { mode: 0o700 });
    for (const name of browserFiles) {
      const source = path.join(resources, name);
      if (!fs.lstatSync(source).isFile()) throw new Error(`Missing extension resource: ${name}`);
      const bytes = fs.readFileSync(source); hash.update(name); hash.update(bytes);
      fs.writeFileSync(path.join(stage, name), bytes);
    }
    fs.cpSync(path.join(resources, 'icons'), path.join(stage, 'icons'), { recursive: true });
    for (const name of Object.values(manifest.icons || {})) { hash.update(name); hash.update(fs.readFileSync(path.join(stage, name))); }
    const prepared = { ...manifest, key: publicKey.toString('base64') };
    delete prepared.update_url;
    const text = JSON.stringify(prepared, null, 2) + '\n';
    hash.update(text); fs.writeFileSync(path.join(stage, 'manifest.json'), text);
    if (!fs.existsSync(target)) fs.renameSync(stage, target);
    else if (process.platform === 'darwin') {
      execFileSync('/usr/bin/python3', ['-c', 'import ctypes,os,sys\nlibc=ctypes.CDLL(None,use_errno=True)\nf=libc.renameatx_np\nf.argtypes=[ctypes.c_int,ctypes.c_char_p,ctypes.c_int,ctypes.c_char_p,ctypes.c_uint]\nf.restype=ctypes.c_int\nif f(-2,os.fsencode(sys.argv[1]),-2,os.fsencode(sys.argv[2]),2)!=0: raise OSError(ctypes.get_errno(),"Extension directory exchange failed")', stage, target], { timeout: 10000, stdio: 'ignore' });
    } else {
      // The old worker stays in memory. Publish complete files atomically and
      // manifest last; only the verified private updater activates new code.
      const publish = directory => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
          if (entry.name === 'manifest.json') continue;
          const source = path.join(directory, entry.name);
          const destination = path.join(target, path.relative(stage, source));
          if (entry.isDirectory()) { fs.mkdirSync(destination, { recursive: true }); publish(source); }
          else fs.renameSync(source, destination);
        }
      };
      publish(stage); fs.renameSync(path.join(stage, 'manifest.json'), path.join(target, 'manifest.json'));
    }
    const metadata = { extensionId, version: manifest.version, sourceHash: hash.digest('hex'), generatedAt: new Date().toISOString() };
    const temporary = metadataPath + `.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(metadata) + '\n', { mode: 0o600 });
    if (managed || existing) fs.renameSync(temporary, metadataPath); else fs.unlinkSync(temporary);
    return { extensionId, version: manifest.version, path: target };
  } finally { fs.rmSync(stage, { recursive: true, force: true }); fs.closeSync(fd); fs.unlinkSync(lock); }
}
module.exports = { prepare };
