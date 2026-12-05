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
import type { EnrollmentTeam } from '../remote/remote-client-enrollment';
import { omitToolExecutionEnvelope } from '../tool/tool-input-schema-validation';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { readReassignmentProject } from './task-reassignment-project';
import { REQUIRED_SYNCED_PROJECT_ARGUMENT } from './employee-task-project-binding';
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
  receiver?: string) {
  if (typeof device.publicKeyFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(device.publicKeyFingerprint))
    throw Error('Registered device identity fingerprint is unavailable');
  const channel = privateEmployeeChannel(storage, device, employeeId, team);
  const response = await requestPrivateDevice(channel, operation, body, signal);
  if (!response.ok) throw await refusal(response, receiver);
  const value: unknown = await response.json();
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid private employee response');
  return value as Record<string, any>;
}
/** Device inventory supplies routing; the existing paired, signed private channel supplies authority. */
export async function privateEmployeeRoster(storage: FileStorageManager, context: ToolExecutionContext, enrolledTeam?: EnrollmentTeam, sourceDeviceId?: string,
  limits: { timeoutMs: number; concurrency: number } = { timeoutMs: 12_000, concurrency: 4 }) {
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
    })) : await privateEmployeeDevices(storage);
    team = enrolledTeam ?? await currentEnrollmentTeam(storage, ownDevice);
    devices = enrolled.filter(d => d.deviceId !== ownDevice && (!sourceDeviceId || d.deviceId === sourceDeviceId));
  }
  catch (error) {
    unavailable.push({device_id:'',employee_id:'',employee_name:null,availability:'unavailable',
      advisory:error instanceof Error ? error.message.slice(0,500) : 'Private device inventory unavailable'});
    return { employees, unavailable };
  }
  // Four reads at a time from a shared queue, not fixed batches: one offline or
  // overloaded computer holds only its own slot until its timeout, instead of
  // delaying every later batch of teammates behind it.
  const queue = [...devices];
  // A computer whose app is restarting, or a single dropped relay request, fails one
  // read and then answers. Read it once more before reporting its employees as
  // unavailable. A refusal (pairing, revoked key, code required) is never retried.
  const transient = (error: unknown) => {
    const message = error instanceof Error ? error.message : '';
    return !/enrollment_|authentication|denied|HTTP 40[0-9]|fingerprint|Invalid private employee/i.test(message);
  };
  const readDevice = async (device: Device) => {
    try {
      const read = () => {
        const signal = context.abortSignal
          ? AbortSignal.any([context.abortSignal, AbortSignal.timeout(limits.timeoutMs)]) : AbortSignal.timeout(limits.timeoutMs);
        return request(storage, device, undefined, 'listAgents', {}, signal, team);
      };
      const firstStarted = Date.now();
      const page = await read().catch(async error => {
        context.abortSignal?.throwIfAborted();
        // A read that already used its whole budget is an offline computer, not a blip.
        if (!transient(error) || Date.now() - firstStarted > limits.timeoutMs * 0.75) throw error;
        await new Promise(resolve => setTimeout(resolve, 750));
        context.abortSignal?.throwIfAborted();
        return read();
      });
      if (!Array.isArray(page.agents) || page.agents.length > 100) throw Error('Invalid private employee inventory');
      for (const employee of page.agents) if (typeof employee.id === 'string' && typeof employee.name === 'string')
        employees.push({ employeeId: employee.id, name: employee.name, deviceId: device.deviceId, fingerprint: device.publicKeyFingerprint, local: false });
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      unavailable.push({ device_id: device.deviceId, employee_id: '', employee_name: null, device_name: device.deviceName, availability: 'unavailable',
        advisory: error instanceof Error ? error.message.slice(0, 500) : 'Private employee is unavailable' });
    }
  };
  await Promise.all(Array.from({ length: Math.min(limits.concurrency, queue.length) }, async () => {
    for (let device = queue.shift(); device; device = queue.shift()) await readDevice(device);
  }));
  return { employees, unavailable };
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
  } }, 'nativeRuntimeRequest', undefined, signal);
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
  const forwarded = delegatedCreate ? omitToolExecutionEnvelope(args) : { ...args };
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
    }, context.abortSignal, team, employee.name);
  if (reply.error) throw Error(typeof reply.error.message === 'string' ? reply.error.message : 'Private employee tool failed');
  const result = reply.result ?? reply;
  if (!Array.isArray(result.content)) throw Error('Invalid private employee tool response');
  return result;
}
