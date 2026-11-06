import { createHash, createPublicKey } from 'node:crypto';
import { container } from 'tsyringe';
import type { P1EmployeeListOutput, P1EmployeeErrorOutput } from '@aglit-ai/types';
import { employeeTeamPublicKeys, hasEmployeeTaskHost } from '@aglit-ai/types/employee-task-delegation';
import { FileStorageManager } from '../core/file-storage-manager';
import { RemoteAccessService } from '../remote/remote-access-service';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import { getManagedWorkspaceDeviceAssignments } from '../workspace/workspace-service';
import { resolveEmployeeActor } from './employee-directory';

type Capability = P1EmployeeListOutput['delegationCapability'];
type Denial = NonNullable<P1EmployeeErrorOutput['delegationDenial']>;
const id = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(value);
const device = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{16}$/.test(value);
const sha = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** Same JSON value as the native audit, with recursively sorted object keys.
 * Common execution metadata remains part of the original create request digest. */
function sortedJson(value: unknown): string {
  const parsed: unknown = JSON.parse(JSON.stringify(value));
  const sort = (item: unknown): unknown => Array.isArray(item) ? item.map(sort)
    : item !== null && typeof item === 'object'
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => [key, sort(child)]))
      : item;
  return JSON.stringify(sort(parsed));
}
const digest = (value: unknown): string => createHash('sha256').update(sortedJson(value), 'utf8').digest('hex');

/** Read only the existing authenticated source-device squad. A missing or damaged
 * roster/enrollment can block evidence, but can never become a no-peer success. */
