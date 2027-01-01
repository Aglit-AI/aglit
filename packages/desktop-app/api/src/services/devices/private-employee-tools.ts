import { randomUUID, createHash, createPublicKey } from 'node:crypto';
import { container } from 'tsyringe';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { EmployeeManagementService } from '../agent/employee-management-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { requestPrivateDevice } from '../provider/remote-model-connection-client';
import { privateAccountDeviceChannel } from '../remote/private-account-device-channel';
import { readEnrolledAccountDevices, type EnrolledAccountDevice } from '../remote/personal-device-enrollment';
import { currentEnrollmentTeam } from '../remote/team-enrollment-trust';
import { readRemoteDeviceFingerprint } from '../remote/remote-device-identity';
import type { EnrollmentTeam } from '../remote/remote-client-enrollment';
import { omitToolExecutionEnvelope } from '../tool/tool-input-schema-validation';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { readReassignmentProject } from './task-reassignment-project';
import { REQUIRED_SYNCED_PROJECT_ARGUMENT, withProjectHint } from './employee-task-project-binding';
import { readTaskReassignment } from './task-reassignment-state';
import { reassignedTaskCancelId } from '../agent/delegated-task-cancel';
import { PRIVATE_EMPLOYEE_TASK_APPROVAL_META, TEAMMATE_APPROVAL_ACTIONS } from '../task/teammate-approval-authority';
import { PRIVATE_TASK_CONTINUATION_EMPLOYEE_META } from '../chat/task-continuation-author';

export type PrivateEmployee = {
  employeeId: string; name: string; deviceId: string; fingerprint?: string; local: boolean;
};
type Device = EnrolledAccountDevice;
export const privateEmployeeDevices = readEnrolledAccountDevices;

function employeeDeviceFingerprint(publicKey: string): string {
  const key = createPublicKey(publicKey).export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(key).digest('hex');
}

function privateEmployeeChannel(
  storage: FileStorageManager, device: Device,
  employeeId?: string, team?: EnrollmentTeam | null
) {
  const endpoint = { device_id: device.deviceId, identity_fingerprint: device.publicKeyFingerprint };
  return privateAccountDeviceChannel(storage, endpoint, employeeId ? { employeeId } : undefined, async () => {
    // A managed roster is approved locally and reconciled by the existing signed membership read.
    // The account device inventory can route a request but cannot replace the approved peer key.
    const approvedTeam = team === undefined
      ? await currentEnrollmentTeam(storage, getLocalSessionDeviceId(), 'required')
      : team;
    const peer = approvedTeam?.computers.find(computer => computer.deviceId === device.deviceId);
    if (peer && employeeDeviceFingerprint(peer.publicKey) !== device.publicKeyFingerprint) {
      throw Error('The approved employee computer identity changed');
    }
    return approvedTeam;
  }, team ? [device] : undefined);
}
/** A refused request keeps the receiving computer's own reason and a stable code in
 * square brackets, so the person sees why instead of a bare HTTP status. The reply
 * was already authenticated and decrypted; only its bounded error text is kept. */
