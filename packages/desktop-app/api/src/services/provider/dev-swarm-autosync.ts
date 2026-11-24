// Dev swarm integration loop, next to the Setup tab's auto sync (dev-swarm-setup.ts,
// which syncs the checkout from the base when that needs no decision). Every few
// minutes, for a checkout that turns it on, it
//   1. merges the integration branch into the base once that exact merge builds, and
//   2. hands what auto sync and the merge cannot do alone (a sync conflict, a merge
//      conflict or a failed build) to a new task chat, once per problem.
// Each step is the same checked action the Checkout panel and Review tab run by
// hand (dev-swarm-checkout.ts). It runs only where this computer's Dev runtime
// builds the checkout, and a lock in the git directory keeps the Dev and Staging
// apps from both running it. Settings and the last result stay on this computer.
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
import { randomUUID, createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { container } from 'tsyringe';
import { normalizeProviderInput, normalizeProviderReasoningEffort, PROVIDER_DEFAULT_MODEL_SELECTION } from '@aglit-ai/types';
import { readInstalledEmployeeIdentity } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import type { FileStorageManager } from '../core/file-storage-manager';
import { inspectDevSwarmCheckout, mergeDevSwarmRange } from './dev-swarm-checkout';

const shared = require('../../../../../../scripts/dev/git-shared-checkout.cjs');
const run = promisify(execFile);
const devProfileRoot = join(homedir(), '.aglit-ai/pipeline/pdev/Aglit Computer Use');
const CYCLE_MS = 5 * 60_000;
const CHECKING_CYCLE_MS = 60_000;
const CHAT_COOLDOWN_MS = 20 * 60_000;

export type DevSwarmAutosyncSettings = { auto_merge: boolean; resolve_chats: boolean };
type ProjectEntry = DevSwarmAutosyncSettings & { project_id: string; team_id?: string };
type Problem = { kind: 'sync_conflict' | 'merge_conflict' | 'build_failed'; paths: string[]; ref: string; detail?: string };
export type DevSwarmAutosyncStatus = {
  state: 'off' | 'idle' | 'running' | 'checking' | 'blocked' | 'unavailable' | 'error';
  message?: string;
  last_cycle?: string; next_cycle?: string;
  last_merge?: { at: string; commit: string; through: string; commits: number };
  checking?: { through: string; since: string };
  problem?: Problem & { at: string; fingerprint: string };
  chat?: { task_id: string; session_id: string; at: string; fingerprint: string };
};
type StateFile = { projects: Record<string, ProjectEntry>; status: Record<string, DevSwarmAutosyncStatus> };

let storage: FileStorageManager | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let cycling = false;
const statePath = () => join(storage!.userDataPath, 'dev-swarm-autosync.json');

async function readState(): Promise<StateFile> {
  try {
    const value = JSON.parse(await readFile(statePath(), 'utf8'));
    return { projects: value?.projects && typeof value.projects === 'object' ? value.projects : {},
      status: value?.status && typeof value.status === 'object' ? value.status : {} };
  } catch { return { projects: {}, status: {} }; }
}

async function writeState(state: StateFile) {
  await mkdir(dirname(statePath()), { recursive: true });
  const temp = `${statePath()}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(state, null, 2));
  await rename(temp, statePath());
}

async function updateStatus(projectPath: string, change: (status: DevSwarmAutosyncStatus) => DevSwarmAutosyncStatus) {
  const state = await readState();
  state.status[projectPath] = change(state.status[projectPath] ?? { state: 'idle' });
  await writeState(state);
  return state.status[projectPath];
}

// The same gate as the merge check: this computer's Dev runtime builds this checkout.
async function devRuntimeOwns(projectPath: string) {
  const owner = JSON.parse(await readFile(join(devProfileRoot, 'source-watch.json'), 'utf8').catch(() => 'null'));
  return Boolean(owner && typeof owner.source === 'string' &&
    await realpath(owner.source).catch(() => '') === await realpath(projectPath).catch(() => '-'));
}

const settingsOf = (entry?: ProjectEntry): DevSwarmAutosyncSettings =>
  ({ auto_merge: !!entry?.auto_merge, resolve_chats: !!entry?.resolve_chats });
const enabled = (entry?: ProjectEntry) => !!entry && (entry.auto_merge || entry.resolve_chats);

export async function getDevSwarmAutosync(projectPath: string) {
  const state = await readState();
  const entry = state.projects[projectPath];
  const settings = settingsOf(entry);
  const status = state.status[projectPath] ?? { state: 'off' };
  const available = await devRuntimeOwns(projectPath);
  return { settings, available,
    status: !enabled(entry) ? { ...status, state: 'off' as const } :
      !available ? { ...status, state: 'unavailable' as const, message: 'Auto-merge runs on the computer whose Dev runtime builds this checkout.' } : status };
}

export async function setDevSwarmAutosync(projectPath: string, binding: { project_id: string; team_id?: string }, settings: Partial<DevSwarmAutosyncSettings>) {
  const state = await readState();
  const next: ProjectEntry = { ...settingsOf(state.projects[projectPath]), ...binding, ...settings };
  if (!enabled(next)) delete state.projects[projectPath];
  else state.projects[projectPath] = next;
  await writeState(state);
  if (enabled(next)) schedule(5_000);
  return getDevSwarmAutosync(projectPath);
}

function schedule(delay: number) {
  if (!storage) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = undefined; void cycle(); }, delay);
  timer.unref?.();
}

async function tip(projectPath: string, ref: string) {
  try {
    return (await run('git', ['-C', projectPath, 'rev-parse', '-q', '--verify', `${ref}^{commit}`], { timeout: 15_000 })).stdout.trim() || null;
  } catch { return null; }
}

async function cycle() {
  if (cycling) return;
  cycling = true;
  let next = CYCLE_MS;
  try {
    const state = await readState();
    for (const [projectPath, entry] of Object.entries(state.projects)) {
      if (!enabled(entry)) continue;
      const checking = await cycleProject(projectPath, entry).catch(async error => {
        await updateStatus(projectPath, status => ({ ...status, state: 'error', message: messageOf(error), last_cycle: new Date().toISOString() }));
        return false;
      });
      if (checking) next = CHECKING_CYCLE_MS;
    }
    const due = new Date(Date.now() + next).toISOString();
    const after = await readState();
    for (const projectPath of Object.keys(after.projects)) if (after.status[projectPath]) after.status[projectPath].next_cycle = due;
    await writeState(after);
  } finally {
    cycling = false;
    schedule(next);
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).split('\n').filter(Boolean).pop()?.slice(0, 400) ?? 'failed';

/** One pass for one checkout. Returns true while a build check is running, so the loop asks again sooner. */
async function cycleProject(projectPath: string, entry: ProjectEntry): Promise<boolean> {
  const at = new Date().toISOString();
  if (!existsSync(projectPath) || !await devRuntimeOwns(projectPath)) {
    await updateStatus(projectPath, status => ({ ...status, state: 'unavailable', last_cycle: at,
      message: 'Auto-merge runs on the computer whose Dev runtime builds this checkout.' }));
    return false;
  }
  const gitDir = resolve(projectPath, (await run('git', ['-C', projectPath, 'rev-parse', '--git-dir'], { timeout: 15_000 })).stdout.trim());
  let release: (() => void) | undefined;
  try { release = shared.acquireLock(gitDir, 'aglit-autosync.lock'); } catch {
    return false; // The other app on this computer is running this pass.
  }
  try {
    await updateStatus(projectPath, status => ({ ...status, state: 'running', message: undefined, last_cycle: at }));
    if (entry.resolve_chats) {
      // Auto sync skips a sync that needs a decision; the read-only preview names the files.
      const checkout = await inspectDevSwarmCheckout(projectPath);
      const conflicts = checkout.preview?.conflicts ?? [];
      if (conflicts.length && !checkout.leases.length) {
        await report(projectPath, entry, { kind: 'sync_conflict', ref: `origin/${checkout.base_branch}`, paths: conflicts.map(conflict => conflict.path),
          detail: conflicts.map(conflict => `- ${JSON.stringify(conflict.path)} (${conflict.kind}: ${conflict.reason})`).join('\n') });
        if (!entry.auto_merge) return false;
      } else {
        await updateStatus(projectPath, status => status.problem?.kind === 'sync_conflict' ? { ...status, state: 'idle', problem: undefined, message: undefined } : status);
        if (!entry.auto_merge) return false;
      }
    }
    return await mergeStep(projectPath, entry);
  } finally { release?.(); }
}

async function mergeStep(projectPath: string, entry: ProjectEntry): Promise<boolean> {
  const state = await readState();
  const status = state.status[projectPath] ?? { state: 'idle' };
  // Keep the range fixed while its build check runs: agents push to the
  // integration branch constantly, and a moving target would never finish a check.
  const through = status.checking?.through ?? await integrationTip(projectPath);
  if (!through) {
    await updateStatus(projectPath, value => ({ ...value, state: 'idle', checking: undefined }));
    return false;
  }
  let result;
  try { result = await mergeDevSwarmRange(projectPath, through, { push: true }); } catch (error) {
    // Another merge check holds the lock: wait for the next pass.
    await updateStatus(projectPath, value => ({ ...value, state: 'idle', message: `Merge: ${messageOf(error)}` }));
    return false;
  }
  const at = new Date().toISOString();
  if (result.conflicts.length) {
    await report(projectPath, entry, { kind: 'merge_conflict', ref: `${result.integration}@${through.slice(0, 10)}`, paths: result.conflicts,
      detail: `Merging ${result.integration} through ${through} into ${result.base} conflicts in:\n${result.conflicts.map(path => `- ${JSON.stringify(path)}`).join('\n')}` });
    await updateStatus(projectPath, value => ({ ...value, checking: undefined }));
    return false;
  }
  if (!result.commits) {
    await updateStatus(projectPath, value => ({ ...value, state: 'idle', checking: undefined, problem: undefined, message: undefined }));
    return false;
  }
  if (result.pushed) {
    await updateStatus(projectPath, value => ({ ...value, state: 'idle', checking: undefined, problem: undefined, message: undefined,
      last_merge: { at, commit: result.commit, through: result.through, commits: result.commits } }));
    return false;
  }
  const check = 'build_check' in result ? result.build_check : undefined;
  if (check?.state === 'failed') {
    await report(projectPath, entry, { kind: 'build_failed', ref: `${result.integration}@${through.slice(0, 10)}`,
      paths: (check.failures ?? []).map(failure => failure.name),
      detail: `The merge of ${result.integration} through ${through} into ${result.base} does not build:\n` +
        (check.failures ?? []).map(failure => `### ${failure.name}\n${failure.output}`).join('\n\n') });
    await updateStatus(projectPath, value => ({ ...value, checking: undefined }));
    return false;
  }
  if (check?.state === 'running' || check?.state === 'pending') {
    await updateStatus(projectPath, value => ({ ...value, state: 'checking', message: `Checking that ${result.base} plus ${result.integration} through ${through.slice(0, 10)} builds`,
      checking: { through, since: value.checking?.through === through ? value.checking.since : at } }));
    return true;
  }
  await updateStatus(projectPath, value => ({ ...value, state: 'blocked', checking: undefined, message: check?.message ?? 'The build check is unavailable.' }));
  return false;
}

