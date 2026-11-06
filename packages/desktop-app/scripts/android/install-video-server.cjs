#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const release = require('../../api/src/services/tool/first-party-providers/android/tools/scrcpy-server-release.json');

async function main() {
  const root = path.join(os.homedir(), '.aglit-ai/tools/scrcpy', release.version);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const directory = fs.lstatSync(root);
  if (!directory.isDirectory() || directory.isSymbolicLink() || fs.realpathSync(root) !== root ||
      process.platform !== 'win32' && (directory.uid !== process.getuid() || (directory.mode & 0o077)))
    throw Error('Private original-user encoder directory required');
  const file = path.join(root, 'scrcpy-server');
  const valid = bytes => bytes.length === release.bytes &&
    createHash('sha256').update(bytes).digest('hex') === release.sha256;
  if (fs.existsSync(file)) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || !valid(fs.readFileSync(file)))
      throw Error('Preserve the existing unqualified encoder; inspect it before replacement');
  } else {
    const response = await fetch(release.url, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error('Official Android encoder download failed');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!valid(bytes)) throw Error('Official Android encoder size or SHA-256 mismatch');
    fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
  }
  console.log(JSON.stringify({ ok: true, version: release.version, path: file, sha256: release.sha256 }));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