async function refusal(response: Response, receiver?: string) {
  let reason = '';
  try {
    const reply = await response.json() as { error?: unknown; message?: unknown } | null;
    const value = typeof reply?.error === 'string' ? reply.error
      : (reply?.error as { message?: unknown } | undefined)?.message ?? reply?.message;
    if (typeof value === 'string') reason = value.replace(/\s+/g, ' ').trim().slice(0, 300);
  } catch { await response.body?.cancel().catch(() => undefined); }
  // A change sent without a chat cannot show the receiving computer's approval card.
  const code = /without a durable session path/.test(reason) ? 'receiver_approval_required'
    : response.status >= 500 ? 'receiver_failed' : 'receiver_refused';
  const who = receiver?.replace(/[\[\]\s]+/g, ' ').trim().slice(0, 80) || 'The other computer';
  const outcome = code === 'receiver_failed' ? 'could not confirm the request outcome' : 'did not accept the request';
  const nextStep = code === 'receiver_failed' ? ' — check the original request outcome before retrying.' : '';
  return Error(`${who} ${outcome} (HTTP ${response.status}) [${code}]${reason ? ': ' + reason : ''}${nextStep}`);
}
async function request(storage: FileStorageManager, device: Device, employeeId: string | undefined,
  operation: 'listAgents' | 'executeAgentTool', body: unknown, signal?: AbortSignal, team?: EnrollmentTeam | null,
  receiver?: string, employeeSource = false, localHealthRead = false) {
  if (typeof device.publicKeyFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(device.publicKeyFingerprint))
    throw Error('Registered device identity fingerprint is unavailable');
  const channel = privateEmployeeChannel(storage, device, employeeId, team);
  // A computer-scoped relay requires the enrolled computer's signature. A
  // saved viewer grant belongs to a different client, even on the same Mac/PC.
  // Limit native selection to inventory and local fleet health reads.
  let nativeDeviceOnly = false;
  if (operation === 'listAgents' || localHealthRead) {
    const localId = getLocalSessionDeviceId();
    const approved = team === undefined ? await currentEnrollmentTeam(storage, localId, 'required') : team;
    const local = approved?.computers.find(entry => entry.deviceId === localId);
    const peer = approved?.computers.find(entry => entry.deviceId === device.deviceId);
    if (local && peer && localId !== device.deviceId) {
      if (employeeDeviceFingerprint(peer.publicKey) !== device.publicKeyFingerprint ||
          employeeDeviceFingerprint(local.publicKey) !== await readRemoteDeviceFingerprint(storage.userDataPath))
        throw Error('The approved employee computer identity changed');
      nativeDeviceOnly = true;
    }
  }
  const response = await requestPrivateDevice({ ...channel, nativeDeviceOnly }, operation, body, signal, undefined, { employeeSource });
  if (!response.ok) throw await refusal(response, receiver);
  const value: unknown = await response.json();
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid private employee response');
  return value as Record<string, any>;
}
// A computer that failed its last roster read (offline, signed out, refusing its
// key) cost every roster its whole deadline: on 2026-12-07 every directory, task
// list and employee call on Agle waited 10-14 s for Iris and Joe. Report such a
// computer unavailable from that failure while one background read re-checks it;
// a read aimed at that computer alone always asks it directly.
const FAILED_PEER_RECHECK_MS = 30_000;
const failedPeers = new Map<string, { at: number; advisory: string; probing?: boolean }>();
const failedPeerKey = (storage: FileStorageManager, device: Device) =>
  JSON.stringify([storage.userDataPath, device.deviceId, device.publicKeyFingerprint]);
const peerAdvisory = (error: unknown) => error instanceof Error ? error.message.slice(0, 500) : 'Private employee is unavailable';

/** Device inventory supplies routing; the existing paired, signed private channel supplies authority.
 * Each computer gets one deadline; the roster returns whatever answered and lists the rest as unavailable. */
