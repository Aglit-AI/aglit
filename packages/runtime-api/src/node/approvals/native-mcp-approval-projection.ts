import fs from 'fs';
import os from 'os';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';

const DATABASE = 'native-mcp-approval-projection.sqlite';
const LOCK = '.native-mcp-approval-write-fence';
const FAILURE = '.native-mcp-approval-write-failure.json';
const PROTOCOL = 1;
const BATCH = 32;
const MAX_FILE = 2 * 1024 * 1024;
const MAX_BATCH = 8 * 1024 * 1024;
const held = new Set<string>();
const queued = new Map<string, Promise<void>>();
const activeScopes = new AsyncLocalStorage<ReadonlyMap<string, { active: boolean }>>();

async function serializeApprovalOperation<T>(sessionPath: string, work: () => Promise<T>): Promise<T> {
  const key = scope(sessionPath);
  const inherited = activeScopes.getStore();
  // Never wait on our own callback. Re-entry still passes through acquire(),
  // which rejects it before side effects and preserves failed mutation evidence.
  if (inherited?.get(key)?.active) return work();
  const previous = queued.get(key);
  let complete!: () => void;
  const current = new Promise<void>(resolve => { complete = resolve; });
  queued.set(key, current);
  const owner = { active: true };
  const context = new Map(inherited);
  context.set(key, owner);
  try {
    await previous;
    return await activeScopes.run(context, work);
  } finally {
    owner.active = false;
    complete();
    if (queued.get(key) === current) queued.delete(key);
  }
}

