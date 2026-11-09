// Keep node:crypto independent of the filesystem adapters: assert's browser
// dependencies can initialize this module while adapters are still loading.
const { Buffer } = require('buffer/');
const { sha256 } = require('@noble/hashes/sha256');
module.exports = {
  randomUUID: () => globalThis.crypto.randomUUID(),
  createHash(algorithm) {
    if (algorithm !== 'sha256') throw Error('Unsupported sync digest');
    let input;
    return { update(bytes) { input = typeof bytes === 'string' ? Buffer.from(bytes) : bytes; return this; }, digest(format) { const hash = Buffer.from(sha256(input)); return format ? hash.toString(format) : hash; } };
  },
};
