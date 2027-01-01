import { createHash, randomBytes } from 'node:crypto';
import { createPublicApiClient } from '@aglit-ai/public-api-client';
import { getAppBaseUrl } from '../../config/remote-config';
import { createBearerAuthHeaders } from '../../utils/public-api-client';
import type { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import type { FileStorageManager } from '../core/file-storage-manager';
import { requireConfiguredTeamId } from '../remote/configured-team';

type Definition = {
  teamConcurrencyId?: string;
  employeeConcurrencyId?: string;
  teamMaxConcurrency?: number;
  employeeMaxConcurrency?: number;
};
type Group = Definition & { concurrencyTeamId: string; concurrencyEmployeeId?: string };
type Receipt = Group & { permit: string; runId: string };
const prefix = 'concurrency-permit:';
export const groupKey = (g: Group) => JSON.stringify([g.concurrencyTeamId, g.teamConcurrencyId,
  g.concurrencyEmployeeId, g.employeeConcurrencyId]);

async function slotClient(storage: FileStorageManager) {
  const { currentApplicationAuthorization } = await import('../user/account-server-service');
  const app = await currentApplicationAuthorization(storage);
  const token = app?.token ?? await (await import('../../routers/user-oauth-router')).UserOAuthRouter.getAccessTokenAndRefreshIfExpired(storage);
  if (!token) throw Error('Sign in to use a team concurrency group');
  return createPublicApiClient({ baseUrl: getAppBaseUrl(), credentials: 'omit', headers: createBearerAuthHeaders(token) });
}

export async function resizeTaskGroup(storage: FileStorageManager, id: string, limit: number | undefined, employeeId?: string) {
  const teamId = await requireConfiguredTeamId(storage);
  const client = await slotClient(storage);
  const result = await client.invoke('/companies/teams/:teamId/task-slots', {teamId, action:'resize', explicitLimits:true,
    ...(employeeId ? {employeeId, employeeConcurrencyId:id, employeeMaxConcurrency:limit}
      : {teamConcurrencyId:id, teamMaxConcurrency:limit})}, {signal:AbortSignal.timeout(10000)});
  if (await requireConfiguredTeamId(storage) !== teamId || result.granted !== false ||
      (employeeId ? result.employeeMaxConcurrency : result.teamMaxConcurrency) !== limit)
    throw Error('Could not confirm concurrency change');
  return {action:'resize_group', success:true, id, employeeId, limit};
}

export async function listTaskGroups(storage: FileStorageManager, cursor?: string) {
  const teamId = await requireConfiguredTeamId(storage);
  const client = await slotClient(storage);
  const result = await client.invoke('/companies/teams/:teamId/task-slots', {teamId,action:'list',cursor,explicitLimits:true},
    { signal:AbortSignal.timeout(10000) });
  if (await requireConfiguredTeamId(storage) !== teamId || !Array.isArray(result.groups))
    throw Error('Invalid team concurrency response');
  return {success:true,action:'list_tasks',groups:result.groups,tasks:[],partial:false,
    unavailable_owners:[],observed_at:new Date().toISOString(),ordering:'scope and ID',
    has_more:Boolean(result.cursor),next_cursor:result.cursor};
}

// A selector, never an authorization token. The device derives it from
// durable execution state, never from a continuation message or a new task.
function runBinding(run: {id:string; taskId:string; sessionId?:string|null}) {
  if (!run.sessionId) return undefined;
  return createHash('sha256').update(JSON.stringify([run.taskId,run.id,run.sessionId])).digest('hex');
}

export async function isolateTaskRun(storage: FileStorageManager, group: Group,
  action: 'isolate'|'unisolate'|'check_isolation', run: {id:string; taskId:string; sessionId:string}) {
  const result = await request(storage,group,{action,binding:runBinding(run)!});
  if (typeof result.isolated !== 'boolean' || (action !== 'check_isolation' && result.isolated !== (action === 'isolate')) ||
      result.teamMaxConcurrency !== 0 || result.granted)
    throw Error('Run isolation unconfirmed. Keep the group at zero.');
  return result.isolated;
}

export async function transitionIsolation(storage:FileStorageManager, group:Group,
  original:{id:string;taskId:string;sessionId:string}, target:{id:string;taskId:string;sessionId:string},
  lend:boolean) {
  const result = await request(storage,group,{action:lend?'lend_isolation':'restore_isolation',
    binding:runBinding(target)!, originalBinding:runBinding(original)!});
  if (result.isolated !== true || result.temporary !== lend || result.teamMaxConcurrency !== 0 ||
      result.granted || result.available !== 0) throw Error('Transition unconfirmed. Keep capacity at zero.');
}

async function request(storage: FileStorageManager, group: Group,
  operation: {action: 'configure'} | {action:'available'; binding?:string} |
    {action:'lend_isolation'|'restore_isolation';binding:string;originalBinding:string} |
    {action:'isolate'|'unisolate'|'check_isolation'; binding:string} | {action: 'claim' | 'release'; permit: string; binding?:string}) {
  const {concurrencyTeamId:teamId, teamConcurrencyId, employeeConcurrencyId, concurrencyEmployeeId:employeeId} = group;
  if (await requireConfiguredTeamId(storage) !== teamId) throw Error('Task concurrency team changed');
  const client = await slotClient(storage);
  if (operation.action === 'lend_isolation' || operation.action === 'restore_isolation') {
    const origin = new URL(getAppBaseUrl()).origin;
    const probe = await client.invoke('/companies/teams/:teamId/task-slots',
      {teamId,action:'list',explicitLimits:true},{signal:AbortSignal.timeout(10000)});
    if (!Array.isArray(probe.groups) || probe.slotContract !== 'aglit.task-slots/2' ||
        !probe.slotEnvironment || !probe.slotActions?.includes('lend_isolation') ||
        !probe.slotActions.includes('restore_isolation') ||
        (origin === 'https://staging.aglit.ai' && probe.slotEnvironment !== 'staging') ||
        new URL(getAppBaseUrl()).origin !== origin || await requireConfiguredTeamId(storage) !== teamId) {
      const code = 'TASK_SLOT_CONTRACT_UNAVAILABLE';
      throw Object.assign(Error(code + ': ' + operation.action + ' blocked at ' + origin +
        '. Verify the deployed task slot API and refresh the client. Keep capacity at zero.'),
        {code,action:operation.action,origin,contract:probe.slotContract ?? null});
    }
  }
  // Keep ordinary claims compatible with the previous API during rollout.
  // An isolated group rejects unbound claims atomically. Only the selected
  // employee may then present the durable selector with the very same permit.
  const selector = operation.action === 'available' || operation.action === 'claim'
    ? operation.binding : undefined;
  const invoke = (binding?:string) => client.invoke('/companies/teams/:teamId/task-slots', {
    teamId, teamConcurrencyId, employeeConcurrencyId, employeeId, ...operation,
    ...(selector ? {binding} : {}),
    ...(operation.action === 'configure' ? {explicitLimits:true,teamMaxConcurrency:group.teamMaxConcurrency,
      employeeMaxConcurrency:group.employeeMaxConcurrency} : {}),
  }, {signal: AbortSignal.timeout(10000)});
  let result = await invoke();
  if (selector && result.isolated && !result.granted && result.checkOtherRuns &&
      await requireConfiguredTeamId(storage) === teamId) result = await invoke(selector);
  if (await requireConfiguredTeamId(storage) !== teamId || typeof result.granted !== 'boolean' ||
      (result.teamMaxConcurrency !== undefined && !Number.isSafeInteger(result.teamMaxConcurrency)) ||
      (result.employeeMaxConcurrency !== undefined && !Number.isSafeInteger(result.employeeMaxConcurrency)) ||
      typeof result.available !== 'number' || !Number.isSafeInteger(result.available) || result.available < 0)
    throw Error('Invalid task concurrency receipt');
  return result;
}

// Inherit IDs as a pair only for an unspecified assignment. Never replay
// cached limits or the source employee's identity on a different computer.
export function childConcurrencyIds(parent: unknown) {
  const group = taskGroup(parent);
  if (!group) return {};
  return {
    ...(group.teamConcurrencyId ? {teamConcurrencyId: group.teamConcurrencyId} : {}),
    ...(group.employeeConcurrencyId ? {employeeConcurrencyId: group.employeeConcurrencyId} : {}),
  };
}

export function hasConcurrencyAssignment(input: unknown): boolean {
  const row = input as Definition;
  return row.teamConcurrencyId !== undefined || row.employeeConcurrencyId !== undefined ||
    row.teamMaxConcurrency !== undefined || row.employeeMaxConcurrency !== undefined;
}

export async function configureTaskGroup(storage: FileStorageManager, input: Definition, employeeId?: string) {
  const {teamConcurrencyId,employeeConcurrencyId,teamMaxConcurrency,employeeMaxConcurrency} = input;
  if ([teamConcurrencyId,employeeConcurrencyId,teamMaxConcurrency,employeeMaxConcurrency].every(v => v === undefined))
    return;
  for (const [id,limit] of [[teamConcurrencyId,teamMaxConcurrency],[employeeConcurrencyId,employeeMaxConcurrency]]) {
    if (id === undefined && limit === undefined) continue;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(id) ||
        (limit !== undefined && (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0)))
      throw Error('Each concurrency limit requires a matching ID and a nonnegative safe integer');
  }
  if (employeeConcurrencyId && !employeeId) throw Error('Employee concurrency requires an assigned employee');
  const group = {teamConcurrencyId, employeeConcurrencyId, teamMaxConcurrency, employeeMaxConcurrency,
    concurrencyTeamId:await requireConfiguredTeamId(storage), concurrencyEmployeeId:employeeConcurrencyId ? employeeId : undefined};
  const result = await request(storage, group, {action:'configure'});
  return {...group, teamMaxConcurrency:result.teamMaxConcurrency, employeeMaxConcurrency:result.employeeMaxConcurrency};
}

