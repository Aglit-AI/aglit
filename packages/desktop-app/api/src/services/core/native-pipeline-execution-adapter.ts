import { getPublicApiBaseUrl } from '../../config/remote-config';
import { createHash, createPublicKey } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { container } from 'tsyringe';
import { employeeTeamPublicKeys } from '@aglit-ai/types/employee-task-delegation';
import { parsePipelineNativeAdmission, parsePipelineNativeCliAcceptanceRead, type PipelineNativeAdmission, type PipelineNativeReceipt } from '@aglit-ai/types/pipeline-native-execution';
import { readManagedDeviceIdentity, signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import { FileStorageManager } from './file-storage-manager';
import { resolveKeyBoundEmployeeScope } from '../devices/employee-device-scope';
import { getManagedWorkspaceDeviceAssignments } from '../workspace/workspace-service';
import { resolveWorkspaceScope } from '../tool/first-party-providers/system/tools/workspace-scope';
import { resolveLocalAttentionOwner } from '../remote/notification-session-scope';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { resolveOwnerPipelineEndpoints, ownerPipelineEmployeeId } from './native-pipeline-owner-scope';

type Context = {
  pipelineId: string; runId: string; sourceCommit: string; configRevision: string;
  admissionKey: string; buildDirectory: string; cwd: string; node: { key: string; command?: string; agent?: string; platform?: string; employeeId?:string };
};
export type NativePipelineBinding = {
  authorizationId: string; sourceDeviceId: string; sourcePipelineId: string;
  targetDeviceId: string; workspaceId?: string; scopeKind?: 'workspace' | 'owner-account'; ownerId?: string; targetKeyFingerprint?: string; nodeKey?: string; sourceKeyFingerprint: string; actorEmail: string;
};
type Platform = 'darwin' | 'win32' | 'linux';
type Reference = PipelineNativeAdmission & { receiptId: string; platform: Platform; binding: NativePipelineBinding };
export function createNativePipelineExecutionAdapter(options: {
  // Only installed, target-owner-authorized bindings belong here. A platform
  // name, viewer device ID or request actor cannot create a binding.
  resolveBinding?(input: { pipelineId: string; platform: Platform; nodeKey: string }): Promise<NativePipelineBinding | null>;
} = {}) {
  const resolveBinding = options.resolveBinding ?? (async ({ pipelineId, platform, nodeKey }: { pipelineId: string; platform: Platform; nodeKey: string }) => {
    const { getDevicePipelineRuntime } = await import("./device-pipeline-runtime");
    return getDevicePipelineRuntime().getNativeBinding(pipelineId, platform, nodeKey);
  });
  const storage = () => container.resolve<FileStorageManager>('StorageManager');
  async function selectedEmployee(node: Context['node']) {
    if(node.employeeId===undefined)return null;
    if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(node.employeeId))throw Error('Invalid registered pipeline employee');
    const store=storage(),deviceId=getLocalSessionDeviceId();
    const owner=await resolveKeyBoundEmployeeScope(store,deviceId);
    if(!owner)throw Error('Original key-bound pipeline workspace unavailable');
    const assignments=await getManagedWorkspaceDeviceAssignments(store,owner.workspaceId,deviceId);
    const matches=assignments.filter(entry=>entry.employeeId===node.employeeId);
    if(matches.length!==1)throw Error('Unique registered pipeline employee unavailable');
    return {...matches[0],workspaceId:owner.workspaceId};
  }

  async function request(binding: NativePipelineBinding, operation: 'admissions' | 'receipts' | 'logs' | 'cli-acceptance', body: unknown): Promise<Record<string, unknown>> {
    const store = storage(), sourceDeviceId = getLocalSessionDeviceId();
    if (binding.scopeKind === 'owner-account') {
      const owner = await resolveOwnerPipelineEndpoints(store, [sourceDeviceId, binding.targetDeviceId]);
      const identity = readManagedDeviceIdentity(store.userDataPath, sourceDeviceId);
      if (binding.sourceDeviceId !== sourceDeviceId || binding.ownerId !== owner.ownerId || binding.actorEmail !== owner.email ||
          createHash('sha256').update(createPublicKey(owner.keys.get(binding.targetDeviceId)!).export({ type: 'spki', format: 'der' })).digest('hex') !== binding.targetKeyFingerprint ||
          identity.keyFingerprint !== binding.sourceKeyFingerprint ||
          createHash('sha256').update(createPublicKey(owner.keys.get(sourceDeviceId)!).export({ type: 'spki', format: 'der' })).digest('hex') !== identity.keyFingerprint)
        throw Error('Native pipeline personal source registration changed');
      return signedManagedDeviceRequest({ baseUrl: getPublicApiBaseUrl(), method: 'POST',
        path: '/remote-access/api/pipelines/native/' + operation, body: body as Record<string, unknown>,
        deviceId: sourceDeviceId, privateKey: identity.privateKey, targetDeviceId: binding.targetDeviceId,
        targetPublicKey: owner.keys.get(binding.targetDeviceId)!, targetEmployeeId: ownerPipelineEmployeeId(binding.targetDeviceId),
        timeoutMs: operation === 'admissions' ? 15000 : 8000 });
    }
    if (!binding.workspaceId || binding.ownerId !== undefined) throw Error('Native pipeline workspace binding denied');
    const scope = await resolveWorkspaceScope(store, {});
    if (scope.workspaceId !== binding.workspaceId || binding.sourceDeviceId !== sourceDeviceId ||
        (await resolveLocalAttentionOwner(store, sourceDeviceId))?.trim().toLowerCase() !== binding.actorEmail)
      throw Error('Native pipeline source registration no longer matches this employee.');
    const assignments = await getManagedWorkspaceDeviceAssignments(store, binding.workspaceId, sourceDeviceId);
    const keys = employeeTeamPublicKeys(assignments), targetKey = keys.get(binding.targetDeviceId);
    const targets = assignments.filter(entry => entry.primaryLaptopDeviceId === binding.targetDeviceId);
    const identity = readManagedDeviceIdentity(store.userDataPath, sourceDeviceId);
    if (!targetKey || targets.length !== 1 || !keys.has(sourceDeviceId) ||
        identity.keyFingerprint !== binding.sourceKeyFingerprint ||
        createHash('sha256').update(createPublicKey(keys.get(sourceDeviceId)!).export({ type: 'spki', format: 'der' })).digest('hex') !== identity.keyFingerprint)
      throw Error('Native pipeline endpoint binding is unavailable. Its owner must authorize the current enrolled source.');
    return signedManagedDeviceRequest({
      baseUrl: getPublicApiBaseUrl(), method: 'POST',
      path: '/remote-access/api/pipelines/native/' + operation, body: body as Record<string, unknown>,
      deviceId: sourceDeviceId, privateKey: identity.privateKey,
      targetDeviceId: binding.targetDeviceId, targetPublicKey: targetKey, targetEmployeeId: targets[0].employeeId,
      timeoutMs: operation === 'admissions' ? 15000 : 8000,
    });
  }
  function validateReceipt(value: Record<string, unknown>, reference: PipelineNativeAdmission, binding: NativePipelineBinding): PipelineNativeReceipt {
    for (const key of ['authorizationId', 'pipelineId', 'runId', 'nodeKey', 'sourceCommit', 'configRevision', 'kind', 'command', 'scriptSha256', 'instructionSha256', 'sourceAttemptId'] as const)
      if (value[key] !== reference[key]) throw Error('Native pipeline receipt admission changed.');
    if (value.sourceDeviceId !== binding.sourceDeviceId || value.targetDeviceId !== binding.targetDeviceId ||
        typeof value.id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value.id) ||
        !['preparing', 'running', 'waiting', 'succeeded', 'failed', 'interrupted'].includes(String(value.status)))
      throw Error('Native pipeline receipt scope could not be confirmed.');
    return value as unknown as PipelineNativeReceipt;
  }
  return {
    async readOriginCliAcceptance(input:{authorization:import('@aglit-ai/pipeline-app/device-service').NativePipelineAuthorization;selector:unknown}) {
      const grant=input.authorization,selector=parsePipelineNativeCliAcceptanceRead(input.selector);
      const identity=readManagedDeviceIdentity(storage().userDataPath,getLocalSessionDeviceId());
      if(grant.revokedAt||grant.targetDeviceId!==getLocalSessionDeviceId()||selector.authorizationId!==grant.id||selector.pipelineId!==grant.sourcePipelineId)
        throw Error('Original native acceptance grant changed');
      return request({authorizationId:grant.id,sourcePipelineId:grant.sourcePipelineId,sourceDeviceId:grant.targetDeviceId,
        targetDeviceId:grant.sourceDeviceId,sourceKeyFingerprint:identity.keyFingerprint,actorEmail:grant.actorEmail,
        ...(grant.scopeKind==='owner-account'?{scopeKind:'owner-account' as const,ownerId:grant.ownerId,targetKeyFingerprint:grant.sourceKeyFingerprint}:{workspaceId:grant.workspaceId})},'cli-acceptance',selector);
    },
    async requiresRemote(input:{pipelineId:string;node:Context['node'];destinationOnly?:boolean}) {
      const employee=await selectedEmployee(input.node);
      // Incoming frozen plans belong to the source's Pipeline catalog. Their
      // employee constraint is checked locally without looking up that foreign ID.
      if (input.destinationOnly) {
        if (!employee) throw Error('Explicit registered pipeline employee required');
        return employee.primaryLaptopDeviceId !== getLocalSessionDeviceId();
      }
      const binding = input.node.platform && ['darwin','win32','linux'].includes(input.node.platform)
        ? await resolveBinding({ pipelineId: input.pipelineId, platform: input.node.platform as Platform, nodeKey: input.node.key }) : null;
      if (binding && (binding.sourcePipelineId !== input.pipelineId || binding.nodeKey !== undefined && binding.nodeKey !== input.node.key))
        throw Error('Native pipeline node binding differs');
      if (employee && binding && (binding.workspaceId !== employee.workspaceId || binding.targetDeviceId !== employee.primaryLaptopDeviceId))
        throw Error('Installed native authorization does not match the selected employee original laptop');
      return Boolean(binding) || Boolean(employee && employee.primaryLaptopDeviceId!==getLocalSessionDeviceId());
    },
    async start(input: Context): Promise<Reference> {
      let submitted = false;
      try {
      if ((!input.node.command && !input.node.agent) || !input.node.platform || !['win32', 'darwin', 'linux'].includes(input.node.platform)) throw Error('Native pipeline package command and platform required.');
      const platform = input.node.platform as Platform;
      const binding = await resolveBinding({ pipelineId: input.pipelineId, platform, nodeKey: input.node.key });
      if (!binding || binding.sourcePipelineId !== input.pipelineId || binding.nodeKey !== undefined && binding.nodeKey !== input.node.key)
        throw Error('No native device authorization is installed for this pipeline. The destination owner must authorize this repository pipeline before it can run there.');
      const employee=await selectedEmployee(input.node);
      if(employee&&(binding.workspaceId!==employee.workspaceId||binding.targetDeviceId!==employee.primaryLaptopDeviceId))
        throw Error('Installed native authorization does not match the selected employee original laptop');
      const packagePath = path.relative(input.buildDirectory, input.cwd).split(path.sep).join('/');
      if (packagePath && packagePath.split('/').some(part => !/^[A-Za-z0-9._-]+$/.test(part) || part === '..' || part === '.'))
        throw Error('Native pipeline package source binding is invalid.');
      if (!/^[a-f0-9]{40}$/.test(input.sourceCommit)) throw Error('Native pipeline source commit is invalid.');
      let execution: Record<string, string>;
      if (input.node.agent) {
        execution = { kind: 'agent', instructionSha256: createHash('sha256').update(input.node.agent).digest('hex') };
      } else {
        const manifest = JSON.parse(execFileSync('git', ['--no-optional-locks', '-C', input.buildDirectory, 'show', input.sourceCommit + ':' + (packagePath ? packagePath + '/' : '') + 'package.json'],
          { encoding: 'utf8', timeout: 10000, maxBuffer: 1048576,
            env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0' } }));
        const script = manifest.scripts?.[input.node.command!];
        if (typeof script !== 'string' || !script) throw Error('Native pipeline command is missing from the frozen package source.');
        execution = { kind: 'command', command: input.node.command!, scriptSha256: createHash('sha256').update(script).digest('hex') };
      }
      const admission = parsePipelineNativeAdmission({
        authorizationId: binding.authorizationId, pipelineId: input.pipelineId, runId: input.runId,
        nodeKey: input.node.key, sourceCommit: input.sourceCommit, configRevision: input.configRevision,
        ...execution,
        sourceAttemptId: input.admissionKey,
      });
      // From this boundary onward a transport failure may conceal accepted native work.
      submitted = true;
      const receipt = validateReceipt(await request(binding, 'admissions', admission), admission, binding);
      return { ...admission, receiptId: receipt.id, platform, binding };
      } catch (error) {
        if (!submitted && error instanceof Error) Object.assign(error, { pipelineAdmissionNotStarted: true });
        throw error;
      }
    },
    async poll(value: unknown) {
      const reference = value as Reference;
      if (!reference?.binding || reference.binding.authorizationId !== reference.authorizationId)
        throw Error('Native pipeline observation reference unavailable.');
      parsePipelineNativeAdmission(Object.fromEntries(['authorizationId', 'pipelineId', 'runId', 'nodeKey', 'sourceCommit', 'configRevision', 'kind', 'command', 'scriptSha256', 'instructionSha256', 'sourceAttemptId'].filter(key => Object.hasOwn(reference, key)).map(key => [key, (reference as unknown as Record<string, unknown>)[key]])));
      const current = await resolveBinding({ pipelineId: reference.pipelineId, platform: reference.platform, nodeKey: reference.nodeKey });
      if (!current || Object.keys(reference.binding).some(key => current[key as keyof NativePipelineBinding] !== reference.binding[key as keyof NativePipelineBinding]))
        throw Error('Native pipeline authorization changed; inspect the original native occurrence.');
      const selector = { authorizationId: reference.authorizationId, receiptId: reference.receiptId };
      const receipt = validateReceipt(await request(current, 'receipts', selector), reference, current);
      if (receipt.id !== reference.receiptId) throw Error('Native pipeline receipt identity changed.');
      const rawLog = await request(current, 'logs', selector);
      if (typeof rawLog.available !== 'boolean' || typeof rawLog.complete !== 'boolean' ||
          typeof rawLog.truncated !== 'boolean' || !Array.isArray(rawLog.chunks) || rawLog.chunks.length > 256 ||
          rawLog.chunks.some(chunk => !chunk || typeof chunk !== 'object' || !Number.isSafeInteger(chunk.sequence) ||
            chunk.sequence < 1 || !['stdout','stderr'].includes(chunk.stream) || typeof chunk.text !== 'string' || chunk.text.length > 4096))
        throw Error('Native pipeline log observation could not be confirmed.');
      const logSnapshot = { available: rawLog.available, complete: rawLog.complete, truncated: rawLog.truncated,
        chunks: rawLog.chunks as {sequence:number;stream:'stdout'|'stderr';text:string}[] };
      const terminal = receipt.status === 'succeeded' || receipt.status === 'failed';
      const unstartedFailure = receipt.status === 'failed' && receipt.executionStarted === false;
      const closed = receipt.closureConfirmed === true && (unstartedFailure || (receipt.kind === 'agent' ? Boolean(receipt.task?.taskId && receipt.task?.runId) : Number.isInteger(receipt.exitCode))) &&
        typeof receipt.completedAt === 'string' && Number.isFinite(Date.parse(receipt.completedAt));
      if (closed && receipt.kind === 'command' && (receipt.status === 'succeeded' && receipt.exitCode !== 0 || receipt.status === 'failed' && receipt.exitCode === 0))
        throw Error('Native pipeline terminal receipt contradicts its actual exit outcome.');
      if(receipt.result!==undefined&&(typeof receipt.result?.message!=='string'||receipt.result.message.length>49152||
          typeof receipt.result.truncated!=='boolean'||Object.keys(receipt.result).some(key=>!['message','truncated'].includes(key))))
        throw Error('Native pipeline return message could not be confirmed.');
      const status = receipt.status === 'interrupted' ? 'interrupted' :
        terminal && closed ? receipt.status : 'running';
      return { status, closureConfirmed: closed,
        ...((terminal||receipt.status==='interrupted')&&closed&&receipt.result ? {result:receipt.result} : {}),
        ...(unstartedFailure ? { error: 'Native destination admission failed before execution.' } : {}),
        ...(closed && receipt.kind === 'command' && Number.isInteger(receipt.exitCode) ? { exitCode: receipt.exitCode } : {}),
        ...(receipt.task ? { task: receipt.task } : {}),
        ...(closed && receipt.completedAt ? { completedAt: receipt.completedAt } : {}),
        logSnapshot,
      };
    },
  };
}
