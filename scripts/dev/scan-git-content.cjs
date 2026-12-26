'use strict';
// Local Git object inspection only. Never include content or raw Git errors in diagnostics.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const gitBinary = fs.existsSync('/usr/bin/git') ? '/usr/bin/git' : 'git';
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const sensitiveFile = /(?:^|\/)(?:\.env(?:\..+)?|\.netrc|_netrc|\.pgpass|\.npmrc\.private|id_(?:rsa|dsa|ed25519|ecdsa)|(?:service[-_]?account|credentials|client_secret|application_default_credentials)[^/]*\.json|[^/]+\.(?:p12|pfx|jks|keystore|key|kdbx)|(?:\.aws|\.config\/gcloud)\/credentials|\.ssh\/config)$/i;
const patterns = [
  ['private key', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----|PuTTY-User-Key-File-\d+:/],
  ['access token', /(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[\w]{40,}|glpat-[\w-]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}|sk-(?:proj-|svcacct-|ant-)?[\w-]{24,}|(?:sk|rk)_(?:live|test)_[\w]{18,}|xox[baprs]-[\w-]{12,}|npm_[\w]{30,}|tskey-(?:auth|api)-[\w-]{16,}|eyJ[\w-]{12,}\.eyJ[\w-]{10,}\.[\w-]{12,})/],
  ['embedded credentials', /(?:[a-z][\w+.-]{1,18}:\/\/[^/\s:@]{0,128}:[^\s/@]{3,}@|https:\/\/hooks\.slack\.com\/services\/[\w/-]{24,}|\bBearer\s+[\w.+/=-]{20,})/i],
  ['private network identifier', /\btail[a-f0-9]{6,}\.ts\.net\b|\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b(?!\/10)/i],
  ['personal email address', /\b[a-z0-9._%+-]+@(?:gmail|hotmail|outlook|yahoo|icloud|protonmail)\.com\b/i],
  ['payment card number', /\b(?:card[_ -]?number|credit[_ -]?card|pan)["']?\s*[:=]\s*["']?(?:\d[ -]?){12,18}\d\b/i],
  ['sensitive personal identifier', /\b(?:ssn|social security(?: number)?)["']?\s*[:=]\s*["']?\d{3}[- ]?\d{2}[- ]?\d{4}\b/i],
];
function classify(line) {
  for (const [label, pattern] of patterns) if (pattern.test(line)) return label;
  const assignments = /(?:^|[^a-z0-9])(?:password|passwd|pwd|api[_-]?key|access[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret|secret(?:[_-]?key)?|token)["']?\s*[:=]\s*(?:(["'])([^"'\r\n]{6,})\1|([a-z0-9_+/=.!@-]{8,}))/gi;
  for (const m of line.matchAll(assignments)) {
    const value = m[2] || m[3];
    if (!m[2] && /^(?:undefined|function|process\.env\.|string\b|boolean\b)/.test(value)) continue;
    if (/^(?:<[^>]+>|\$\{[^}]+\}|\$[\w.]+|your[-_ ].*|replace[-_ ]?me|redacted|example|placeholder|x+|\*+)$/i.test(value)) continue;
    if (m[2] || /^\s*[\w.-]*(?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*[\w+/@!-]+\s*$/i.test(line) || (!/^(?:process\.env\.|[a-zA-Z]+\.)/.test(value) && /[0-9+/@!=-]/.test(value)) || /^\s*[A-Z0-9_]+\s*=/.test(line)) return 'literal credential';
  }
}
function check(text, file, line, commit) {
  const kind = classify(text);
  if (kind) reject(kind, file, line, commit);
}
function reject(kind, file, line, commit) {
  const where = classify(file) || /[\x00-\x1f]/.test(file) ? '[redacted path]' : file;
  throw Error('Sensitive data blocked (' + kind + ') in ' + where + ':' + line +
    (commit ? ' at ' + commit.slice(0, 12) : '') + '. Remove it from the outgoing changes and history. Values withheld.');
}
function git(root, args) {
  const result = spawnSync(gitBinary, ['--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], {
    cwd: root, windowsHide: true, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  if (result.error || result.status !== 0) throw Error('Sensitive data check could not read Git objects. Publication blocked.');
  return result.stdout;
}
function checkName(name, commit) {
  check(name, name, 1, commit);
  if (sensitiveFile.test(name) && !/\.env\.(example|sample|template|dist)$/i.test(name))
    reject('sensitive filename', name, 1, commit);
}
function scanText(name, text) {
  checkName(name);
  text.replace(/\0/g, '').split('\n').forEach((line, i) => check(line, name, i + 1));
}
function scanDiff(root, refs, message, commit) {
  message.split('\n').forEach((line, i) => check(line, 'commit message', i + 1, commit));
  const command = refs.length === 1 && oid.test(refs[0]) ? ['diff-tree', '--root', '-r', '--no-commit-id'] : ['diff'];
  const patch = git(root, [...command, '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames',
    '--ignore-submodules=none', '--raw', '-z', '-p', '-U0', '--text', ...refs, '--']);
  if (!patch) return;
  // Read the NUL-terminated raw records first. Git emits one patch per
  // record in the same order, even for whitespace and non-ASCII names.
  const names = [];
  let pos = 0;
  while (patch[pos] === ':') {
    const end = patch.indexOf('\0', pos);
    const next = patch.indexOf('\0', end + 1);
    if (end < 0 || next < 0) throw Error('Invalid Git diff. Publication blocked.');
    const name = patch.slice(end + 1, next);
    if (patch[end - 1] !== 'D') checkName(name, commit);
    names.push(name);
    pos = next + 1;
  }
  let file = -1, line = 0;
  while (pos < patch.length) {
    const end = patch.indexOf('\n', pos + 1);
    const row = patch.slice(pos + 1, end < 0 ? patch.length : end);
    pos = end < 0 ? patch.length : end;
    if (row.startsWith('diff --git ')) { file++; line = 0; continue; }
    const hunk = /^@@ -[\d,]+ \+(\d+)/.exec(row);
    if (hunk) { line = Number(hunk[1]); continue; }
    if (line && row.startsWith('+')) {
      check(row.slice(1).replace(/\0/g, ''), names[file], line++, commit);
    }
  }
  if (file + 1 !== names.length) throw Error('Incomplete Git diff. Publication blocked.');
}
function scanTree(root, base, tree, message) {
  if (!oid.test(base) || !oid.test(tree)) throw Error('Invalid tree for sensitive data check.');
  scanDiff(root, [base, tree], message);
}
function scanRange(root, head, base, remote) {
  if (!oid.test(head) || (base && !oid.test(base))) throw Error('Invalid range for sensitive data check.');
  const args = ['rev-list', '--parents', head];
  if (base) args.push('^' + base);
  else if (/^[a-zA-Z0-9_.-]+$/.test(remote || '')) args.push('--not', '--remotes=' + remote);
  // Include side branches and intermediate commits, even if a later change removes a credential.
  const commits = git(root, args).trim();
  if (!commits) return;
  for (const record of commits.split('\n')) {
    const [id, parent] = record.split(' ');
    scanDiff(root, parent ? [parent, id] : [id], git(root, ['show', '-s', '--format=%B', id]), id);
  }
}
module.exports = { scanTree, scanRange, scanDiff, scanText };