async function integrationTip(projectPath: string) {
  const { readReviewBranches } = await import('./dev-swarm-review');
  const names = await readReviewBranches(projectPath).catch(() => null);
  return names?.integrationBranch ? tip(projectPath, `refs/remotes/origin/${names.integrationBranch}`) : null;
}

// Records the problem, then starts one task chat for it unless the same problem
// already has one or a chat for this checkout started in the last 20 minutes.
async function report(projectPath: string, entry: ProjectEntry, problem: Problem) {
  const at = new Date().toISOString();
  const fingerprint = createHash('sha256').update(JSON.stringify([problem.kind, [...problem.paths].sort()])).digest('hex').slice(0, 16);
  const status = await updateStatus(projectPath, value => ({ ...value, state: 'blocked', problem: { ...problem, at, fingerprint },
    message: problem.kind === 'build_failed' ? 'The merge into the base does not build.' : `${problem.paths.length} conflicting file(s).` }));
  if (!entry.resolve_chats || status.chat?.fingerprint === fingerprint ||
      status.chat && Date.now() - Date.parse(status.chat.at) < CHAT_COOLDOWN_MS) return;
  try {
    const chat = await startResolveChat(projectPath, entry, problem, fingerprint);
    await updateStatus(projectPath, value => ({ ...value, chat: { ...chat, at, fingerprint } }));
  } catch (error) {
    await updateStatus(projectPath, value => ({ ...value, message: `${value.message ?? ''} Couldn’t start a chat: ${messageOf(error)}`.trim() }));
  }
}

