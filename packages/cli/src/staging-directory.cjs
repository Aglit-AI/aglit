'use strict';
const fs = require('node:fs');
const path = require('node:path');

// The callback transfers custody only after its durable pending record is saved.
// Until then this fresh directory contains software, never the user's profile.
async function withStagingDirectory(parent, prefix, prepare) {
  if (!path.isAbsolute(parent) || fs.realpathSync(parent) !== parent ||
      fs.lstatSync(parent).isSymbolicLink() || path.basename(prefix) !== prefix) {
    throw new Error('Canonical update staging parent required');
  }
  const directory = fs.mkdtempSync(path.join(parent, prefix));
  const original = fs.lstatSync(directory);
  fs.chmodSync(directory, 0o700);
  try {
    return await prepare(directory);
  } catch (error) {
    const current = fs.lstatSync(directory);
    if (!current.isDirectory() || current.isSymbolicLink() ||
        current.dev !== original.dev || current.ino !== original.ino) {
      throw new Error('Failed update staging directory changed; preserved for recovery', {cause: error});
    }
    try {
      await fs.promises.rm(directory, {recursive: true, maxRetries: 3, retryDelay: 100});
    } catch {
      throw new Error('Failed update staging could not be removed; preserve it for recovery', {cause: error});
    }
    throw error;
  }
}

module.exports = {withStagingDirectory};