export async function privateEmployeeRoster(storage: FileStorageManager, context: ToolExecutionContext, enrolledTeam?: EnrollmentTeam, sourceDeviceId?: string,
  limits: { timeoutMs: number; concurrency: number; firstAttemptMs?: number } = { timeoutMs: 8_000, concurrency: 4 }) {
  if (!context.employeeId) throw Error('Original employee session required');
  const ownDevice = getLocalSessionDeviceId();
  const local = await container.resolve(EmployeeManagementService).getAgent(context.employeeId, { skipProviderHydration: true });
  if (!ownDevice || !local?.name) throw Error('Original employee is unavailable');
  const employees: PrivateEmployee[] = [{ employeeId: local.id, name: local.name, deviceId: ownDevice, local: true }];
  const unavailable: Array<{ device_id: string; employee_id: string; employee_name: null; device_name?: string; availability: 'unavailable'; advisory: string }> = [];
  let devices: Device[];
  let team: EnrollmentTeam | null;
  try {
    const enrolled = enrolledTeam ? enrolledTeam.computers.map(peer => ({
      deviceId: peer.deviceId, publicKeyFingerprint: employeeDeviceFingerprint(peer.publicKey),
    })) : await privateEmployeeDevices(storage, context.abortSignal);
    team = enrolledTeam ?? await currentEnrollmentTeam(storage, ownDevice);
    devices = enrolled.filter(d => d.deviceId !== ownDevice && (!sourceDeviceId || d.deviceId === sourceDeviceId));
  }
  catch (error) {
    context.abortSignal?.throwIfAborted();
    unavailable.push({device_id:'',employee_id:'',employee_name:null,availability:'unavailable',
      advisory:error instanceof Error ? error.message.slice(0,500) : 'Private device inventory unavailable'});
    return { employees, unavailable };
  }
  // Four reads at a time from a shared queue, not fixed batches: one offline or
  // overloaded computer holds only its own slot until its deadline, instead of
  // delaying every later batch of teammates behind it.
  const queue = [...devices];
  // A computer whose app is restarting, or a single dropped relay request, fails one
  // read and then answers. Read it once more inside the same deadline before reporting
  // its employees as unavailable. A refusal (pairing, revoked key, code required) is never retried.
  const transient = (error: unknown) => {
    const message = error instanceof Error ? error.message : '';
    return !/enrollment_|authentication|denied|HTTP 40[0-9]|fingerprint|Invalid private employee/i.test(message);
  };
  const inventory = (device: Device, page: Record<string, any>): PrivateEmployee[] => {
    if (!Array.isArray(page.agents) || page.agents.length > 100) throw Error('Invalid private employee inventory');
    const result: PrivateEmployee[] = [];
    for (const employee of page.agents) if (typeof employee?.id === 'string' && typeof employee.name === 'string')
      result.push({ employeeId: employee.id, name: employee.name, deviceId: device.deviceId, fingerprint: device.publicKeyFingerprint, local: false });
    return result;
  };
  // Consume a signed recovery only in the roster that requested it, and only
  // if it finishes before the other reads. Never wait on a known offline peer
  // or let a late completion mutate a roster already returned to its caller.
  const finishRechecks: Array<() => void> = [];
  const readDevice = async (device: Device) => {
    const key = failedPeerKey(storage, device);
    const failed = sourceDeviceId ? undefined : failedPeers.get(key);
    if (failed && Date.now() - failed.at < FAILED_PEER_RECHECK_MS) {
      let recovered: PrivateEmployee[] | undefined;
      let advisory = failed.advisory;
      if (!failed.probing) {
        failed.probing = true;
        void request(storage, device, undefined, 'listAgents', {}, AbortSignal.timeout(limits.timeoutMs), team).then(page => {
          const fresh = inventory(device, page);
          if (failedPeers.get(key) !== failed) return;
          recovered = fresh;
          failedPeers.delete(key);
        }).catch(error => {
          advisory = peerAdvisory(error);
          if (failedPeers.get(key) === failed) failedPeers.set(key, { at: Date.now(), advisory });
        });
      }
      finishRechecks.push(() => {
        if (recovered && !failedPeers.has(key)) employees.push(...recovered);
        else unavailable.push({ device_id: device.deviceId, employee_id: '', employee_name: null, device_name: device.deviceName,
          availability: 'unavailable', advisory });
      });
      return;
    }
    const deadline = Date.now() + limits.timeoutMs;
    try {
      const read = (maxMs = limits.timeoutMs) => {
        const budget = AbortSignal.timeout(Math.max(1, Math.min(maxMs, deadline - Date.now())));
        const signal = context.abortSignal ? AbortSignal.any([context.abortSignal, budget]) : budget;
        return request(storage, device, undefined, 'listAgents', {}, signal, team);
      };
      const page = await read(limits.firstAttemptMs).catch(async error => {
        context.abortSignal?.throwIfAborted();
        // Too little of the deadline left for a second read: report the computer instead.
        if (!transient(error) || deadline - Date.now() < 2_000) throw error;
        await new Promise(resolve => setTimeout(resolve, 500));
        context.abortSignal?.throwIfAborted();
        return read();
      });
      employees.push(...inventory(device, page));
      failedPeers.delete(key);
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      const advisory = peerAdvisory(error);
      failedPeers.set(key, { at: Date.now(), advisory });
      unavailable.push({ device_id: device.deviceId, employee_id: '', employee_name: null, device_name: device.deviceName, availability: 'unavailable',
        advisory });
    }
  };
  await Promise.all(Array.from({ length: Math.min(limits.concurrency, queue.length) }, async () => {
    for (let device = queue.shift(); device; device = queue.shift()) await readDevice(device);
  }));
  context.abortSignal?.throwIfAborted();
  for (const finish of finishRechecks) finish();
  return { employees, unavailable };
}