function resolveMessage(projectPath: string, problem: Problem) {
  const common = [
    `This chat was started by the dev swarm integration loop for the project checkout at ${projectPath}.`,
    'Read docs/agent-guidance/shared-checkout-concurrency.md first. Other agents keep editing this checkout while you work: touch only the files named below, never stash, reset, rebase or force-push, and never switch the checkout’s branch.',
  ];
  if (problem.kind === 'sync_conflict') return [...common,
    `Resolve the sync conflicts so the integration branch contains ${problem.ref}.`,
    `1. Lease only these paths: node scripts/dev/path-lease.cjs acquire --owner "<this chat>" --reason "Sync from ${problem.ref}" -- <paths>. Keep the lease ID.`,
    '2. For each path, write the resolved committed content to a scratch file outside the checkout (it must not contain anyone’s uncommitted work) and, where the file has local edits, a second scratch file that keeps the owner’s local edits on top.',
    `3. Preview, then apply: node scripts/dev/advance-shared-checkout.cjs --merge ${problem.ref} --lease <id> --resolve <path>=<file> [--resolve-local <path>=<file>] --dry-run, then the same command without --dry-run.`,
    '4. Push the integration branch non-forced. If the push is refused, merge its origin copy the same way and push again.',
    '5. Release the lease even if a step failed, and report the merge commit and each file you resolved. Auto sync continues on its next pass.',
    '', 'Conflicting paths:', problem.detail ?? problem.paths.join('\n')].join('\n');
  if (problem.kind === 'merge_conflict') return [...common,
    'The integration branch no longer merges cleanly into the base branch.',
    'Fix it on the integration branch: commit a change that makes these files merge (usually by merging the base into the integration branch with node scripts/dev/advance-shared-checkout.cjs --merge origin/<base> and resolving these paths as its output describes), then publish with node scripts/dev/commit-owned-paths.cjs. Report the commit. Auto-merge merges on its next pass.',
    '', problem.detail ?? ''].join('\n');
  return [...common,
    'The integration branch merged into the base branch does not build. Find the commits that broke these checks, fix them on the integration branch with the smallest change, and publish each fix with node scripts/dev/commit-owned-paths.cjs. Use targeted compile checks only (no test runners or formatters). Report the commits. Auto-merge checks again on its next pass.',
    '', problem.detail ?? ''].join('\n');
}