const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
function scope(sessionPath: string): string {
  const stat = fs.lstatSync(sessionPath);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unknown approval scope');
  return fs.realpathSync(sessionPath);
}
function database(sessionPath: string, create = false): any {
  const file = path.join(sessionPath, DATABASE);
  if (!create) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unknown approval projection');
  }
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=100');
  if (create) db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS coverage (
      id INTEGER PRIMARY KEY CHECK(id=1), protocol INTEGER NOT NULL,
      agent TEXT NOT NULL, session_path TEXT NOT NULL, epoch TEXT NOT NULL,
      revision INTEGER NOT NULL, complete INTEGER NOT NULL, dirty INTEGER NOT NULL,
      directory_identity TEXT NOT NULL, phase TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS files (
      name TEXT PRIMARY KEY, identity TEXT, digest TEXT,
      state TEXT NOT NULL CHECK(state IN ('unscanned','pending','clear','unknown')),
      verified INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS failures (
      id TEXT PRIMARY KEY, operation TEXT NOT NULL, observed_at TEXT NOT NULL);
  `);
  return db;
}
function directoryIdentity(sessionPath: string): string {
  const value = fs.lstatSync(path.join(sessionPath, 'tool-use'), { bigint: true });
  if (!value.isDirectory() || value.isSymbolicLink()) throw new Error('Unknown tool-use directory');
  return [value.dev,value.ino,value.mtimeNs,value.ctimeNs].join(':');
}
function fileIdentity(value: fs.BigIntStats): string {
  return [value.dev,value.ino,value.size,value.mtimeNs,value.ctimeNs].join(':');
}
export function inspectApprovalRecordStatus(record: unknown): 'pending' | 'running' | 'unknown' | 'settled' | 'absent' {
  const pending = new Set(['pending', 'pending_approval']);
  const running = new Set(['executing', 'running', 'starting']);
  const settled = new Set(['approved', 'rejected', 'completed', 'expired', 'cancelled', 'failed', 'not_required']);
  const statuses: string[] = [];
  if (!record || typeof record !== 'object' || Array.isArray(record)) return 'unknown';
  // logToolStart writes this exact root envelope before a response exists.
  // This establishes running lifecycle only; it grants no approval authority.
  const initial = record as Record<string, any>;
  const initialRequest = initial.request;
  const initialMetadata = initial.metadata;
  const initialNullResponse = initial.response === null && initial.isError === false &&
    typeof initial.timestamp === 'string' && Number.isFinite(Date.parse(initial.timestamp)) &&
    initialRequest && typeof initialRequest === 'object' && !Array.isArray(initialRequest) &&
    typeof initialRequest.toolName === 'string' && initialRequest.toolName.length > 0 &&
    initialRequest.arguments && typeof initialRequest.arguments === 'object' &&
    !Array.isArray(initialRequest.arguments) &&
    initialMetadata && typeof initialMetadata === 'object' && !Array.isArray(initialMetadata) &&
    initialMetadata.provider === 'mcp' && initialMetadata.mode === 'one-shot' &&
    initialMetadata.isExecuting === true && initialMetadata.status === 'executing' &&
    initialMetadata.approvalStatus === undefined &&
    typeof initialMetadata.employeeId === 'string' && initialMetadata.employeeId.length > 0 &&
    typeof initialMetadata.toolUseFileName === 'string' &&
    typeof initialMetadata.toolUseFilePath === 'string' &&
    path.basename(initialMetadata.toolUseFilePath) === initialMetadata.toolUseFileName &&
    initialMetadata.toolUseFileName.endsWith('.json');
  const stack: Array<{ value: unknown; depth: number }> = [{ value: record, depth: 0 }];
  let objects = 0;
  while (stack.length) {
    const { value, depth } = stack.pop()!;
    if (!value || typeof value !== 'object' || depth > 8 || ++objects > 64) return 'unknown';
    if (Array.isArray(value)) return 'unknown';
    const node = value as Record<string, unknown>;
    if (node.isExecuting != null) {
      if (typeof node.isExecuting !== 'boolean') return 'unknown';
      if (node.isExecuting) statuses.push('executing');
    }
    if (node.content === 'PENDING_APPROVAL') statuses.push('pending');
    for (const key of ['status', 'approvalStatus']) {
      const status = node[key];
      if (status === undefined) continue;
      if (typeof status !== 'string') return 'unknown';
      const normalized = status.toLowerCase();
      if (!pending.has(normalized) && !running.has(normalized) && !settled.has(normalized)) return 'unknown';
      statuses.push(normalized);
    }
    // Only execution/approval envelopes carry lifecycle authority. Domain payloads,
    // such as result.candidates[].status, are opaque and must not block settlement.
    // result's own envelope status remains evidence, including _meta.result.status.
    for (const key of ['response', 'metadata', '_meta', 'result']) {
      const child = node[key];
      if (child === undefined) continue;
      if (node === record && key === 'response' && initialNullResponse) continue;
      if (!child || typeof child !== 'object' || Array.isArray(child)) return 'unknown';
      stack.push({ value: child, depth: depth + 1 });
    }
  }
  if (new Set(statuses.filter(status => status === 'approved' || status === 'rejected')).size > 1) return 'unknown';
  if (statuses.some(status => pending.has(status))) return 'pending';
  if (statuses.some(status => running.has(status))) return 'running';
  return statuses.length ? 'settled' : 'absent';
}
function approvalState(bytes: Buffer, employeeId: string, sessionId: string): 'pending' | 'clear' | 'unknown' {
  try {
    const record = JSON.parse(bytes.toString());
    const object = (v: any) => v && typeof v === 'object' && !Array.isArray(v);
    if (!object(record)) return 'unknown';
    const metadata = record.metadata, response = record.response;
    if ((metadata != null && !object(metadata)) || (response != null && !object(response))) return 'unknown';
    if (metadata?.employeeId != null && metadata.employeeId !== employeeId) return 'unknown';
    if (metadata?.sessionId != null && metadata.sessionId !== sessionId) return 'unknown';
    if ((response?._meta != null && !object(response._meta)) ||
        (response?._meta?.result != null && !object(response._meta.result))) return 'unknown';
    const evidence = inspectApprovalRecordStatus(record);
    // Missing lifecycle evidence cannot establish a cleared approval.
    if (evidence === 'unknown' || evidence === 'running' || evidence === 'absent') return 'unknown';
    return evidence === 'pending' ? 'pending' : 'clear';
  } catch { return 'unknown'; }
}
function snapshotSync(file: string, agent: string) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > BigInt(MAX_FILE)) throw new Error('Unknown approval metadata');
  const descriptor = fs.openSync(file,'r');
  let bytes: Buffer;
  try {
    const buffer = Buffer.alloc(Math.min(MAX_FILE + 1, Number(stat.size) + 1));
    let offset = 0;
    while (offset < buffer.length) {
      const count = fs.readSync(descriptor,buffer,offset,buffer.length-offset,offset);
      if (!count) break;
      offset += count;
    }
    bytes = buffer.subarray(0,offset);
    if (fileIdentity(stat) !== fileIdentity(fs.fstatSync(descriptor,{bigint:true}))) throw new Error('Approval metadata changed');
  } finally { fs.closeSync(descriptor); }
  if (bytes.length > MAX_FILE || fileIdentity(stat) !== fileIdentity(fs.lstatSync(file, { bigint: true })))
    throw new Error('Approval metadata changed');
  return { identity: fileIdentity(stat), digest: sha(bytes), state: approvalState(bytes, agent, path.basename(path.dirname(path.dirname(file)))) };
}
async function snapshotAsync(file: string, agent: string) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const stat = await handle.stat({ bigint: true }), named = await fs.promises.lstat(file, { bigint: true });
    if (!stat.isFile() || named.isSymbolicLink() || stat.size > BigInt(MAX_FILE) ||
        fileIdentity(stat) !== fileIdentity(named)) throw new Error('Unknown approval metadata');
    const buffer = Buffer.alloc(Math.min(MAX_FILE + 1, Number(stat.size) + 1));
    let offset = 0;
    while (offset < buffer.length) {
      const result = await handle.read(buffer,offset,buffer.length-offset,offset);
      if (!result.bytesRead) break;
      offset += result.bytesRead;
    }
    const bytes = buffer.subarray(0,offset);
    if (bytes.length > MAX_FILE || fileIdentity(stat) !== fileIdentity(await handle.stat({ bigint: true })) ||
        fileIdentity(stat) !== fileIdentity(await fs.promises.lstat(file, { bigint: true })))
      throw new Error('Approval metadata changed');
    return { identity: fileIdentity(stat), digest: sha(bytes), state: approvalState(bytes, agent, path.basename(path.dirname(path.dirname(file)))), bytes: bytes.length };
  } finally { await handle.close(); }
}
const BOOT_SLACK_MS = 60_000;
const bootTimeMs = () => Date.now() - os.uptime() * 1000;
function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}
// A fence is held by one live process; it cannot outlive that process. Reclaim
// it only when the owner is provably gone: the fence predates this boot, or it
// names a different process from this boot that no longer exists. Age alone,
// same-process fences (HMR) and unreadable owners stay unknown.
// An owner record written before owners named their process can never be shown
// dead that way, so on a computer that is not restarted it stayed forever: one
// from 2026-11-17 failed every chat listing on Iris until 2026-12-13. Builds
// that wrote that format no longer run, so such a fence is reclaimed once it
// predates this process.
function reclaimDeadFence(lock: string): boolean {
  let before: fs.Stats;
  try { before = fs.lstatSync(lock); } catch { return false; }
  if (!before.isDirectory() || before.isSymbolicLink()) return false;
  let owner: { pid?: unknown; bootTime?: unknown } | null = null;
  try { owner = JSON.parse(fs.readFileSync(path.join(lock, 'owner.json'), 'utf8')); } catch { owner = null; }
  const boot = bootTimeMs();
  const ownerBoot = typeof owner?.bootTime === 'number' ? owner.bootTime : null;
  const previousBoot = before.mtimeMs < boot - BOOT_SLACK_MS && (ownerBoot === null || ownerBoot < boot - BOOT_SLACK_MS);
  const ownerPid = typeof owner?.pid === 'number' && Number.isInteger(owner.pid) ? owner.pid : null;
  const deadOwner = ownerPid !== null && ownerPid > 0 && ownerPid !== process.pid && ownerBoot !== null &&
    Math.abs(ownerBoot - boot) < BOOT_SLACK_MS && !processAlive(ownerPid);
  const legacyOwner = owner !== null && typeof owner === 'object' && owner.pid === undefined && owner.bootTime === undefined &&
    before.mtimeMs < Date.now() - process.uptime() * 1000 - BOOT_SLACK_MS;
  if (!previousBoot && !deadOwner && !legacyOwner) return false;
  const tomb = `${lock}.reclaimed-${randomUUID()}`;
  try { fs.renameSync(lock, tomb); } catch { return false; }
  // Another reclaimer may have replaced the fence between the check and rename.
  if (fs.lstatSync(tomb).ino !== before.ino) {
    try { fs.renameSync(tomb, lock); } catch { /* keep the tombstone for inspection */ }
    return false;
  }
  fs.rmSync(tomb, { recursive: true, force: true });
  console.warn(`[ApprovalFence] Reclaimed fence left by a ${previousBoot ? 'previous boot' : legacyOwner ? 'build that no longer runs' : `dead process ${ownerPid}`}: ${lock}`);
  return true;
}
function acquire(sessionPath: string): () => void {
  const key = scope(sessionPath);
  if (held.has(key)) throw new Error('Approval fence already owned');
  const lock = path.join(key, LOCK);
  try { fs.mkdirSync(lock, { mode: 0o700 }); }
  catch (error) {
    // EEXIST stays unknown unless its owner is provably dead (never by age).
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !reclaimDeadFence(lock)) throw error;
    fs.mkdirSync(lock, { mode: 0o700 });
  }
  held.add(key);
  try { fs.writeFileSync(path.join(lock,'owner.json'), JSON.stringify({ protocol: PROTOCOL, token: randomUUID(), pid: process.pid, bootTime: Math.round(bootTimeMs()) }), { flag:'wx', mode:0o600 }); }
  catch (error) { held.delete(key); throw error; } // Failed/partial locks remain unknown.
  return () => {
    held.delete(key);
    fs.unlinkSync(path.join(lock,'owner.json'));
    fs.rmdirSync(lock);
  };
}
export function ownsApprovalCoverageFence(sessionPath: string): boolean {
  try { return held.has(scope(sessionPath)); } catch { return false; }
}
export function withApprovalCoverageFence<T>(sessionPath: string, work: () => T): T {
  const release = acquire(sessionPath);
  try { return work(); } finally { release(); }
}
async function acquireAsync(sessionPath: string) {
  for (let attempt = 0; ; attempt++) {
    try { return acquire(sessionPath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt >= 100) throw error;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }
}
function startWrite(sessionPath: string): any | null {
  if (!fs.existsSync(path.join(sessionPath,DATABASE))) return null;
  const db = database(sessionPath);
  try {
    const meta = db.prepare('SELECT * FROM coverage WHERE id=1').get();
    if (!meta || meta.protocol !== PROTOCOL || meta.session_path !== scope(sessionPath)) throw new Error('Unknown approval coverage');
    // Persist before any filesystem/storage side effect. Crash cannot publish clear.
    db.prepare('UPDATE coverage SET revision=revision+1,dirty=1,complete=CASE WHEN directory_identity=? THEN complete ELSE 0 END WHERE id=1')
      .run(directoryIdentity(sessionPath));
    return db;
  } catch (error) { db.close(); throw error; }
}
function finishWrite(db: any, sessionPath: string, file?: string) {
  const meta = db.prepare('SELECT * FROM coverage WHERE id=1').get();
  db.exec('BEGIN IMMEDIATE');
  try {
    if (file) {
      const observed = snapshotSync(file, meta.agent);
      db.prepare('INSERT INTO files(name,identity,digest,state,verified) VALUES(?,?,?,?,1) ON CONFLICT(name) DO UPDATE SET identity=excluded.identity,digest=excluded.digest,state=excluded.state,verified=1')
        .run(path.basename(file),observed.identity,observed.digest,observed.state);
    }
    db.prepare('UPDATE coverage SET dirty=0,directory_identity=? WHERE id=1').run(directoryIdentity(sessionPath));
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
function failedWrite(db: any, operation: string) {
  db.prepare('INSERT INTO failures VALUES(?,?,?)').run(randomUUID(),operation,new Date().toISOString());
  // No backfill can adjudicate a lost approval/storage write from empty rows.
}
function retainPrecoverageFailure(sessionPath: string): void {
  // New writer failures preceding explicit migration must not disappear into an empty projection.
  const file = path.join(sessionPath,FAILURE);
  let descriptor: number;
  try { descriptor = fs.openSync(file,'wx',0o600); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return; throw error; }
  try {
    fs.writeFileSync(descriptor,JSON.stringify({protocol:PROTOCOL,event:'approval_mutation_failed',
      sessionPath:scope(sessionPath),observedAt:new Date().toISOString()}));
    fs.fsyncSync(descriptor);
  } finally { fs.closeSync(descriptor); }
}
export async function withApprovalMutationFence<T>(sessionPath: string, work: () => Promise<T>, file?: string): Promise<T> {
  return serializeApprovalOperation(sessionPath, () => mutateApprovalUnderFence(sessionPath, work, file));
}
async function mutateApprovalUnderFence<T>(sessionPath: string, work: () => Promise<T>, file?: string): Promise<T> {
  let release: () => void;
  try { release = await acquireAsync(sessionPath); }
  catch (error) {
    // A caller can swallow a rejected write before it owns the fence. Preserve that
    // failed intent independently; a later holder release must not manufacture clear.
    retainPrecoverageFailure(sessionPath);
    throw error;
  }
  let releaseAllowed = true;
  let db: any;
  try {
    db = startWrite(sessionPath);
    const result = await work();
    if (db) finishWrite(db, sessionPath, file);
    return result;
  } catch (error) {
    try { if (db) failedWrite(db,'approval_mutation_failed'); else retainPrecoverageFailure(sessionPath); }
    catch { releaseAllowed = false; } // Retain the unknown fence if even failure evidence cannot persist.
    throw error;
  }
  finally { db?.close(); if (releaseAllowed) release(); }
}
export function withApprovalMutationFenceSync<T>(sessionPath: string, work: () => T, file?: string): T {
  let release: () => void;
  try { release = acquire(sessionPath); }
  catch (error) { retainPrecoverageFailure(sessionPath); throw error; }
  let releaseAllowed = true;
  let db: any;
  try {
    db = startWrite(sessionPath);
    const result = work();
    if (db) finishWrite(db,sessionPath,file);
    return result;
  } catch (error) {
    try { if (db) failedWrite(db,'approval_mutation_failed'); else retainPrecoverageFailure(sessionPath); }
    catch { releaseAllowed = false; }
    throw error;
  }
  finally { db?.close(); if (releaseAllowed) release(); }
}
export async function fenceToolUseWrite<T>(file: string, work: () => Promise<T>): Promise<T> {
  // Session stop/hold/config writes share the same session fence and revision,
  // but are not tool-use projection entries.
  if (path.basename(file) === 'session-config.json') {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    return withApprovalMutationFence(path.dirname(file), work);
  }
  if (path.basename(path.dirname(file)) !== 'tool-use' || !file.endsWith('.json')) return work();
  return withApprovalMutationFence(path.dirname(path.dirname(file)),work,file);
}
export function fenceToolUseWriteSync<T>(file: string, work: () => T): T {
  if (path.basename(file) === 'session-config.json') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    return withApprovalMutationFenceSync(path.dirname(file), work);
  }
  if (path.basename(path.dirname(file)) !== 'tool-use' || !file.endsWith('.json')) return work();
  return withApprovalMutationFenceSync(path.dirname(path.dirname(file)),work,file);
}

/** Self-contained for the generated hook. Caller identity never supplies coverage. */
export function inspectApprovalProjection(sessionPath: string, employeeId: string, ownsFence = false): {
  status: 'pending' | 'clear' | 'unknown'; epoch?: string; revision?: number;
} {
  const fs = require('fs'), path = require('path');
  let db: any;
  try {
    const lock = path.join(sessionPath,'.native-mcp-approval-write-fence');
    if (fs.existsSync(path.join(sessionPath,'.native-mcp-approval-write-failure.json'))) return { status:'unknown' };
    if (fs.existsSync(lock) && !ownsFence) return { status:'unknown' };
    const file = path.join(sessionPath,'native-mcp-approval-projection.sqlite');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) return { status:'unknown' };
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(file,{readOnly:true});
    db.exec('PRAGMA busy_timeout=100');
    const version = db.prepare('PRAGMA data_version').get().data_version;
    db.exec('BEGIN');
    const meta = db.prepare('SELECT * FROM coverage WHERE id=1').get();
    const directory = fs.lstatSync(path.join(sessionPath,'tool-use'),{bigint:true});
    const identity = [directory.dev,directory.ino,directory.mtimeNs,directory.ctimeNs].join(':');
    if (!meta || meta.protocol !== 1 || meta.agent !== employeeId || meta.session_path !== fs.realpathSync(sessionPath) ||
        meta.complete !== 1 || meta.dirty !== 0 || !directory.isDirectory() || directory.isSymbolicLink() ||
        meta.directory_identity !== identity || db.prepare('SELECT 1 FROM failures LIMIT 1').get() ||
        db.prepare("SELECT 1 FROM files WHERE state IN ('unscanned','unknown') OR verified<>1 LIMIT 1").get())
      return { status:'unknown' };
    const pending = db.prepare("SELECT 1 FROM files WHERE state='pending' LIMIT 1").get();
    db.exec('ROLLBACK');
    const finalDirectory = fs.lstatSync(path.join(sessionPath,'tool-use'),{bigint:true});
    if ([finalDirectory.dev,finalDirectory.ino,finalDirectory.mtimeNs,finalDirectory.ctimeNs].join(':') !== identity ||
        db.prepare('PRAGMA data_version').get().data_version !== version) return { status:'unknown' };
    if (fs.existsSync(lock) && !ownsFence) return { status:'unknown' };
    return { status:pending?'pending':'clear', epoch:meta.epoch, revision:meta.revision };
  } catch { return { status:'unknown' }; }
  finally { db?.close(); }
}

/** One bounded async cursor batch; only the authenticated handler supplies scope. */
export async function advanceApprovalCoverage(sessionPath: string, employeeId: string, expectedEpoch?: string) {
  return serializeApprovalOperation(sessionPath, () => advanceCoverageUnderFence(sessionPath, employeeId, expectedEpoch));
}
async function advanceCoverageUnderFence(sessionPath: string, employeeId: string, expectedEpoch?: string) {
  const release = await acquireAsync(sessionPath);
  let db: any;
  try {
    const key = scope(sessionPath);
    if (fs.existsSync(path.join(key,FAILURE))) throw new Error('Precoverage approval write failure requires independent adjudication');
    const config = JSON.parse(await fs.promises.readFile(path.join(key,'session-config.json'),'utf8'));
    if (config.employeeId !== employeeId || config.pausedByUser === true || (config.terminalReason != null && config.terminalReason !== 'completed'))
      throw new Error('Protected or unknown original session');
    db = database(key,true);
    let meta = db.prepare('SELECT * FROM coverage WHERE id=1').get();
    if (meta && (meta.agent !== employeeId || meta.session_path !== key || meta.protocol !== PROTOCOL))
      throw new Error('Projection scope mismatch');
    if (expectedEpoch !== undefined && expectedEpoch !== meta?.epoch) throw new Error('Approval coverage cursor changed');
    if (db.prepare('SELECT 1 FROM failures LIMIT 1').get()) throw new Error('Failed approval write requires independent adjudication');
    if (!meta) {
      const names = (await fs.promises.readdir(path.join(key,'tool-use'))).filter(name=>name.endsWith('.json')).sort();
      if (names.length > 100000 || names.some(name=>path.basename(name)!==name)) throw new Error('Unknown metadata inventory');
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('INSERT INTO coverage VALUES(1,?,?,?,?,0,0,0,?,?)').run(PROTOCOL,employeeId,key,randomUUID(),directoryIdentity(key),'backfill');
        const add = db.prepare("INSERT INTO files(name,state,verified) VALUES(?,'unscanned',0)");
        // Yield insertion CPU work in fixed slices; no payload/history hydration.
        for (let i=0;i<names.length;i++) { add.run(names[i]); if (i%128===127) await new Promise<void>(resolve=>setImmediate(resolve)); }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      meta = db.prepare('SELECT * FROM coverage WHERE id=1').get();
    }
    if (meta.dirty || meta.directory_identity !== directoryIdentity(key)) throw new Error('Coverage changed outside a fenced writer');
    let processed = 0, bytes = 0;
    const rows = meta.phase === 'backfill'
      ? db.prepare("SELECT name FROM files WHERE state='unscanned' ORDER BY name LIMIT ?").all(BATCH)
      : db.prepare('SELECT name,identity FROM files WHERE verified=0 ORDER BY name LIMIT ?').all(BATCH);
    for (const row of rows) {
      if (bytes > MAX_BATCH - MAX_FILE) break;
      try {
        const observed = await snapshotAsync(path.join(key,'tool-use',row.name),employeeId);
        bytes += observed.bytes;
        db.prepare('UPDATE files SET identity=?,digest=?,state=?,verified=? WHERE name=?')
          .run(observed.identity,observed.digest,observed.state,meta.phase==='verify'?1:0,row.name);
      } catch {
        db.prepare("UPDATE files SET state='unknown',verified=1 WHERE name=?").run(row.name);
      }
      processed++;
    }
    db.prepare('UPDATE coverage SET revision=revision+1 WHERE id=1').run();
    if (meta.phase === 'backfill' && !db.prepare("SELECT 1 FROM files WHERE state='unscanned' LIMIT 1").get()) {
      db.prepare("UPDATE coverage SET phase='verify' WHERE id=1").run();
    } else if (meta.phase === 'verify' && !db.prepare('SELECT 1 FROM files WHERE verified=0 LIMIT 1').get()) {
      const finalConfig = JSON.parse(await fs.promises.readFile(path.join(key,'session-config.json'),'utf8'));
      if (finalConfig.employeeId !== employeeId || finalConfig.pausedByUser === true ||
          (finalConfig.terminalReason != null && finalConfig.terminalReason !== 'completed'))
        throw new Error('Protected original session changed during coverage');
      const names = (await fs.promises.readdir(path.join(key,'tool-use'))).filter(name=>name.endsWith('.json')).sort();
      const indexed = db.prepare('SELECT name FROM files ORDER BY name').all().map((row:any)=>row.name);
      if (JSON.stringify(names)!==JSON.stringify(indexed) || meta.directory_identity!==directoryIdentity(key))
        throw new Error('Approval coverage inventory changed');
      db.prepare("UPDATE coverage SET complete=1,phase='complete' WHERE id=1").run();
    }
    const current = db.prepare('SELECT * FROM coverage WHERE id=1').get();
    const counts = db.prepare('SELECT state,COUNT(*) count FROM files GROUP BY state').all();
    return { action:'native_mcp_approval_coverage', epoch:current.epoch, revision:current.revision,
      complete:current.complete===1, phase:current.phase, processed, bytes, counts,
      status:inspectApprovalProjection(key,employeeId,true).status };
  } finally { db?.close(); release(); }
}