export function taskGroup(task: unknown): Group | undefined {
  const row = task as Partial<Group> | undefined;
  if (!row?.teamConcurrencyId && !row?.employeeConcurrencyId) return;
  if (!row.concurrencyTeamId || (row.employeeConcurrencyId && !row.concurrencyEmployeeId))
    throw Error('Incomplete task concurrency configuration');
  return {concurrencyTeamId:row.concurrencyTeamId, concurrencyEmployeeId:row.concurrencyEmployeeId,
    teamConcurrencyId:row.teamConcurrencyId, employeeConcurrencyId:row.employeeConcurrencyId};
}

// The elected device scheduler is the sole writer. A receipt survives a crash
// between admission and local claim. Never infer completion from a disconnect.
export class TaskSlots {
  // The decision stays with the original authenticated approval resolver.
  // Only suspend its caller while this exact run has released its slots.
  static active?: TaskSlots;
  private readonly approvalHolds = new Map<string, Promise<void>>();

  async duringApproval<T extends {status:string}>(sessionId: string, decision: Promise<T>, signal?: AbortSignal): Promise<T | {status:'aborted'}> {
    if (!this.held.size || signal?.aborted) return decision;
    const run = await this.runtime.getActiveBySessionId(sessionId);
    const receipt = run && this.held.get(run.id);
    if (!run || !receipt || run.sessionId !== sessionId) return decision;
    let returned = this.approvalHolds.get(run.id);
    if (!returned) {
      // A failed release used to be forgotten for the entire approval wait:
      // reconciliation deliberately skips running turns. Only retry the same
      // idempotent permit, and drain its release before reacquiring below.
      const settled = decision.then(() => true, () => true);
      returned = (async () => {
        for (const delay of [0, 1500, 4000]) {
          if (delay) {
            if (await Promise.race([settled, new Promise<boolean>(resolve => setTimeout(() => resolve(false), delay))])) return;
            const current = await this.runtime.get(run.id);
            if (signal?.aborted || this.held.get(run.id) !== receipt || !current ||
                current.ownerId !== run.ownerId || current.attempt !== run.attempt ||
                current.sessionId !== sessionId || !['running','starting'].includes(current.state)) return;
          }
          try {
            await request(this.storage,receipt,{action:'release',permit:receipt.permit});
          } catch (error) {
            if (!/timeout|timed out|fetch failed|ECONNRESET|EAI_AGAIN|HTTP 50[0234]/i.test(String(error))) throw error;
            continue;
          }
          this.blocked.clear();
          this.wake();
          return;
        }
        throw Error('Approval slot release timed out');
      })().catch(() => console.warn('[TaskSlots] Approval release unconfirmed; rechecking before resume'));
      this.approvalHolds.set(run.id,returned);
    }
    const result = await decision;
    await returned;
    // Even a timed-out return may have committed. Confirm ownership before
    // letting the already-authorized tool or the next model turn proceed.
    while (!signal?.aborted && result.status !== 'aborted' && this.held.get(run.id) === receipt) {
      const current = await this.runtime.get(run.id);
      if (!current || current.sessionId !== sessionId || current.taskId !== run.taskId ||
          current.ownerId !== run.ownerId || current.attempt !== run.attempt ||
          !['running','starting'].includes(current.state)) break;
      if (this.approvalHolds.get(run.id) !== returned) return result;
      if (this.releasing.has(run.id) || this.claiming.has(run.id)) {
        await new Promise(resolve => setTimeout(resolve,100));
        continue;
      }
      this.claiming.add(run.id);
      const grant = await request(this.storage, receipt, {action:'claim',permit:receipt.permit,binding:runBinding(current)})
        .catch(() => null).finally(() => this.claiming.delete(run.id));
      if (grant?.granted) {
        const latest = await this.runtime.get(run.id);
        if (latest?.ownerId === run.ownerId && latest?.attempt === run.attempt &&
            ['running','starting'].includes(latest.state) && !signal?.aborted) {
          this.approvalHolds.delete(run.id);
          return result;
        }
        break;
      }
      await new Promise(resolve => setTimeout(resolve,1500));
    }
    return {status:'aborted'};
  }

