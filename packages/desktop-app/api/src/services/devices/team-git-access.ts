import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { container } from 'tsyringe';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { EmployeeManagementService } from '../agent/employee-management-service';
import { readTeamDeviceCredential } from './team-device-credentials';

const run = promisify(execFile);
// A team is one machine: the GitHub key one teammate shares (website github,
// username git) is the key every teammate's Pipeline git uses. It stays on the
// sharing device and is read over the enrolled private channel, then kept here
// so steps still fetch when that teammate is briefly offline.
export const teamGitService = 'github'; // p1_passwords normalizes github.com to github
export const teamGitUsername = 'git';
export function teamGitKeyFile(home = os.homedir()) {
  return path.join(home, '.aglit-ai', 'pipelines', 'repository-access', 'github-team-key');
}

const privateKey = /^-----BEGIN (?:OPENSSH|RSA|EC) PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END (?:OPENSSH|RSA|EC) PRIVATE KEY-----\r?\n?$/;

async function restrictToCurrentUser(file: string) {
  if (process.platform !== 'win32') return;
  // OpenSSH on Windows refuses keys other accounts can read.
  const user = `${process.env.USERDOMAIN ? process.env.USERDOMAIN + '\\' : ''}${os.userInfo().username}`;
  await run('icacls.exe', [file, '/inheritance:r', '/grant:r', `${user}:F`], { windowsHide: true, timeout: 15000 });
}

/** Returns whether the team key is in place. Never logs or returns key material. */
export async function refreshTeamGitKey(storage: FileStorageManager, signal?: AbortSignal): Promise<boolean> {
  const employee = await container.resolve(EmployeeManagementService).getInstalledEmployee();
  const context = { employeeId: employee.id, sessionId: 'pipeline-repository-access', abortSignal: signal } as ToolExecutionContext;
  const shared = await readTeamDeviceCredential(storage, context, teamGitService, teamGitUsername);
  if (!shared) return false;
  const key = shared.password.replace(/\r\n/g, '\n').replace(/\n?$/, '\n');
  if (!privateKey.test(key)) throw Error('The shared GitHub credential is not an SSH private key');
  const file = teamGitKeyFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try { if (fs.readFileSync(file, 'utf8') === key) return true; } catch { /* missing or unreadable: rewrite */ }
  const temporary = path.join(path.dirname(file), '.' + randomUUID() + '.tmp');
  try {
    fs.writeFileSync(temporary, key, { mode: 0o600, flag: 'wx' });
    await restrictToCurrentUser(temporary);
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
  return true;
}

let timer: NodeJS.Timeout | undefined;
export function startTeamGitAccess(storage: FileStorageManager) {
  if (timer) return;
  const refresh = () => refreshTeamGitKey(storage, AbortSignal.timeout(30000))
    .catch(error => console.warn('[Pipelines] Team GitHub key unavailable:', error instanceof Error ? error.message : 'unknown'));
  void refresh();
  timer = setInterval(refresh, 10 * 60 * 1000);
  timer.unref();
}
export function stopTeamGitAccess() { if (timer) clearInterval(timer); timer = undefined; }
