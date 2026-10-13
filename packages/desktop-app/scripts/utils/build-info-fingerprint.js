'use strict';

const crypto = require('node:crypto');

// Preserve the producer's field and file order: native sealing and consumers must
// derive the same identity from the exact manifest, without changing its schema.
function computeBuildIdentity({ supervisorFingerprint, publisherFingerprint, files, uiBuild }) {
  const payload = JSON.stringify({
    supervisorFingerprint,
    publisherFingerprint,
    files: files.map(file => [file.path, file.sha256, file.bytes]),
    uiBuild,
  });
  const fingerprint = crypto.createHash('sha256').update(payload).digest('hex');
  return { fingerprint, buildId: fingerprint.slice(0, 12) };
}

module.exports = { computeBuildIdentity };
