'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');

const phases = [
  'before-ingress-fence', 'before-local-writer-pause', 'before-legacy-stop',
  'before-capture', 'before-import', 'before-candidate-activation', 'before-commit',
  'commit-only-recovery', 'public-open-orange-verified',
];
const rollbacks = ['original-restored', 'public-original-verified'];
const hex = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function validateDirectory(dir) {
  const s = fs.lstatSync(dir);
  if (!s.isDirectory() || fs.realpathSync(dir) !== dir || s.uid !== process.getuid() || (s.mode & 0o077)) {
    throw Error('Private original cutover journal directory required');
  }
}
function syncDirectory(dir) {
  const fd = fs.openSync(dir, fs.constants.O_RDONLY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function journalPath(state) {
  validateDirectory(state);
  const dir = path.join(state, 'candidate.lock');
  validateDirectory(dir);
  return path.join(dir, 'open-orange-cutover.json');
}
function checkedBinding(binding) {
  const {owner, bindingSha256, previousSourceSha, previousArtifactSha256,
    candidateSourceSha, candidateArtifactSha256} = binding;
  if (!uuid.test(owner) || ![bindingSha256, previousArtifactSha256, candidateArtifactSha256].every(v => hex.test(v)) ||
      ![previousSourceSha, candidateSourceSha].every(v => commit.test(v)) ||
      previousArtifactSha256 === candidateArtifactSha256) throw Error('Exact original Staging cutover binding required');
  return {owner, bindingSha256, previousSourceSha, previousArtifactSha256, candidateSourceSha, candidateArtifactSha256};
}
function readCutoverJournal(state, binding) {
  const file = journalPath(state);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let data;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.nlink !== 1 || stat.size > 8192) {
      throw Error('Private original cutover journal required');
    }
    data = JSON.parse(fs.readFileSync(fd, 'utf8'));
  } finally { fs.closeSync(fd); }
  if (data.version !== 1 || !uuid.test(data.token) || JSON.stringify(data.binding) !== JSON.stringify(checkedBinding(binding)) ||
      !Array.isArray(data.phases) || data.phases.length > phases.length + rollbacks.length) throw Error('Cutover journal binding differs');
  let position = 0, restored = false, completed = false;
  for (const phase of data.phases) {
    if (completed) throw Error('Cutover phase followed a terminal receipt');
    if (phase === phases[position] && !restored) {
      position++;
      completed = phase === 'public-open-orange-verified';
    } else if (phase === 'original-restored' && position > 0 && position <= phases.indexOf('commit-only-recovery') && !restored) {
      restored = true;
    } else if (phase === 'public-original-verified' && restored) completed = true;
    else throw Error('Cutover phase ordering differs');
  }
  return data;
}
function writeDurable(file, data) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(data)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

// The caller must already hold the candidate slot and the original installer
// custody. This journal does not grant permission to run or resume a migration.
function createCutoverJournal(state, binding) {
  const file = journalPath(state);
  const record = {version:1, binding:checkedBinding(binding), token:randomUUID(), phases:[]};
  writeDurable(file, record);
  syncDirectory(path.dirname(file));
  return journalWriter(state, binding, record);
}

function resumeCutoverJournal(state, binding) {
  return journalWriter(state, binding, readCutoverJournal(state, binding));
}

function journalWriter(state, binding, record) {
  const file = journalPath(state);
  return {
    token:record.token,
    get phases() { return [...record.phases]; },
    record(phase) {
      const prior = readCutoverJournal(state, binding);
      if (prior.token !== record.token || JSON.stringify(prior.phases) !== JSON.stringify(record.phases)) throw Error('Cutover journal owner changed');
      const last = prior.phases.at(-1);
      const rollback = phase === 'original-restored' && phases.indexOf(last) >= 0 && phases.indexOf(last) < phases.indexOf('commit-only-recovery');
      const rollbackClosed = phase === 'public-original-verified' && last === 'original-restored';
      const forward = typeof phase === 'string' && phase === phases[prior.phases.length] && !prior.phases.includes('original-restored');
      if (!rollback && !rollbackClosed && !forward) throw Error('Invalid next Staging cutover phase');
      const next = {...prior, phases:[...prior.phases, phase]};
      const temporary = file + '.' + randomUUID();
      try {
        writeDurable(temporary, next);
        fs.renameSync(temporary, file);
        syncDirectory(path.dirname(file));
        record.phases = next.phases;
      } finally {
        if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
      }
    },
  };
}

module.exports = {createCutoverJournal, readCutoverJournal, resumeCutoverJournal};