type AccountDeviceRoute = Device & { employeeId?: unknown };
/** One employee's computer only. The account catalog names the computer the team assigned
 * to the employee; only that computer is read over the signed channel, which still decides.
 * Every other computer is read only when the catalog cannot place the employee or that
 * computer answered without it (the employee moved). An unreachable computer is reported,
 * never replaced by waiting on the whole team. */
export async function privateEmployeeRosterFor(storage: FileStorageManager, context: ToolExecutionContext, employeeId: string) {
  const ownDevice = getLocalSessionDeviceId();
  // The local employee needs no other computer at all.
  if (employeeId === context.employeeId && ownDevice) return privateEmployeeRoster(storage, context, undefined, ownDevice);
  const catalog = await privateEmployeeDevices(storage, context.abortSignal).catch(() => {
    context.abortSignal?.throwIfAborted();
    return undefined;
  });
  const assigned = (catalog as AccountDeviceRoute[] | undefined)?.filter(device =>
    device.employeeId === employeeId && device.deviceId !== ownDevice) ?? [];
  if (assigned.length === 1) {
    // Leave time for one fresh signed inventory read when the first times out.
    // Only a known single destination gets this budget. Never replay the operation.
    const roster = await privateEmployeeRoster(storage, context, undefined, assigned[0].deviceId,
      { firstAttemptMs: 8_000, timeoutMs: 20_000, concurrency: 1 });
    if (roster.unavailable.length || roster.employees.some(employee => employee.employeeId === employeeId)) return roster;
  }
  return privateEmployeeRoster(storage, context);
}
export class EmployeeTaskRunWatchRefused extends Error {}

export async function openPrivateEmployeeTaskRunWatch(storage: FileStorageManager, employee: PrivateEmployee,
  taskId: string, runId: string, signal: AbortSignal): Promise<Response> {
  if (employee.local || !employee.fingerprint || !/^[a-f0-9]{64}$/.test(employee.fingerprint))
    throw new EmployeeTaskRunWatchRefused('A registered remote employee is required');
  const channel = privateEmployeeChannel(storage, {
    deviceId: employee.deviceId, publicKeyFingerprint: employee.fingerprint,
  }, employee.employeeId);
  const body = {
    jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', _meta: { privateEmployeeTaskRunWatch: 1 },
    params: { name: 'p1_task', arguments: { action: 'get_run', taskId, runId,
      x_aglit_ai_tool_reason: 'Watching employee task status' } },
  };
  const response = await requestPrivateDevice({ ...channel, nativeRuntimeOperation: {
    operationId: 'executeAgentTool', pathParams: { employeeId: employee.employeeId }, query: {}, body, stream: true,
  } }, 'nativeRuntimeRequest', undefined, signal, undefined, { employeeSource: true });
  if (!response.ok) {
    const error = await refusal(response, employee.name);
    if (response.status < 500 && response.status !== 408 && response.status !== 429)
      throw new EmployeeTaskRunWatchRefused(error.message);
    throw error;
  }
  if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    await response.body?.cancel().catch(() => undefined);
    throw new EmployeeTaskRunWatchRefused('The employee computer does not support task-run subscriptions.');
  }
  return response;
}

