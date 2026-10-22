'use strict';
// A private owner decision changes capacity only, never publication authority.
const fs = require('node:fs'), path = require('node:path');
const files = require('./package-receipt-files.cjs');
const { fields } = require('./github-package-contract.cjs');
const schema = require('./windows-publication-stage-budget.schema.json');
const DEFAULT = Object.freeze({ pending: 8, pendingBytes: 16 * 1024 ** 3 });
const LEAF = 'windows-publication-stage-budget.json';
const need = (value, reason = 'publication-stage-budget-policy-unavailable') => { if (!value) throw Error(reason); };
const directoryStamp = value => [value.dev, value.ino, value.uid, value.gid, value.mode, value.birthtimeNs].map(String).join(':');
const fileStamp = value => [value.dev, value.ino, value.size, value.mode, value.uid, value.gid, value.nlink, value.mtimeNs, value.ctimeNs].map(String).join(':');

function parse(bytes, sourceRoot) {
  try {
    const text = bytes.toString('utf8'); need(Buffer.from(text).equals(bytes));
    const policy = JSON.parse(text), tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}\[\]:,]/g) || [], keys = [];
    for (let index = 0; index < tokens.length - 1; index++) {
      if (tokens[index].startsWith('"') && tokens[index + 1] === ':') keys.push(JSON.parse(tokens[index]));
    }
    need(new Set(keys).size === keys.length && fields(policy, schema) && policy.sourceRoot === sourceRoot);
    files.canonical(policy.sourceRoot); return policy;
  } catch { throw Error('publication-stage-budget-policy-unavailable'); }
}

function admit(sourceRoot) {
  need(process.platform === 'win32'); files.directory(sourceRoot);
  const stateDirectory = path.join(sourceRoot, '.deploy-state'), file = path.join(stateDirectory, LEAF);
  files.canonical(file);
  let before;
  try { before = fs.lstatSync(file, { bigint: true }); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  let original, fd, stateStamp, closed = false;
  const rootStamp = directoryStamp(fs.lstatSync(sourceRoot, { bigint: true }));
  try {
    if (before) {
      need(before.isFile() && !before.isSymbolicLink() && before.nlink === 1n && before.size > 0n && before.size <= 8192n);
      files.directory(stateDirectory, true); stateStamp = directoryStamp(fs.lstatSync(stateDirectory, { bigint: true }));
      original = files.read(file); need(original); parse(original.bytes, sourceRoot);
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    }
    const limits = original ? Object.freeze({ pending: schema.properties.maxPending.const, pendingBytes: schema.properties.maxPendingBytes.const }) : DEFAULT;
    const evidence = original ? Object.freeze({ policySha256: original.sha256, maxPending: limits.pending, maxPendingBytes: limits.pendingBytes }) : null;
    const verify = () => {
      need(!closed); files.directory(sourceRoot);
      need(directoryStamp(fs.lstatSync(sourceRoot, { bigint: true })) === rootStamp);
      if (!original) need(files.read(file) === null);
      else {
        files.directory(stateDirectory, true);
        need(directoryStamp(fs.lstatSync(stateDirectory, { bigint: true })) === stateStamp);
        need(fileStamp(fs.fstatSync(fd, { bigint: true })) === original.stamp);
        files.unchanged(file, original);
      }
    };
    const close = () => { if (!closed) { closed = true; if (fd !== undefined) fs.closeSync(fd); } };
    const assertCapacity = (usage, reservedBytes) => {
      verify();
      need(usage && Object.keys(usage).sort().join(',') === 'bytes,count' && Number.isSafeInteger(usage.count) && usage.count >= 0 && Number.isSafeInteger(usage.bytes) && usage.bytes >= 0 && Number.isSafeInteger(reservedBytes) && reservedBytes > 0);
      need(usage.count < limits.pending && usage.bytes + reservedBytes <= limits.pendingBytes, 'publication-stage-pending-capacity');
    };
    verify(); return Object.freeze({ limits, evidence, verify, assertCapacity, close });
  } catch (error) { if (fd !== undefined) fs.closeSync(fd); throw error; }
}
module.exports = { admit };
