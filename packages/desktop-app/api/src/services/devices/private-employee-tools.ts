import { randomUUID, createHash, createPublicKey } from 'node:crypto';
import { container } from 'tsyringe';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { EmployeeManagementService } from '../agent/employee-management-service';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { currentModelOwner } from '../provider/user-model-connections';
import { requestPrivateDevice } from '../provider/remote-model-connection-client';
import { getPublicApiBaseUrl, getAppBaseUrl } from '../../config/remote-config';
import { readEnrolledAccountDevices, personalDeviceEnrollmentTeam, type EnrolledAccountDevice } from '../remote/personal-device-enrollment';
import { issueClientEnrollment, type EnrollmentTeam } from '../remote/remote-client-enrollment';
import { omitToolExecutionEnvelope } from '../tool/tool-input-schema-validation';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { readReassignmentProject } from './task-reassignment-project';
import { REQUIRED_SYNCED_PROJECT_ARGUMENT } from './employee-task-project-binding';

export type PrivateEmployee = {
  employeeId: string; name: string; deviceId: string; fingerprint?: string; local: boolean;
};
type Device = EnrolledAccountDevice;
export const privateEmployeeDevices = readEnrolledAccountDevices;
async function request(storage: FileStorageManager, device: Device, employeeId: string | undefined,
  operation: 'listAgents' | 'executeAgentTool', body: unknown, signal?: AbortSignal, team?: EnrollmentTeam | null) {
  if (typeof device.publicKeyFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(device.publicKeyFingerprint))
    throw Error('Registered device identity fingerprint is unavailable');
  const response = await requestPrivateDevice({
    endpoint: { device_id: device.deviceId, identity_fingerprint: device.publicKeyFingerprint },
    origin: getPublicApiBaseUrl(), consoleOrigin: getAppBaseUrl(),
    identity: () => currentModelOwner(storage),
    enrollment: async client => {
      const owner = await currentModelOwner(storage);
      const trusted = team === undefined ? await personalDeviceEnrollmentTeam(storage, getLocalSessionDeviceId()) : team;
      if (!trusted?.computers.some(peer => peer.deviceId === device.deviceId)) return null;
      return issueClientEnrollment({profile: storage.userDataPath, deviceId: getLocalSessionDeviceId(),
        account: owner.email, team: trusted, ...client, signingKeyAlgorithm: 'RSA-SHA256'});
    },
    assertDevice: async id => {
      // This operation is pinned to the freshly read enrolled device/key pair.
      // The private channel verifies the peer's proof against that exact key.
      if (id !== device.deviceId) throw Error('Private device changed');
    },
    ...(employeeId ? { routeParameters: { employeeId } } : {}),
  }, operation, body, signal);
  if (!response.ok) throw Error(`Private employee request denied (HTTP ${response.status})`);
  const value: unknown = await response.json();
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid private employee response');
  return value as Record<string, any>;
}
/** Device inventory supplies routing; the existing paired, signed private channel supplies authority. */
export async function privateEmployeeRoster(storage: FileStorageManager, context: ToolExecutionContext, enrolledTeam?: EnrollmentTeam, sourceDeviceId?: string) {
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
      deviceId: peer.deviceId, publicKeyFingerprint: createHash('sha256')
        .update(createPublicKey(peer.publicKey).export({type:'spki',format:'der'})).digest('hex'),
    })) : await privateEmployeeDevices(storage);
    team = enrolledTeam ?? await personalDeviceEnrollmentTeam(storage, ownDevice, enrolled);
    devices = enrolled.filter(d => d.deviceId !== ownDevice && (!sourceDeviceId || d.deviceId === sourceDeviceId));
  }
  catch (error) {
    unavailable.push({device_id:'',employee_id:'',employee_name:null,availability:'unavailable',
      advisory:error instanceof Error ? error.message.slice(0,500) : 'Private device inventory unavailable'});
    return { employees, unavailable };
  }
  for (let i = 0; i < devices.length; i += 4) await Promise.all(devices.slice(i, i + 4).map(async device => {
    try {
      const signal = context.abortSignal
        ? AbortSignal.any([context.abortSignal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000);
      const page = await request(storage, device, undefined, 'listAgents', {}, signal, team);
      if (!Array.isArray(page.agents) || page.agents.length > 100) throw Error('Invalid private employee inventory');
      for (const employee of page.agents) if (typeof employee.id === 'string' && typeof employee.name === 'string')
        employees.push({ employeeId: employee.id, name: employee.name, deviceId: device.deviceId, fingerprint: device.publicKeyFingerprint, local: false });
    } catch (error) {
      context.abortSignal?.throwIfAborted();
      unavailable.push({ device_id: device.deviceId, employee_id: '', employee_name: null, device_name: device.deviceName, availability: 'unavailable',
        advisory: error instanceof Error ? error.message.slice(0, 500) : 'Private employee is unavailable' });
    }
  }));
  return { employees, unavailable };
}
export async function executePrivateEmployeeTool(storage: FileStorageManager, employee: PrivateEmployee,
  name: string, args: Record<string, unknown>, context: ToolExecutionContext, team?: EnrollmentTeam) {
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
  // Older receivers reject the unknown argument rather than silently ignore
  // the required project in the signed metadata and launch from a fallback.
  if (scopedProject) forwarded[REQUIRED_SYNCED_PROJECT_ARGUMENT] = true;
  const reply = await request(storage, { deviceId: employee.deviceId, publicKeyFingerprint: employee.fingerprint },
    employee.employeeId, 'executeAgentTool', {
      jsonrpc: '2.0', id: randomUUID(), method: 'tools/call',
      ...(delegatedCreate ? { _meta: {
        privateEmployeeTaskCreate: true,
        privateEmployeeTaskAudience: audience,
        ...(scopedProject ? { privateEmployeeTaskProject: scopedProject } : {}),
      } } : {}),
      params: { name, arguments: forwarded },
    }, context.abortSignal, team);
  if (reply.error) throw Error(typeof reply.error.message === 'string' ? reply.error.message : 'Private employee tool failed');
  const result = reply.result ?? reply;
  if (!Array.isArray(result.content)) throw Error('Invalid private employee tool response');
  return result;
}
