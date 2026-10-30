'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

// This key belongs to the same checkout as Wrangler's isolated local KV. Keep
// it across restarts so ordinary development does not invalidate its sessions.
function prepareMacLocalSessionSigningKey(environment) {
  if (environment.SESSION_HMAC_SECRET?.trim() || environment.AGLIT_EMAIL_LOGIN_SIGNING_KEY?.trim()) {
    return;
  }
  if (process.platform !== 'darwin') throw new Error('Mac local development required');

  const state = path.resolve(__dirname, '../../.wrangler/state/dev/local-auth');
  let directory = path.parse(state).root;
  for (const component of state.slice(directory.length).split(path.sep)) {
    directory = path.join(directory, component);
    try {
      fs.mkdirSync(directory, { mode: 0o700 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const info = fs.lstatSync(directory);
    if (!info.isDirectory() || info.isSymbolicLink() ||
        ![0, process.getuid()].includes(info.uid) || (info.mode & 0o022) ||
        fs.realpathSync(directory) !== directory ||
        (directory === state && (info.uid !== process.getuid() || (info.mode & 0o077)))) {
      throw new Error('Owned local authentication directory required');
    }
  }

  const file = path.join(state, 'session-hmac.key');
  let created;
  try {
    created = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT |
      fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    fs.writeFileSync(created, randomBytes(32).toString('hex') + '\n');
    fs.fsyncSync(created);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  } finally {
    if (created !== undefined) fs.closeSync(created);
  }

  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const info = fs.fstatSync(descriptor), current = fs.lstatSync(file);
    if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 ||
        (info.mode & 0o077) || info.size !== 65 ||
        current.dev !== info.dev || current.ino !== info.ino ||
        fs.realpathSync(file) !== file) {
      throw new Error('Private local session signing key required');
    }
    const key = fs.readFileSync(descriptor, 'utf8');
    const after = fs.fstatSync(descriptor), named = fs.lstatSync(file);
    if (!/^[0-9a-f]{64}\n$/.test(key) || after.size !== info.size ||
        after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs ||
        named.dev !== info.dev || named.ino !== info.ino) {
      throw new Error('Local session signing key changed during startup');
    }
    environment.SESSION_HMAC_SECRET = key.trim();
  } finally {
    fs.closeSync(descriptor);
  }
}

module.exports = { prepareMacLocalSessionSigningKey };
