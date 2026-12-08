'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
module.exports = function updateTiming(root, previous, candidate) {
  const phases = ['preparationEntered', 'codesignDone', 'registrationDone', 'cacheWarmDone',
    'executionWarmDone', 'executionWarmSkipped', 'prepareSent', 'quittingAcknowledged', 'oldProcessGone',
    'installationSwitched', 'startEntered', 'identityChecked', 'openReturned', 'pidFound', 'firstStatusAnswer',
    'continuityMatched', 'accept'];
  // Field names only (never values): which continuity fields the first answer lacked.
  let continuityPending = null;
  const times = Object.fromEntries(phases.map(name => [name, null]));
  const monotonic = {};
  let finished = false;
  const mark = name => {
    if (!phases.includes(name) || times[name] !== null) return;
    times[name] = new Date().toISOString();
    monotonic[name] = process.hrtime.bigint();
  };
  const elapsed = (a, b) => monotonic[a] === undefined || monotonic[b] === undefined ? null :
    Number(monotonic[b] - monotonic[a]) / 1e6;
  const pending = names => { if (continuityPending === null && Array.isArray(names)) continuityPending = names.filter(name => typeof name === 'string').slice(0, 8); };
  return {mark, pending, finish(outcome) {
    if (finished) return;
    finished = true;
    const record = {kind: 'aglit-update-timing-v1', id: crypto.randomUUID(),
      platform: process.platform, from: previous.version, to: candidate.version,
      sourceCommit: candidate.sourceCommit, outcome, ...times, continuityPending,
      outageMs: elapsed('oldProcessGone', 'firstStatusAnswer'),
      launchMs: elapsed('startEntered', 'pidFound'),
      openMs: elapsed('identityChecked', 'openReturned'),
      acceptanceMs: elapsed('oldProcessGone', 'accept'),
      continuityMs: elapsed('firstStatusAnswer', 'continuityMatched')};
    // Logging must not change the accepted/rollback result. One append per attempt,
    // including manual CLI updates whose stderr does not go to updater.log.
    let fd;
    try {
      fd = fs.openSync(path.join(root, 'updater.log'), fs.constants.O_WRONLY | fs.constants.O_APPEND |
        fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW || 0), 0o600);
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 ||
          process.platform !== 'win32' && stat.uid !== process.getuid()) throw Error('Private updater log required');
      fs.writeSync(fd, JSON.stringify(record) + '\n');
    } catch (error) { process.stderr.write('Could not record update timing: ' + error.message + '\n'); }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }};
};