export async function executePrivateEmployeeTool(storage: FileStorageManager, employee: PrivateEmployee,
  name: string, args: Record<string, unknown>, context: ToolExecutionContext, team?: EnrollmentTeam,
  requestId = randomUUID()) {
  if (employee.local || !employee.fingerprint) throw Error('A remote private employee is required');
  const delegatedCreate = name === 'p1_task' && args.action === 'create';
  // The source runtime owns the approval prompt and its chat assets.
  const forwarded = delegatedCreate ? omitToolExecutionEnvelope(withProjectHint(args)) : { ...args };
  forwarded.x_aglit_ai_tool_reason = args.x_aglit_ai_tool_reason ??
    `Run ${name} for the requested cross-employee operation`;
  const audience = delegatedCreate
    ? await (await import('../task/task-creation-audience')).readTaskCreationAudience(storage, context)
    : undefined;
  const sequence = args.sequence as { tool?: { config?: { toolId?: string } } } | undefined;
  const createsChat = delegatedCreate && args.kind !== 'project' &&
    args.reportHandoffPolicy !== 'hourly_persistent_chat' && (sequence?.tool?.config?.toolId ?? 'p1_chat') === 'p1_chat';
  const scopedProject = createsChat && context.employeeId && context.sessionId
    ? await readReassignmentProject(storage, context.employeeId, resolveSessionPath(storage, {
        employeeId: context.employeeId, sessionId: context.sessionId,
      }))
    : undefined;
  // A cancel of a task this computer handed to exactly this employee says so; the
  // receiver checks its own transfer record before it skips its approval. Any other
  // change, and a cancel of any other task, is sent as before.
  const cancelledTaskId = name === 'p1_task' ? reassignedTaskCancelId(args) : null;
  const handedOver = cancelledTaskId ? readTaskReassignment(storage.userDataPath, cancelledTaskId) : null;
  const delegatedCancel = handedOver && (handedOver.status === 'committed' || handedOver.status === 'completed') &&
    handedOver.destination.employeeId === employee.employeeId && handedOver.destination.deviceId === employee.deviceId
    ? { privateEmployeeTaskCancel: true, privateEmployeeTaskCancelSource: { employeeId: handedOver.sourceEmployeeId } }
    : undefined;
  // A teammate resolving this employee's task approvals names its own agent and chat;
  // the receiver trusts them only after verifying this computer's signature.
  const delegatedApproval = name === 'p1_task' && TEAMMATE_APPROVAL_ACTIONS.has(String(args.action)) &&
    context.employeeId && context.sessionId
    ? { [PRIVATE_EMPLOYEE_TASK_APPROVAL_META]: { employeeId: context.employeeId, sessionId: context.sessionId } }
    : undefined;
  const continuationAuthor = name === 'p1_task' && args.action === 'continue' && context.employeeId
    ? { [PRIVATE_TASK_CONTINUATION_EMPLOYEE_META]: context.employeeId }
    : undefined;
  // Older receivers reject the unknown argument rather than silently ignore
  // the required project in the signed metadata and launch from a fallback.
  if (scopedProject) forwarded[REQUIRED_SYNCED_PROJECT_ARGUMENT] = true;
  const reply = await request(storage, { deviceId: employee.deviceId, publicKeyFingerprint: employee.fingerprint },
    employee.employeeId, 'executeAgentTool', {
      jsonrpc: '2.0', id: requestId, method: 'tools/call',
      ...(delegatedCreate ? { _meta: {
        privateEmployeeTaskCreate: true,
        privateEmployeeTaskAudience: audience,
        ...(scopedProject ? { privateEmployeeTaskProject: scopedProject } : {}),
      } } : delegatedCancel ? { _meta: delegatedCancel } : {}),
      ...(delegatedApproval ? { _meta: delegatedApproval } : {}),
      ...(continuationAuthor ? { _meta: continuationAuthor } : {}),
      params: { name, arguments: forwarded },
    }, context.abortSignal, team, employee.name,
    Boolean(delegatedCreate || delegatedCancel || delegatedApproval || continuationAuthor),
    name === 'p1_employee' && args.action === 'fleet_health' && args.local_only === true);
  if (reply.error) throw Error(typeof reply.error.message === 'string' ? reply.error.message : 'Private employee tool failed');
  const result = reply.result ?? reply;
  if (!Array.isArray(result.content)) throw Error('Invalid private employee tool response');
  return result;
}