async function startResolveChat(projectPath: string, entry: ProjectEntry, problem: Problem, fingerprint: string) {
  return startProjectTaskChat(storage!, projectPath, { project_id: entry.project_id, team_id: entry.team_id }, {
    name: problem.kind === 'build_failed' ? 'Dev swarm: fix the master build' : problem.kind === 'merge_conflict' ? 'Dev swarm: fix the master merge' : 'Dev swarm: resolve sync conflicts',
    message: resolveMessage(projectPath, problem),
    triggerKey: `dev-swarm-autosync:${fingerprint}`,
    payload: { devSwarmAutosync: true, kind: problem.kind },
    label: 'Resolve dev swarm problem',
  });
}

/** Opens a task chat on this computer's installed employee, bound to the registered project. */
export async function startProjectTaskChat(storage: FileStorageManager, projectPath: string,
  entry: { project_id: string; team_id?: string },
  chat: { name: string; message: string; triggerKey: string; payload: Record<string, unknown>; label: string }) {
  const [{ TaskService }, { TaskRunEnqueueService }, { DurableTaskRuntimeStore }, { SystemSettingsService }, { resolveReassignmentProject }] = await Promise.all([
    import('../task/task-service'), import('../task/task-run-enqueue-service'), import('../../runtime/desktop-task-runtime'),
    import('../system-settings-service'), import('../devices/task-reassignment-project'),
  ]);
  const identity = readInstalledEmployeeIdentity(storage.userDataPath);
  if (!identity) throw Error('No installed employee on this computer.');
  const configured = (await container.resolve(SystemSettingsService).getSettings()).providerSettings;
  const provider = normalizeProviderInput(configured?.chatProvider);
  if (!provider) throw Error('Configure a model provider on this computer.');
  const chatModel = configured?.chatModel?.trim() || PROVIDER_DEFAULT_MODEL_SELECTION;
  const reasoningEffort = normalizeProviderReasoningEffort(configured?.reasoningEffort);
  const binding = { groupId: entry.project_id, ...(entry.team_id ? { teamId: entry.team_id } : {}), directory: '' };
  const workingDirectory = await resolveReassignmentProject(storage, identity.employeeId, binding);
  if (await realpath(workingDirectory).catch(() => '') !== await realpath(projectPath).catch(() => '-')) throw Error('The registered project moved.');
  const { message } = chat;
  const tasks = container.resolve(TaskService);
  const task = await tasks.createTask({
    name: chat.name,
    description: message,
    status: 'active',
    trigger: [],
    sequence: {
      tool: {
        id: randomUUID(), type: 'call-tool', label: chat.label,
        config: {
          toolId: 'p1_chat', employeeId: identity.employeeId,
          arguments: { action: 'send_message', message, create_session_id: '{{workflow.sessionId}}',
            provider, chat_model: chatModel, ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}) },
          metadata: { taskExecution: { autoApproveTools: false } },
        },
      },
    },
  } as any, undefined, undefined, { binding, workingDirectory });
  const sessionId = (await tasks.getTaskForExecution(task.id))?.chatSessionId;
  if (typeof sessionId !== 'string' || !sessionId) throw Error('The task chat was not created.');
  await new TaskRunEnqueueService(new DurableTaskRuntimeStore(storage)).enqueue({
    taskId: task.id, sessionId, runId: randomUUID(),
    trigger: { kind: 'manual', key: chat.triggerKey, payload: chat.payload },
    priority: 'p2', resourceKey: `${chat.triggerKey.split(':')[0]}:${createHash('sha256').update(projectPath).digest('hex').slice(0, 16)}`,
  });
  return { task_id: task.id, session_id: sessionId };
}

/** Called once at startup; resumes the loop for checkouts that have it on. */
export function startDevSwarmAutosync(storageManager: FileStorageManager) {
  if (storage) return;
  storage = storageManager;
  void readState().then(state => {
    if (Object.values(state.projects).some(enabled)) schedule(60_000);
  });
}