  private readonly held = new Map<string, Receipt>();
  private readonly claiming = new Set<string>();
  private readonly blocked = new Map<string, number>();
  private readonly releasing = new Set<string>();
  private loaded?: Promise<void>;
  private timer?: NodeJS.Timeout;

  constructor(private storage: FileStorageManager, private runtime: DurableTaskRuntimeStore,
    private wake: () => void) {}

  async restore() {
    this.loaded ??= this.storage.entries<Receipt>('tasks', prefix).then(entries => {
      for (const [, receipt] of entries) this.held.set(receipt.runId, receipt);
      TaskSlots.active = this;
      this.watch();
    }).catch(error => { this.loaded = undefined; throw error; });
    await this.loaded;
  }

  private watch() {
    if (this.timer || !this.held.size) return;
    this.timer = setInterval(() => {
      for (const receipt of this.held.values()) {
        if (this.claiming.has(receipt.runId) || this.releasing.has(receipt.runId)) continue;
        void this.reconcile(receipt).catch(() => console.warn('[TaskSlots] Slot cleanup pending'));
      }
    }, 1500);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.loaded = undefined;
    if (TaskSlots.active === this) TaskSlots.active = undefined;
  }

  private async reconcile(receipt: Receipt) {
    const {runId, permit} = receipt;
    this.releasing.add(runId);
    try {
      const run = await this.runtime.get(runId);
      if (run && (run.state === 'starting' || run.state === 'running')) return;
      await request(this.storage, receipt, {action:'release', permit});
      await this.storage.delete('tasks', prefix + runId);
      this.held.delete(runId);
      this.approvalHolds.delete(runId);
      this.blocked.clear();
      if (!this.held.size && this.timer) { clearInterval(this.timer); this.timer = undefined; }
      this.wake();
    } finally { this.releasing.delete(runId); }
  }