export async function readEmployeeDelegationCapability(context?: ToolExecutionContext): Promise<Capability> {
  const nativeGeneration = process.env.AGLIT_DEPLOY_GENERATION_ID?.trim();
  const generationId = nativeGeneration && /^[A-Za-z0-9._-]{1,128}$/.test(nativeGeneration) ? nativeGeneration : null;
  const body: Omit<Capability, 'observedAt' | 'capabilitySha256'> = {
    kind: 'aglit-employee-delegation-capability-v1', state: 'blocked', reason: 'context-unavailable',
    workspaceId: null, agentId: id(context?.agentId) ? context.agentId : null,
    sessionId: id(context?.sessionId) ? context.sessionId : null,
    source: null, generationId, generationPid: process.pid, rosterCount: 0,
    rosterSha256: null, eligiblePeers: [],
  };
  const finish = (reason: Capability['reason'], state: Capability['state'] = 'blocked'): Capability => {
    body.reason = reason; body.state = state;
    return { ...body, observedAt: Date.now(), capabilitySha256: digest(body) };
  };
  if (!body.agentId || !body.sessionId || context?.employeeTaskDelegation)
    return finish('context-unavailable');
  let failure: Capability['reason'] = 'roster-unavailable';
  try {
    const storage = container.resolve(FileStorageManager);
    const workspace = await resolveWorkspaceScope(storage, {}, context);
    if (!id(workspace.workspaceId)) return finish('roster-unavailable');
    body.workspaceId = workspace.workspaceId;
    const sourceDeviceId = await container.resolve(RemoteAccessService).getRegisteredDeviceId();
    if (!device(sourceDeviceId)) return finish('context-unavailable');
    const assignments = await getManagedWorkspaceDeviceAssignments(storage, workspace.workspaceId, sourceDeviceId);
    if (!assignments.length || assignments.length > 1000) return finish('roster-invalid');
    body.rosterCount = assignments.length;
    failure = 'roster-invalid';
    const hosts = assignments.filter(hasEmployeeTaskHost);
    if (assignments.some(member => !id(member.employeeId) || !id(member.agentId) ||
          (member.primaryLaptopDeviceId !== undefined && !device(member.primaryLaptopDeviceId)) ||
          (!hasEmployeeTaskHost(member) && member.primaryLaptopPublicKey !== undefined)) ||
        new Set(assignments.map(member => member.employeeId)).size !== assignments.length ||
        new Set(assignments.map(member => member.agentId)).size !== assignments.length ||
        new Set(hosts.map(member => member.primaryLaptopDeviceId)).size !== hosts.length)
      return finish('roster-invalid');
    const source = resolveEmployeeActor(assignments, body.agentId, sourceDeviceId);
    if (!source || source.primaryLaptopDeviceId !== sourceDeviceId) return finish('context-unavailable');
    body.source = { employeeId: source.employeeId, agentId: source.agentId,
      deviceId: sourceDeviceId, publicKeyFingerprint: null };
    // Reuse the native key-set policy (unique employee/device/public-key identities).
    // It deliberately preserves missing keys; those remain a blocker below.
    const enrolled = employeeTeamPublicKeys(assignments);
    const members = [];
    let incomplete = false;
    for (const member of assignments) {
      if (!hasEmployeeTaskHost(member)) {
        members.push({ employeeId: member.employeeId, agentId: member.agentId,
          deviceId: null, publicKeyFingerprint: null });
        continue;
      }
      const encoded = enrolled.get(member.primaryLaptopDeviceId);
      let publicKeyFingerprint: string | null = null;
      if (encoded) {
        failure = 'enrollment-unavailable';
        const key = createPublicKey(encoded);
        if (key.asymmetricKeyType !== 'rsa') return finish('enrollment-unavailable');
        publicKeyFingerprint = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
      } else incomplete = true;
      members.push({ employeeId: member.employeeId, agentId: member.agentId,
        deviceId: member.primaryLaptopDeviceId, publicKeyFingerprint });
      if (member.employeeId === source.employeeId) body.source.publicKeyFingerprint = publicKeyFingerprint;
      else if (publicKeyFingerprint) body.eligiblePeers.push({ employeeId: member.employeeId, agentId: member.agentId,
        deviceId: member.primaryLaptopDeviceId, publicKeyFingerprint });
    }
    members.sort((a, b) => a.employeeId < b.employeeId ? -1 : a.employeeId > b.employeeId ? 1 : 0);
    body.eligiblePeers.sort((a, b) => a.employeeId < b.employeeId ? -1 : a.employeeId > b.employeeId ? 1 : 0);
    body.rosterSha256 = digest(members);
    const fingerprints = members.flatMap(member => member.publicKeyFingerprint ? [member.publicKeyFingerprint] : []);
    if (new Set(fingerprints).size !== fingerprints.length) return finish('roster-invalid');
    if (incomplete || !sha(body.source.publicKeyFingerprint)) return finish('enrollment-unavailable');
    if (!body.generationId || !Number.isSafeInteger(body.generationPid) || body.generationPid < 1)
      return finish('generation-unavailable');
    return body.eligiblePeers.length ? finish('none', 'available') : finish('no-enrolled-same-team-peer', 'no-peer');
  } catch {
    return finish(failure);
  }
}

/** Called only after generated create input validation, before the existing signed
 * dispatcher. This is an actual denied attempt, never an alternate task admission. */
export function employeeDelegationCreateDenial(
  args: Record<string, unknown>, context: ToolExecutionContext | undefined, capability: Capability
): Denial | undefined {
  if (args.action !== 'create' || !id(args.employee_id) || !id(context?.id) || !id(context?.agentId) ||
      !id(context?.sessionId) || context.employeeTaskDelegation || capability.state !== 'no-peer' ||
      capability.reason !== 'no-enrolled-same-team-peer' || !capability.source ||
      capability.rosterCount < 1 || capability.eligiblePeers.length || !sha(capability.source.publicKeyFingerprint) ||
      capability.source.employeeId === args.employee_id || capability.agentId !== context.agentId ||
      capability.sessionId !== context.sessionId || !capability.generationId || capability.generationPid !== process.pid)
    return undefined;
  const request = { toolName: 'p1_employee', arguments: args };
  if (Buffer.byteLength(sortedJson(request), 'utf8') > 512 * 1024) return undefined;
  return { kind: 'aglit-employee-delegation-denial-v1', reason: 'no-enrolled-same-team-peer',
    observedAt: Date.now(), executionId: context.id, agentId: context.agentId,
    sessionId: context.sessionId, targetEmployeeId: args.employee_id, requestSha256: digest(request),
    admission: 'no-task-or-run-admitted', capability };
}
