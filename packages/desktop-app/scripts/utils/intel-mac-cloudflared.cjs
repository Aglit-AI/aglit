'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

// Keep the host's node_modules intact when building an Intel app on Apple silicon.
const version = '2026.10.4';
const url = 'https://github.com/cloudflare/cloudflared/releases/download/' + version + '/cloudflared-darwin-amd64.tgz';
const archiveHash = 'f11fbef4207d715892331917dafd437f032cf4b7137ed64dea3008338c1c613d';
const executableHash = 'fdec0f9a1c726f4c10283fc0cd70e602d510c72887b737270433c81a08c883a9';
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function prepareIntelTunnel(resources) {
  if (process.env.CLOUDFLARED_BIN || (process.env.CLOUDFLARED_VERSION && process.env.CLOUDFLARED_VERSION !== version))
    throw Error('Intel Mac builds require the pinned cloudflared release');
  const root = fs.realpathSync(resources);
  const directory = path.join(root, 'app.asar.unpacked/node_modules/cloudflared/bin');
  if (fs.realpathSync(directory) !== directory) throw Error('Expected the packaged cloudflared directory');
  const file = path.join(directory, 'cloudflared');
  const work = fs.mkdtempSync(path.join(directory, '.intel-'));
  try {
    const options = { maxBuffer: 64 * 1024 * 1024, timeout: 120000 };
    const archive = execFileSync('/usr/bin/curl', ['-q', '-fsSL', '--proto', '=https', '--retry', '2', url], options);
    if (digest(archive) !== archiveHash) throw Error('Intel cloudflared archive checksum differs');
    const binary = execFileSync('/usr/bin/tar', ['-xzOf', '-', 'cloudflared'], { ...options, input: archive });
    if (digest(binary) !== executableHash) throw Error('Intel cloudflared executable checksum differs');
    const temp = path.join(work, 'cloudflared');
    fs.writeFileSync(temp, binary, { mode: 0o755, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
module.exports = { prepareIntelTunnel };
