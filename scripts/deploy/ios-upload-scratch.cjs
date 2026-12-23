'use strict';
// Only fresh instrumented altool scratch. No legacy temp-directory deletion authority.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const files = require('./package-receipt-files.cjs');
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const LIMIT = { capsules: 4096, pending: 8, entries: 4096, journalEntries: 100000, payloadBytes: 1024 ** 3, pendingBytes: 2 * 1024 ** 3, journalBytes: 256 * 1024 ** 2, intentBytes: 2 * 1024 ** 2 };
const fail = reason => { const error = Error(reason); error.scratchReason = reason; throw error; };
const need = (value, reason) => { if (!value) fail(reason); };
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const json = value => Buffer.from(`${JSON.stringify(value)}\n`);
const stat = file => fs.lstatSync(file, { bigint: true });
const ident = s => [s.ino, s.mode, s.uid, s.gid, s.nlink, s.size, s.birthtimeNs, s.mtimeNs, s.ctimeNs].map(String);
const dirIdent = s => [s.ino, s.mode, s.uid, s.gid, s.birthtimeNs].map(String);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function owned(s, directory = false) { return (directory ? s.isDirectory() : s.isFile()) && !s.isSymbolicLink() && s.uid === BigInt(process.getuid()) && (directory || s.nlink === 1n) && !(s.mode & 0o022n); }
function absent(file) { try { fs.lstatSync(file); return false; } catch (error) { if (error.code === 'ENOENT') return true; throw error; } }
function budget(deadline) { need(Date.now() < deadline, 'scratch-budget-exhausted'); }
function capture(program, args, deadline, maximum = 8 * 1024 ** 2, input) {
  budget(deadline);
  const result = spawnSync(program, args, { input, encoding: 'utf8', timeout: Math.min(8000, Math.max(1, deadline - Date.now())), maxBuffer: maximum, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } });
  need(!result.error && !result.signal && result.status === 0 && result.stderr === '' && typeof result.stdout === 'string' && Buffer.byteLength(result.stdout) < maximum, 'native-inventory-unavailable');
  return result.stdout;
}
function machine(home, deadline) {
  need(process.platform === 'darwin' && typeof process.getuid === 'function', 'native-mac-required');
  files.directory(home); const data = '/System/Volumes/Data';
  need(fs.statSync(home).dev === fs.statSync(data).dev, 'original-data-volume-required');
  const platform = capture('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], deadline, 1024 ** 2);
  const hardware = /"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"/.exec(platform)?.[1];
  const plist = capture('/usr/sbin/diskutil', ['info', '-plist', data], deadline, 1024 ** 2);
  const volume = capture('/usr/bin/plutil', ['-extract', 'VolumeUUID', 'raw', '-o', '-', '-'], deadline, 16384, plist).trim();
  need(hardware && UUID.test(hardware.toLowerCase()) && UUID.test(volume.toLowerCase()), 'native-device-identity-unavailable');
  return { hardware: hardware.toUpperCase(), volume: volume.toUpperCase(), uid: process.getuid() };
}
function processRows(deadline) {
  const output = capture('/bin/ps', ['-axo', 'pid=,ppid=,uid=,lstart=,command='], deadline);
  const rows = new Map();
  for (const line of output.split('\n').filter(Boolean)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/.exec(line);
    need(match && !rows.has(Number(match[1])), 'native-process-inventory-incomplete');
    rows.set(Number(match[1]), { pid: Number(match[1]), parent: Number(match[2]), uid: Number(match[3]), birth: match[4], command: match[5] });
  }
  need(rows.has(process.pid), 'native-process-inventory-incomplete'); return rows;
}
function nativeClosed(work, owner, childPid, allowOwner, deadline) {
  const rows = processRows(deadline); need(!rows.has(childPid), 'upload-child-still-present');
  if (!allowOwner) need(!rows.has(owner.pid), 'original-upload-owner-still-present');
  const ancestors = new Set([process.pid]); let current = process.ppid;
  while (current > 0 && !ancestors.has(current)) { ancestors.add(current); need(rows.has(current), 'native-ancestor-inventory-incomplete'); current = rows.get(current).parent; }
  for (const row of rows.values()) {
    if (ancestors.has(row.pid)) continue;
    need(!row.command.includes(work), 'native-scratch-process-present');
    need(!/(?:^|[\s/])(?:altool|iTMSTransporter|Transporter)(?:[\s/]|$|\.app\b)|com\.apple\.transporter/i.test(row.command), 'native-upload-process-present');
  }
  // lsof's cwd, txt and mapped-file names are all included; no +D traversal.
  const references = capture('/usr/sbin/lsof', ['-nP', '-Fpcfn'], deadline, 32 * 1024 ** 2);
  let pid = null;
  for (const line of references.split('\n').filter(Boolean)) {
    if (line[0] === 'p') { need(/^p\d+$/.test(line), 'native-open-inventory-incomplete'); pid = Number(line.slice(1)); }
    else if (line[0] === 'n') { need(pid !== null, 'native-open-inventory-incomplete'); if (!ancestors.has(pid)) need(line.slice(1) !== work && !line.slice(1).startsWith(work + path.sep), 'native-scratch-reference-present'); }
  }
}
function readBounded(file, maximum) {
  files.canonical(file); const before = stat(file); need(owned(before) && !(before.mode & 0o077n) && before.size > 0n && before.size <= BigInt(maximum), 'original-scratch-evidence-unavailable');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { const bytes = fs.readFileSync(fd); need(same(ident(fs.fstatSync(fd, { bigint: true })), ident(before)) && same(ident(stat(file)), ident(before)), 'original-scratch-evidence-changed'); return { bytes, sha256: hash(bytes), identity: ident(before) }; } finally { fs.closeSync(fd); }
}
function updateOperation(capsule, record, expected, fields) {
  const next = { ...record, ...fields }; files.replace(path.join(capsule, 'operation.json'), json(next), expected); return { record: next, expected: files.read(path.join(capsule, 'operation.json')) };
}
function digest(file, expected, deadline, beforeClose) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); const first = fs.fstatSync(fd, { bigint: true });
  try {
    need(owned(first) && same(ident(first), expected), 'scratch-file-changed');
    const h = crypto.createHash('sha256'), buffer = Buffer.alloc(1024 ** 2); let n, total = 0;
    while ((n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) { budget(deadline); h.update(buffer.subarray(0, n)); total += n; }
    need(BigInt(total) === first.size && same(ident(fs.fstatSync(fd, { bigint: true })), expected) && same(ident(stat(file)), expected), 'scratch-file-changed');
    const sha256 = h.digest('hex'); if (beforeClose) beforeClose(sha256); return sha256;
  } finally { fs.closeSync(fd); }
}
function inventory(work, deadline, hashes = true) {
  if (absent(work)) return [];
  const rows = [], stack = [{ file: work, relative: '' }]; let bytes = 0;
  while (stack.length) {
    budget(deadline); need(rows.length < LIMIT.entries, 'scratch-entry-bound');
    const { file, relative } = stack.pop(); need(Buffer.byteLength(relative) <= 2048 && !/[\x00-\x1f\x7f]/.test(relative), 'unknown-scratch-entry');
    const s = stat(file); need(owned(s, s.isDirectory()), 'unknown-scratch-entry');
    if (s.isDirectory()) {
      need(relative.split(path.sep).length < 32, 'scratch-depth-bound'); rows.push({ relative, type: 'directory', identity: dirIdent(s) });
      const names = fs.readdirSync(file).sort(); need(names.length <= LIMIT.entries, 'scratch-entry-bound');
      for (const name of names.reverse()) stack.push({ file: path.join(file, name), relative: relative ? path.join(relative, name) : name });
    } else {
      bytes += Number(s.size); need(bytes <= LIMIT.payloadBytes, 'scratch-byte-bound');
      rows.push({ relative, type: 'file', identity: ident(s), bytes: Number(s.size), ...(hashes ? { sha256: digest(file, ident(s), deadline) } : {}) });
    }
  }
  return rows.sort((a, b) => a.relative.localeCompare(b.relative));
}
const UNFINISHED = ['upload-failed', 'cleaning', 'cleanup-deferred'];
function recordedFailure(r) {
  const t = r?.uploadTerminal;
  return UNFINISHED.includes(r?.state) && t?.semanticSuccess === false
    && Number.isSafeInteger(t.childPid) && t.childPid > 0 && hash(json(t)) === r.uploadTerminalSha256
    && Date.parse(r.createdAt) <= Date.parse(t.observedAt);
}
// The upload tool exited with an error or was stopped, so its temporary files are
// useless: a retry starts over. The audit record keeps the failure.
function failedUpload(r) {
  const t = r?.uploadTerminal;
  return recordedFailure(r) && (t.error === true || typeof t.signal === 'string' || Number.isSafeInteger(t.status) && t.status !== 0);
}
// Exit zero with a logged error is ambiguous until a receipt shows Apple processed it.
function unprovenUpload(r) {
  const t = r?.uploadTerminal;
  return recordedFailure(r) && t.status === 0 && t.error === false && t.signal === null;
}
function inspectRoot(root, deadline) {
  files.directory(root, true); const capsules = fs.readdirSync(root).filter(name => !['.admission-lock', '.collection-cursor.json'].includes(name));
  need(capsules.length < LIMIT.capsules, 'scratch-capsule-bound');
  let pending = 0, payloadBytes = 0, auditBytes = 0, entries = 0; const resumable = [], failed = [], unproven = [];
  for (const name of capsules) {
    budget(deadline); need(UUID.test(name), 'unknown-scratch-capsule'); const capsule = path.join(root, name); files.directory(capsule, true);
    let record;
    try { record = JSON.parse(files.read(path.join(capsule, 'operation.json'))?.bytes); } catch { record = null; }
    const work = path.join(capsule, 'work'), isPending = !record || record.state !== 'cleaned' || !absent(work);
    if (isPending) pending++;
    if (failedUpload(record)) failed.push(capsule);
    if (unprovenUpload(record)) unproven.push({ capsule, record });
    if (record && ['cleaning', 'cleanup-deferred', 'upload-succeeded'].includes(record.state) && record.uploadTerminal?.semanticSuccess === true) resumable.push(capsule);
    const stack = [capsule];
    while (stack.length) {
      budget(deadline); need(++entries <= LIMIT.journalEntries, 'scratch-journal-entry-bound'); const file = stack.pop(), s = stat(file);
      need(owned(s, s.isDirectory()), 'unknown-scratch-entry');
      if (s.isDirectory()) { const names = fs.readdirSync(file); need(names.length <= LIMIT.journalEntries, 'scratch-journal-entry-bound'); for (const name of names) stack.push(path.join(file, name)); }
      else if (file.startsWith(work + path.sep)) payloadBytes += Number(s.size);
      else auditBytes += Number(s.size);
      need(payloadBytes <= LIMIT.pendingBytes && auditBytes <= LIMIT.journalBytes, 'scratch-pending-byte-bound');
    }
  }
  return { capsules: capsules.length, pending, payloadBytes, auditBytes, resumable, failed, unproven };
}
function lockRoot(root, deadline) {
  const lock = path.join(root, '.admission-lock');
  if (!absent(lock)) {
    files.directory(lock, true); const ownerFile = path.join(lock, 'owner.json'), original = files.read(ownerFile);
    need(original && fs.readdirSync(lock).join(',') === 'owner.json', 'scratch-admission-lock-unknown'); const owner = JSON.parse(original.bytes);
    need(owner.kind === 'aglit-ios-upload-scratch-lock-v1' && Number.isSafeInteger(owner.pid) && owner.pid > 0, 'scratch-admission-lock-unknown');
    need(!processRows(deadline).has(owner.pid), 'scratch-admission-busy'); files.unchanged(ownerFile, original); fs.unlinkSync(ownerFile); fs.rmdirSync(lock); files.syncDirectory(root);
  }
  files.exclusiveDirectory(lock); const ownerFile = path.join(lock, 'owner.json'); files.exclusive(ownerFile, json({ kind: 'aglit-ios-upload-scratch-lock-v1', pid: process.pid })); const original = files.read(ownerFile), identity = dirIdent(stat(lock));
  return () => { files.unchanged(ownerFile, original); need(same(dirIdent(stat(lock)), identity) && fs.readdirSync(lock).join(',') === 'owner.json', 'scratch-admission-lock-changed'); fs.unlinkSync(ownerFile); fs.rmdirSync(lock); files.syncDirectory(root); };
}
// The Apple client can log transient 500s, retry internally, then report a
// successful delivery. Keep the original terminal record. A separate, closed
// TestFlight receipt must bind the delivery and processing to this exact scope.
const externalRoot = () => path.join(os.homedir(), 'Library/Application Support/Aglit Computer Use (Staging)/Aglit AI (Staging)/pipelines/external');
const TESTFLIGHT_STEPS = ['ios/staging', 'ios/testflight'];
function processedUpload(receiptId, root) {
  need(UUID.test(receiptId), 'invalid-testflight-receipt');
  const external = externalRoot();
  const receipt = readBounded(path.join(external, 'receipts', receiptId + '.json'), 1024 ** 2);
  const r = JSON.parse(receipt.bytes), attempt = path.basename(r.attemptDirectory);
  need(r.id === receiptId && r.kind === 'command' && TESTFLIGHT_STEPS.includes(r.nodeKey) &&
    r.packageName === '@aglit-ai/mobile-app' && r.status === 'succeeded' && r.exitCode === 0 &&
    r.executionStarted === true && r.closureConfirmed === true && UUID.test(attempt) &&
    r.attemptDirectory === path.join(external, 'commands', receiptId, attempt) &&
    r.verified?.targetDeviceId === r.targetDeviceId && r.verified?.sourceDeviceId === r.sourceDeviceId &&
    r.targetDeviceId && r.sourceDeviceId, 'testflight-execution-not-confirmed');
  const log = readBounded(path.join(r.attemptDirectory, 'log.json'), 1024 ** 2);
  const { complete, truncated, chunks } = JSON.parse(log.bytes);
  need(complete === true && truncated === false && Array.isArray(chunks) &&
    chunks.every((c, i) => c.sequence === i + 1 && typeof c.text === 'string'), 'incomplete-upload-log');
  const lines = chunks.map(c => c.text.trim());
  const one = pattern => {
    const matches = lines.flatMap((line, index) => {
      const match = line.match(pattern);
      return match ? [{ index, match }] : [];
    });
    need(matches.length === 1, 'ambiguous-apple-delivery');
    return matches[0];
  };
  const success = one(/^UPLOAD SUCCEEDED with no errors$/);
  const delivery = one(/^Delivery UUID: ([a-f0-9-]{36})$/i);
  const evidence = one(/Upload scratch cleanup preserved: upload-not-verified; original evidence: (.+)$/);
  const processed = one(/Found processed iOS build ([\d.]+) \((\d+)\)$/);
  // Production prints the finished build number; Staging prints a fixed line.
  const finished = one(r.nodeKey === 'ios/testflight' ? /iOS deployment complete! Version ([\d.]+) \(build (\d+)\)$/
    : /^Pipeline completed staging internal TestFlight distribution$/);
  const id = path.basename(path.dirname(evidence.match[1]));
  need(UUID.test(id) && evidence.match[1] === path.join(root, id, 'operation.json') &&
    UUID.test(delivery.match[1].toLowerCase()) && success.index < delivery.index &&
    delivery.index < evidence.index && evidence.index < processed.index && processed.index < finished.index &&
    (r.nodeKey === 'ios/staging' || processed.match[1] === finished.match[1] && processed.match[2] === finished.match[2]) &&
    !lines.some(line => /required agreement|ERROR:\s+\[altool\.|UPLOAD FAILED/i.test(line)) &&
    !lines.slice(success.index).some(line => /\bERROR\s*:/i.test(line)), 'unconfirmed-apple-processing');
  return { id, source: r.sourceCommit, startedAt: r.startedAt, completedAt: r.completedAt,
    receiptId, receiptSha256: receipt.sha256, logSha256: log.sha256, delivery: delivery.match[1],
    version: processed.match[1], build: processed.match[2] };
}
function verifyProcessedTerminal(record, proof) {
  const t = record.uploadTerminal;
  need(proof.id === record.id && proof.source === record.source.revision &&
    UNFINISHED.includes(record.state) &&
    t?.semanticSuccess === false && t.status === 0 && !t.error && t.signal === null &&
    Number.isSafeInteger(t.childPid) && t.childPid > 0 && hash(json(t)) === record.uploadTerminalSha256 &&
    Date.parse(proof.startedAt) <= Date.parse(record.createdAt) &&
    Date.parse(record.createdAt) <= Date.parse(t.observedAt) &&
    Date.parse(t.observedAt) <= Date.parse(proof.completedAt) &&
    (!record.appleProcessing || same(record.appleProcessing, proof)), 'unmatched-testflight-terminal');
}
// The receipt of the pipeline step that ran this upload, matched by source and time.
function findProof(record, root, deadline) {
  const directory = path.join(externalRoot(), 'receipts');
  if (absent(directory)) return null;
  const created = Date.parse(record.createdAt), observed = Date.parse(record.uploadTerminal.observedAt);
  for (const name of fs.readdirSync(directory)) {
    budget(deadline);
    const id = name.replace(/\.json$/, ''), file = path.join(directory, name);
    // A receipt is last written after its step ended, so older files cannot match.
    if (!UUID.test(id) || id === name || fs.lstatSync(file).mtimeMs < observed) continue;
    try {
      const r = JSON.parse(readBounded(file, 1024 ** 2).bytes);
      if (!TESTFLIGHT_STEPS.includes(r.nodeKey) || r.sourceCommit !== record.source.revision ||
        !(Date.parse(r.startedAt) <= created && observed <= Date.parse(r.completedAt))) continue;
      const proof = processedUpload(id, root);
      if (proof.id === record.id) return proof;
    } catch { /* Not proof of this upload; keep looking. */ }
  }
  return null;
}
// Close every finished upload before counting, so old records cannot block a new one.
// Anything unproven or changed stays. Leaves half the time budget for the upload itself.
function closeFinishedUploads(root, device, deadline) {
  const usage = inspectRoot(root, deadline), stop = Date.now() + Math.max(0, deadline - Date.now()) / 2;
  const close = (capsule, failed, proof) => {
    const result = reconcileCapsule(root, capsule, device, false, stop, failed, proof);
    console.log('iOS upload scratch', path.basename(capsule), result.disposition, result.reason);
  };
  for (const capsule of usage.resumable) if (Date.now() < stop) close(capsule, false);
  for (const capsule of usage.failed) if (Date.now() < stop) close(capsule, true);
  for (const { capsule, record } of usage.unproven) {
    if (Date.now() >= stop) break;
    let proof = null;
    try { proof = findProof(record, root, stop); } catch { /* Out of time; the next upload retries. */ }
    if (proof) close(capsule, false, proof);
  }
  return usage.resumable.length || usage.failed.length || usage.unproven.length ? inspectRoot(root, deadline) : usage;
}
function inspectTestFlight(receiptId, collect) {
  need(process.platform === 'darwin', 'native-mac-required');
  const root = path.join(os.homedir(), '.aglit-ai/pipelines/release-artifacts/.ios-upload-scratch');
  const deadline = Date.now() + 45000;
  files.directory(root, true);
  const release = lockRoot(root, deadline);
  try {
    const usage = inspectRoot(root, deadline);
    const proof = processedUpload(receiptId, root), capsule = path.join(root, proof.id);
    const record = JSON.parse(files.read(path.join(capsule, 'operation.json')).bytes);
    const device = machine(os.homedir(), deadline);
    validateRecord(root, capsule, record, device, false, proof);
    need(same(dirIdent(stat(record.work)), record.workIdentity), 'original-scratch-directory-changed');
    nativeClosed(record.work, record.owner, record.uploadTerminal.childPid, false, deadline);
    const result = collect ? reconcileCapsule(root, capsule, device, false, deadline, false, proof)
      : { disposition: 'verified', entries: inventory(record.work, deadline).length };
    return { ...result, id: proof.id, version: proof.version, build: proof.build,
      pendingBefore: usage.pending, pendingAfter: inspectRoot(root, deadline).pending };
  } finally { release(); }
}
function validateRecord(root, capsule, record, device, failed, proof) {
  need(record?.kind === 'aglit-ios-upload-scratch-v1' && record.version === 1 && UUID.test(record.id) && capsule === path.join(root, record.id) && record.work === path.join(capsule, 'work') && same(record.device, device) && record.workIdentity && record.owner?.uid === device.uid && Number.isSafeInteger(record.owner.pid) && record.owner.pid > 0 && typeof record.owner.birth === 'string' && record.owner.birth.length < 128 && /^[a-f0-9]{40}$/.test(record.source?.revision) && /^[a-f0-9]{64}$/.test(record.helperSha256), 'original-scratch-custody-unavailable');
  if (proof) verifyProcessedTerminal(record, proof);
  else if (failed) need(failedUpload(record), 'original-upload-failure-unavailable');
  else need(record.uploadTerminal?.semanticSuccess === true && record.uploadTerminal.status === 0 && record.uploadTerminal.error === false && record.uploadTerminal.signal === null && Number.isSafeInteger(record.uploadTerminal.childPid) && record.uploadTerminal.childPid > 0 && hash(json(record.uploadTerminal)) === record.uploadTerminalSha256, 'original-upload-success-unavailable');
}
function validPlan(plan, record) {
  need(plan?.kind === 'aglit-ios-upload-scratch-delete-v1' && plan.version === 1 && plan.id === record.id && plan.uploadTerminalSha256 === record.uploadTerminalSha256 && same(plan.device, record.device) && same(plan.workIdentity, record.workIdentity) && Array.isArray(plan.entries) && plan.entries.length <= LIMIT.entries, 'original-scratch-intent-unavailable');
  const map = new Map(); let bytes = 0;
  for (const entry of plan.entries) {
    need(typeof entry.relative === 'string' && (entry.relative === '' || !path.isAbsolute(entry.relative) && path.normalize(entry.relative) === entry.relative && !entry.relative.split(path.sep).includes('..')) && !map.has(entry.relative) && ['file', 'directory'].includes(entry.type) && Array.isArray(entry.identity) && entry.identity.length === (entry.type === 'file' ? 9 : 5) && entry.identity.every(value => typeof value === 'string' && /^\d+$/.test(value)), 'original-scratch-intent-unavailable');
    if (entry.type === 'file') { need(/^[a-f0-9]{64}$/.test(entry.sha256) && Number.isSafeInteger(entry.bytes) && entry.bytes >= 0 && entry.bytes <= LIMIT.payloadBytes, 'original-scratch-intent-unavailable'); bytes += entry.bytes; }
    map.set(entry.relative, entry);
  }
  need(bytes <= LIMIT.payloadBytes && map.get('')?.type === 'directory' && same(map.get('').identity, record.workIdentity), 'original-scratch-intent-unavailable'); return map;
}
function reconcileCapsule(root, capsule, device, allowOwner, deadline, failed = false, proof) {
  const file = path.join(capsule, 'operation.json'); let expected = files.read(file), record = JSON.parse(expected.bytes), deleted = 0;
  const update = fields => { const next = updateOperation(capsule, record, expected, fields); record = next.record; expected = next.expected; };
  try {
    validateRecord(root, capsule, record, device, failed, proof); files.directory(capsule, true);
    const allowed = /^(?:operation\.json|delete-intent\.json|completion\.json|work|deletion-[a-f0-9-]{36}\.jsonl)$/;
    const entries = fs.readdirSync(capsule); need(entries.every(name => allowed.test(name)) && entries.filter(name => name.startsWith('deletion-')).length < 8, 'unknown-scratch-capsule-entry');
    if (!absent(record.work)) need(same(dirIdent(stat(record.work)), record.workIdentity), 'original-scratch-directory-changed');
    nativeClosed(record.work, record.owner, record.uploadTerminal.childPid, allowOwner, deadline);
    const intentFile = path.join(capsule, 'delete-intent.json'); let intent, intentBytes;
    if (absent(intentFile)) {
      need(!record.deletePlanSha256 && !absent(record.work), 'original-scratch-intent-unavailable');
      intent = { kind: 'aglit-ios-upload-scratch-delete-v1', version: 1, id: record.id, device, workIdentity: record.workIdentity, uploadTerminalSha256: record.uploadTerminalSha256, entries: inventory(record.work, deadline) };
      intentBytes = json(intent); need(intentBytes.length <= LIMIT.intentBytes, 'scratch-intent-byte-bound'); files.exclusive(intentFile, intentBytes);
    } else { const original = readBounded(intentFile, LIMIT.intentBytes); intentBytes = original.bytes; intent = JSON.parse(intentBytes); }
    const planSha256 = hash(intentBytes), plan = validPlan(intent, record); need(!record.deletePlanSha256 || record.deletePlanSha256 === planSha256, 'original-scratch-intent-changed');
    const current = inventory(record.work, deadline);
    for (const entry of current) { const original = plan.get(entry.relative); need(original && original.type === entry.type && same(original.identity, entry.identity) && (entry.type === 'directory' || original.sha256 === entry.sha256), 'scratch-intent-tree-changed'); }
    update({ state: 'cleaning', deletePlanSha256: planSha256, ...(proof ? { appleProcessing: proof } : {}) });
    nativeClosed(record.work, record.owner, record.uploadTerminal.childPid, allowOwner, deadline);
    const journal = path.join(capsule, `deletion-${crypto.randomUUID()}.jsonl`), fd = fs.openSync(journal, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    files.syncDirectory(capsule);
    try {
      const targets = [...plan.values()].sort((a, b) => a.type !== b.type ? a.type === 'file' ? -1 : 1 : (b.relative ? b.relative.split(path.sep).length : 0) - (a.relative ? a.relative.split(path.sep).length : 0));
      for (const entry of targets) {
        budget(deadline); const target = entry.relative ? path.join(record.work, entry.relative) : record.work;
        if (absent(target)) continue;
        if (entry.type === 'file') { need(same(ident(stat(target)), entry.identity), 'scratch-file-changed'); digest(target, entry.identity, deadline, sha256 => { need(sha256 === entry.sha256, 'scratch-file-changed'); fs.unlinkSync(target); }); }
        else { const s = stat(target); need(owned(s, true) && same(dirIdent(s), entry.identity) && fs.readdirSync(target).length === 0, 'scratch-directory-changed'); fs.rmdirSync(target); }
        deleted++; fs.writeFileSync(fd, json({ relative: entry.relative, type: entry.type, identity: entry.identity, disposition: 'unlinked' })); fs.fsyncSync(fd); files.syncDirectory(path.dirname(target));
      }
    } finally { fs.closeSync(fd); }
    need(absent(record.work), 'scratch-directory-remains');
    const completionFile = path.join(capsule, 'completion.json');
    if (absent(completionFile)) files.exclusive(completionFile, json({ kind: 'aglit-ios-upload-scratch-complete-v1', id: record.id, deletePlanSha256: planSha256, uploadTerminalSha256: record.uploadTerminalSha256, plannedEntries: plan.size, completedAt: new Date().toISOString() }));
    else { const completion = JSON.parse(files.read(completionFile).bytes); need(completion.kind === 'aglit-ios-upload-scratch-complete-v1' && completion.id === record.id && completion.deletePlanSha256 === planSha256 && completion.uploadTerminalSha256 === record.uploadTerminalSha256, 'original-scratch-completion-changed'); }
    update({ state: 'cleaned', cleanupReason: 'original-owned-scratch-closed', cleanedAt: new Date().toISOString(), nativeScratchReferenceClosureVerified: true, nativeDescendantClosureVerified: false });
    return { disposition: 'removed', reason: 'original-owned-scratch-closed', evidence: file, deletedEntries: deleted };
  } catch (error) {
    const reason = error.scratchReason || 'scratch-cleanup-unavailable';
    try { update({ state: 'cleanup-deferred', cleanupReason: reason }); } catch { /* Preserve the original record and intent. */ }
    return { disposition: 'deferred', reason, evidence: file };
  }
}
function collectUploadScratch() {
  if (process.platform !== 'darwin') return { disposition: 'preserved', reason: 'native-mac-required' };
  const deadline = Date.now() + 45000, home = os.homedir(); let release;
  try {
    const releaseRoot = path.join(home, '.aglit-ai/pipelines/release-artifacts'), root = path.join(releaseRoot, '.ios-upload-scratch');
    if (absent(root)) return { disposition: 'empty' };
    files.directory(home); files.directory(releaseRoot); files.directory(root, true);
    release = lockRoot(root, deadline);
    const usage = inspectRoot(root, deadline);
    if (!usage.resumable.length) return usage.pending ? { disposition: 'preserved', reason: 'no-verified-successful-scratch', pending: usage.pending } : { disposition: 'empty' };
    const device = machine(home, deadline);
    const freeBytes = () => { try { const s = fs.statfsSync(root, { bigint: true }); return String(s.bavail * s.bsize); } catch { return null; } };
    const cursorPath=path.join(root,'.collection-cursor.json');let previous=files.read(cursorPath),lastId=null;
    if(previous){const value=JSON.parse(previous.bytes);need(value&&Object.keys(value).sort().join(',')==='kind,lastId,version'&&value.kind==='aglit-ios-upload-scratch-cursor-v1'&&value.version===1&&UUID.test(value.lastId),'unknown-scratch-cursor');lastId=value.lastId;}
    const sorted=usage.resumable.slice().sort(),offset=lastId===null?0:sorted.findIndex(capsule=>path.basename(capsule)>lastId),start=offset<0?0:offset;
    const selected=[...sorted.slice(start),...sorted.slice(0,start)].slice(0,8),rows=[],freeBytesBefore=freeBytes();
    for(const capsule of selected){
      budget(deadline);rows.push({id:path.basename(capsule),...reconcileCapsule(root,capsule,device,false,deadline)});
      files.replace(cursorPath,json({kind:'aglit-ios-upload-scratch-cursor-v1',version:1,lastId:path.basename(capsule)}),previous);previous=files.read(cursorPath);
      if(Date.now()>=deadline)break;
    }
    return { disposition:rows.some(row=>row.disposition==='removed')?'removed':'deferred',rows,freeBytesBefore,freeBytesAfter:freeBytes(),nativeDescendantClosureVerified:false };
  } catch (error) { return { disposition: 'deferred', reason: error.scratchReason || 'scratch-cleanup-unavailable' }; }
  finally { if (release) release(); }
}
// Preflight before the upload journal. Allocation still repeats all checks.
function checkStagingUploadCapacity() {
  const home = os.homedir(), root = path.join(home, '.aglit-ai/pipelines/release-artifacts/.ios-upload-scratch');
  if (absent(root)) return;
  const deadline = Date.now() + 45000;
  files.directory(home); files.directory(path.dirname(root)); files.directory(root, true);
  const release = lockRoot(root, deadline);
  try {
    const usage = closeFinishedUploads(root, machine(home, deadline), deadline);
    need(usage.pending < LIMIT.pending && usage.payloadBytes < LIMIT.pendingBytes, 'ios-upload-scratch-admission-scratch-pending-capacity');
  } finally { release(); }
}
async function prepareUploadScratch({ sourceRoot }) {
  const deadline = Date.now() + 45000, home = os.homedir(); let release;
  try {
    files.directory(sourceRoot); need(fs.realpathSync(sourceRoot) === sourceRoot, 'original-upload-source-unavailable');
    // Git must resolve this exact source, never an unrelated containing home index.
    const rootCheck = capture('git', ['-C', sourceRoot, '-c', 'core.fsmonitor=false', '-c', 'diff.autoRefreshIndex=false', '-c', 'credential.interactive=false', 'rev-parse', '--show-toplevel'], deadline, 16384).trim();
    need(fs.realpathSync(rootCheck) === sourceRoot, 'original-upload-source-unavailable');
    const revision = capture('git', ['-C', sourceRoot, '-c', 'core.fsmonitor=false', '-c', 'credential.interactive=false', 'rev-parse', 'HEAD'], deadline, 16384).trim(); need(/^[a-f0-9]{40}$/.test(revision), 'original-upload-source-unavailable');
    const device = machine(home, deadline), releaseRoot = path.join(home, '.aglit-ai/pipelines/release-artifacts'); files.canonical(releaseRoot); fs.mkdirSync(releaseRoot, { recursive: true, mode: 0o700 }); files.directory(releaseRoot);
    const root = path.join(releaseRoot, '.ios-upload-scratch'); await files.privateDirectory(root); release = lockRoot(root, deadline);
    const usage = closeFinishedUploads(root, device, deadline);
    need(usage.pending < LIMIT.pending && usage.payloadBytes < LIMIT.pendingBytes, 'scratch-pending-capacity');
    const id = crypto.randomUUID(), capsule = path.join(root, id), work = path.join(capsule, 'work'); files.exclusiveDirectory(capsule);
    const ownerRow = processRows(deadline).get(process.pid); need(ownerRow.uid === process.getuid(), 'original-upload-owner-unavailable');
    let record = { kind: 'aglit-ios-upload-scratch-v1', version: 1, id, device, owner: { pid: process.pid, parentPid: process.ppid, uid: ownerRow.uid, birth: ownerRow.birth }, source: { root: sourceRoot, revision, identity: dirIdent(stat(sourceRoot)) }, helperSha256: hash(fs.readFileSync(__filename)), work, workIdentity: null, state: 'preparing', createdAt: new Date().toISOString() };
    const file = path.join(capsule, 'operation.json'); files.exclusive(file, json(record)); let expected = files.read(file);
    files.exclusiveDirectory(work); ({ record, expected } = updateOperation(capsule, record, expected, { workIdentity: dirIdent(stat(work)), state: 'uploading' }));
    release(); release = null; let completed = false, last;
    return {
      env: Object.freeze({ TMPDIR: work + path.sep, TMP: work + path.sep, TEMP: work + path.sep }),
      async complete(result, success) {
        if (completed) return last; completed = true;
        try {
          const childPid = Number.isSafeInteger(result?.pid) && result.pid > 0 ? result.pid : null;
          const marker = /\bERROR\s*:|\*\*\*\s*Error|(?:^|\n)\s*ERROR\b/i.test(String(result?.stdout || '') + '\n' + String(result?.stderr || ''));
          const semanticSuccess = success === true && result?.status === 0 && !result?.error && !result?.signal && !marker;
          const terminal = { childPid, status: result?.status ?? null, signal: result?.signal || null, error: Boolean(result?.error), semanticSuccess, observedAt: new Date().toISOString() };
          ({ record, expected } = updateOperation(capsule, record, expected, { state: semanticSuccess ? 'upload-succeeded' : 'upload-failed', uploadTerminal: terminal, uploadTerminalSha256: hash(json(terminal)) }));
          if (!semanticSuccess || !childPid) return last = { disposition: 'preserved', reason: semanticSuccess ? 'upload-child-identity-unavailable' : 'upload-not-verified', evidence: file };
          const cleanupDeadline = Date.now() + 45000; const currentDevice = machine(home, cleanupDeadline); need(same(currentDevice, device), 'original-device-identity-changed');
          const unlock = lockRoot(root, cleanupDeadline);
          try { last = reconcileCapsule(root, capsule, currentDevice, true, cleanupDeadline); } finally { unlock(); }
          return last;
        } catch (error) { return last = { disposition: 'deferred', reason: error.scratchReason || 'scratch-cleanup-unavailable', evidence: file }; }
      },
    };
  } catch (error) { fail(`ios-upload-scratch-admission-${error.scratchReason || 'unavailable'}`); }
  finally { if (release) release(); }
}
module.exports = { prepareUploadScratch, collectUploadScratch, checkStagingUploadCapacity };
if(require.main===module){
  if (process.argv.length === 4 && ['--inspect-testflight', '--collect-testflight'].includes(process.argv[2])) {
    const result = inspectTestFlight(process.argv[3], process.argv[2] === '--collect-testflight');
    console.log(JSON.stringify(result));
    if (result.disposition === 'deferred') process.exitCode = 1;
  } else if(process.argv.length!==3||process.argv[2]!=='--collect'){console.error('Exact original scratch collection required');process.exitCode=2;}
  else console.log(JSON.stringify(collectUploadScratch()));
}
