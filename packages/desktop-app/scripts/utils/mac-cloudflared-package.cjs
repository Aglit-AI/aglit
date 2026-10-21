'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const need = value => { if (!value) throw Error('Pinned Mac ARM64 cloudflared input required'); };
const VERSION = '2025.8.1', BYTES = 39528688;
const SHA256 = '8d8a7a2c0114ae357919aeaf6f937244059202590d4f5e5f2c98bc10750c9344';
const keys = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === names.slice().sort().join(',');

function assertInputPolicy() {
  need(!process.env.CLOUDFLARED_VERSION || process.env.CLOUDFLARED_VERSION === VERSION);
  need(!process.env.CLOUDFLARED_BIN);
  const pin = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../scripts/deploy/public-cloudflared-macos-provenance.json'), 'utf8'));
  need(keys(pin, ['kind', 'platform', 'source', 'file']) &&
    keys(pin.source, ['vendor', 'version', 'url', 'bytes', 'sha256']) &&
    keys(pin.file, ['format', 'sourcePath', 'paths', 'cpu', 'subtype', 'machoKind', 'originalBytes', 'originalSha256', 'codePrefixSha256', 'codePrefixBytes']) &&
    pin.kind === 'aglit-public-cloudflared-macos-v1' && pin.platform === 'mac' &&
    pin.source.vendor === 'cloudflare' && pin.source.version === VERSION &&
    pin.source.url === `https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/cloudflared-darwin-arm64.tgz` &&
    pin.source.bytes === 19377433 && pin.source.sha256 === '2802da687e731e35bbf0edc86645ae6618135f0334c488dd7e0366c7f59ab1ed' &&
    pin.file.format === 'macho' && pin.file.sourcePath === 'cloudflared' &&
    JSON.stringify(pin.file.paths) === JSON.stringify(['Aglit AI.app/Contents/Resources/app.asar.unpacked/node_modules/cloudflared/bin/cloudflared']) &&
    pin.file.cpu === 0x100000c && pin.file.subtype === 0 && pin.file.machoKind === 2 &&
    pin.file.codePrefixBytes === 39203984 &&
    pin.file.codePrefixSha256 === '7679205e6e0ba688ce04b21e3971a757d7cd80fb11c8d3e681fcacb9f0b5b069' &&
    pin.file.originalBytes === BYTES && pin.file.originalSha256 === SHA256);
}

function assertBinary(file) {
  assertInputPolicy();
  const stamp = s => [s.dev, s.ino, s.size, s.mode, s.uid, s.gid, s.nlink, s.mtimeNs, s.ctimeNs].join(':');
  const before = fs.lstatSync(file, { bigint: true });
  need(before.isFile() && !before.isSymbolicLink() && before.nlink === 1n && before.size === BigInt(BYTES));
  if (process.platform === 'darwin') fs.accessSync(file, fs.constants.X_OK);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    need(stamp(fs.fstatSync(fd, { bigint: true })) === stamp(before));
    const header = Buffer.alloc(16);
    need(fs.readSync(fd, header, 0, 16, 0) === 16 && header.readUInt32LE(0) === 0xfeedfacf &&
      header.readUInt32LE(4) === 0x100000c && header.readUInt32LE(8) === 0 && header.readUInt32LE(12) === 2);
    const hash = crypto.createHash('sha256'), bytes = Buffer.alloc(128 * 1024);
    let at = 0, count;
    while ((count = fs.readSync(fd, bytes, 0, bytes.length, at))) {
      at += count; need(at <= BYTES); hash.update(bytes.subarray(0, count));
    }
    need(at === BYTES && hash.digest('hex') === SHA256 &&
      stamp(fs.fstatSync(fd, { bigint: true })) === stamp(before) &&
      stamp(fs.lstatSync(file, { bigint: true })) === stamp(before));
  } finally { fs.closeSync(fd); }
}
module.exports = { assertInputPolicy, assertBinary };
