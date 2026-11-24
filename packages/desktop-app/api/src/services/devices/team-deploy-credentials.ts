import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { currentEnrollmentTeam } from '../remote/team-enrollment-trust';
import { readLocalSharedDeviceCredential, readTeamDeviceCredential, shareFileCredential } from './team-device-credentials';

const run = promisify(execFile);
export async function restrictToCurrentUser(file: string) {
  if (process.platform !== 'win32') return;
  // OpenSSH and the deploy store both refuse files other accounts can read.
  const user = `${process.env.USERDOMAIN ? process.env.USERDOMAIN + '\\' : ''}${os.userInfo().username}`;
  await run('icacls.exe', [file, '/inheritance:r', '/grant:r', `${user}:F`], { windowsHide: true, timeout: 15000 });
}

// A team is one machine: the device that holds the deploy store shares each
// deploy secret over the enrolled private channel, and every teammate's
// Pipeline rebuilds the same private store. Values never leave the API.
const service = 'aglit-deploy';
const indexUser = 'index';
const partChars = 8000; // the team channel bounds each value to 8192 characters
const valid = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
type Entry = { project: string; name: string; parts: number; sha256: string };
type Record = { version: 1; generation: string; updatedAt: string; payloadBase64: string };

export const sourceStore = (home = os.homedir()) => path.join(home, '.aglit-ai', 'deploy', 'secrets');
export const teamDeployStore = (home = os.homedir()) => path.join(home, '.aglit-ai', 'pipelines', 'deploy-credentials');
const part = (entry: { project: string; name: string }, index: number) => `${entry.project}/${entry.name}/${index}`;

function readRecord(file: string): Record | null {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return null;
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (record?.version !== 1 || typeof record.payloadBase64 !== 'string' || !record.payloadBase64 ||
      Buffer.from(record.payloadBase64, 'base64').toString('base64') !== record.payloadBase64) return null;
  return record;
}

/** Shares this device's deploy store. Several devices may hold stores; readers
 * merge them, and a name held with two different values is refused. */
async function shareDeployStore(storage: FileStorageManager, context: ToolExecutionContext) {
  const root = sourceStore();
  if (!fs.existsSync(root)) return;
  const entries: Entry[] = [];
  for (const project of fs.readdirSync(root).sort()) {
    // Bundle control keys belong to the retired bundle path, not to releases.
    if (!valid(project) || project === 'aglit-deploy-bundle-control') continue;
    const directory = path.join(root, project);
    if (!fs.lstatSync(directory).isDirectory()) continue;
    for (const file of fs.readdirSync(directory).filter(name => name.endsWith('.json')).sort()) {
      const name = file.slice(0, -5);
      const record = valid(name) ? readRecord(path.join(directory, file)) : null;
      if (!record) continue;
      const payload = record.payloadBase64;
      const parts = Math.ceil(payload.length / partChars);
      for (let index = 0; index < parts; index++) {
        const value = payload.slice(index * partChars, (index + 1) * partChars);
        const username = part({ project, name }, index);
        const saved = await readLocalSharedDeviceCredential(storage, context, service, undefined, username);
        if (saved?.password !== value) await shareFileCredential(storage, context, service, username, value);
      }
      entries.push({ project, name, parts, sha256: createHash('sha256').update(Buffer.from(payload, 'base64')).digest('hex') });
    }
  }
  const index = JSON.stringify({ version: 1, secrets: entries });
  const saved = await readLocalSharedDeviceCredential(storage, context, service, undefined, indexUser);
  if (saved?.password !== index) await shareFileCredential(storage, context, service, indexUser, index);
}

async function writePrivate(file: string, contents: string) {
  for (const directory of [teamDeployStore(), path.dirname(file)]) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.chmodSync(directory, 0o700);
    await restrictToCurrentUser(directory);
  }
  const temporary = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(temporary, contents, { mode: 0o600, flag: 'wx' });
    await restrictToCurrentUser(temporary);
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
}

function validEntry(entry: Entry) {
  return valid(entry?.project) && valid(entry.name) && Number.isInteger(entry.parts) && entry.parts >= 1 &&
    entry.parts <= 16 && /^[0-9a-f]{64}$/.test(entry.sha256);
}

/** Rebuilds the team deploy store from every teammate's index. Returns the
 * number of secrets in place; never logs or returns secret material. */
async function materializeDeployStore(storage: FileStorageManager, context: ToolExecutionContext) {
  const team = await currentEnrollmentTeam(storage, getLocalSessionDeviceId(), true);
  if (!team) throw Error('Current enrolled team required');
  const sources = new Map<string, Entry & { deviceId: string }>();
  const conflicts = new Set<string>();
  let complete = true;
  for (const { deviceId } of team.computers) {
    let shared;
    try { shared = await readTeamDeviceCredential(storage, context, service, indexUser, deviceId); }
    catch { context.abortSignal?.throwIfAborted(); complete = false; continue; }
    if (!shared) continue;
    const index = JSON.parse(shared.password);
    if (index?.version !== 1 || !Array.isArray(index.secrets) || !index.secrets.every(validEntry))
      throw Error('Invalid team deploy credential index');
    for (const entry of index.secrets as Entry[]) {
      const key = entry.project + '/' + entry.name, seen = sources.get(key);
      if (seen && seen.sha256 !== entry.sha256) conflicts.add(key);
      else if (!seen) sources.set(key, { ...entry, deviceId });
    }
  }
  const kept = new Set<string>();
  for (const [key, entry] of sources) {
    const file = path.join(teamDeployStore(), entry.project, entry.name + '.json');
    if (conflicts.has(key)) { complete = false; continue; }
    let payload = '';
    for (let index = 0; index < entry.parts; index++) {
      const value = await readTeamDeviceCredential(storage, context, service, part(entry, index), entry.deviceId);
      if (!value) throw Error('Team deploy credential incomplete');
      payload += value.password;
    }
    const bytes = Buffer.from(payload, 'base64');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    bytes.fill(0);
    if (sha256 !== entry.sha256) throw Error('Team deploy credential changed while reading');
    kept.add(file);
    try { if (readRecord(file)?.payloadBase64 === payload) continue; } catch { /* missing: write */ }
    await writePrivate(file, JSON.stringify({ version: 1, generation: sha256, updatedAt: new Date().toISOString(), payloadBase64: payload } satisfies Record) + '\n');
  }
  if (conflicts.size) console.warn('[Pipelines] Team deploy credentials held with different values:', [...conflicts].join(', '));
  // With every teammate's index read, it is the whole team store: a secret
  // removed there is removed here. An offline teammate keeps what it shared.
  const root = teamDeployStore();
  for (const project of complete && fs.existsSync(root) ? fs.readdirSync(root) : []) {
    const directory = path.join(root, project);
    for (const file of fs.readdirSync(directory)) {
      if (!kept.has(path.join(directory, file))) fs.rmSync(path.join(directory, file), { force: true });
    }
  }
  return kept.size;
}

export async function refreshTeamDeployCredentials(storage: FileStorageManager, context: ToolExecutionContext) {
  await shareDeployStore(storage, context);
  return materializeDeployStore(storage, context);
}