  async available(group: Group, run: Parameters<typeof runBinding>[0]) {
    const key = groupKey(group);
    if ((this.blocked.get(key) ?? 0) > Date.now()) return {ready:false, checkOtherRuns:false};
    this.blocked.set(key,Date.now()+3000);
    const result = await request(this.storage,group,{action:'available',binding:runBinding(run)});
    // A different run on this employee may be the sole eligible waiter.
    if (result.available || result.checkOtherRuns) this.blocked.delete(key);
    return {ready:Boolean(result.available),checkOtherRuns:result.checkOtherRuns === true};
  }

  async claim(group: Group, runId: string, start: () => ReturnType<DurableTaskRuntimeStore['claim']>) {
    await this.restore();
    if (this.claiming.has(runId) || this.releasing.has(runId) ||
        (this.blocked.get(groupKey(group)) ?? 0) > Date.now()) return null;
    this.claiming.add(runId);
    try {
      const run = await this.runtime.get(runId);
      if (!run || run.id !== runId) return null;
      let receipt = this.held.get(runId);
      if (!receipt) {
        receipt = {...group, runId, permit:randomBytes(32).toString('hex')};
        await this.storage.put('tasks', prefix + runId, receipt);
        this.held.set(runId, receipt);
        this.watch();
      }
      if (groupKey(receipt) !== groupKey(group))
        throw Error('Task group mismatch');
      const result = await request(this.storage, group,
        {action:'claim', permit:receipt.permit, binding:runBinding(run)}).catch(() => null);
      if (!result?.granted) {
        if (!result?.isolated) this.blocked.set(groupKey(group), Date.now() + 3000);
        if (result) {
          await this.storage.delete('tasks', prefix + runId);
          this.held.delete(runId);
          if (!this.held.size && this.timer) { clearInterval(this.timer); this.timer = undefined; }
        }
        return null;
      }
      return await start();
    } finally { this.claiming.delete(runId); }
  }
}
