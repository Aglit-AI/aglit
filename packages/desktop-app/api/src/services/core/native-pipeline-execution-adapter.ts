import { readInstalledDeviceEmployee } from '../devices/installed-device-employee';
import { privateEmployeeRoster } from '../devices/private-employee-tools';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { createHash, createPublicKey } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { container } from 'tsyringe';
import { parsePipelineNativeAdmission, parsePipelineNativeCliAcceptanceRead, type PipelineNativeAdmission, type PipelineNativeReceipt, type PipelineNativeReceiptReady } from '@aglit-ai/types/pipeline-native-execution';
import { readManagedDeviceIdentity, signedManagedDeviceRequest } from '@aglit-ai/crypto/managed-device-request';
import { FileStorageManager } from './file-storage-manager';
import { resolveLocalAttentionOwner } from '../remote/notification-session-scope';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { resolveOwnerPipelineEndpoints, ownerPipelineEmployeeId } from './native-pipeline-owner-scope';

type Context = {
  pipelineId: string; runId: string; sourceCommit: string; configRevision: string;
  admissionKey: string; buildDirectory: string; cwd: string; node: { key: string; command?: string; shellCommand?: string; agent?: string; platform?: string; employeeId?:string; acceptance?:{target:string} };
  nativeAdmissionBinding?: Pick<NativePipelineBinding,'authorizationId'|'targetDeviceId'|'sourceKeyFingerprint'|'targetKeyFingerprint'>;
  beforeSubmit?(): void;
};
export type NativePipelineBinding = {
  authorizationId: string; sourceDeviceId: string; sourcePipelineId: string;
  targetDeviceId: string; platform?: Platform; scopeKind?: 'owner-account'; ownerId?: string; targetKeyFingerprint?: string; nodeKey?: string; sourceKeyFingerprint: string; actorEmail: string;
};
function assertAdmissionBinding(expected: Context['nativeAdmissionBinding'], binding: NativePipelineBinding) {
  if (expected && (expected.authorizationId !== binding.authorizationId || expected.targetDeviceId !== binding.targetDeviceId ||
      expected.sourceKeyFingerprint !== binding.sourceKeyFingerprint || expected.targetKeyFingerprint !== binding.targetKeyFingerprint))
    throw Error('Original native command admission binding changed');
}
type Platform = 'darwin' | 'win32' | 'linux';
type Reference = PipelineNativeAdmission & { receiptId: string; platform: Platform; binding: NativePipelineBinding };
export function createNativePipelineExecutionAdapter(options: {
  // Only bindings to enrolled account devices belong here. A platform
  // name, viewer device ID or request actor cannot create a binding.
  resolveBinding?(input: { pipelineId: string; platform: Platform | undefined; nodeKey: string }): Promise<NativePipelineBinding | null>;
} = {}) {
  const resolveBinding = options.resolveBinding ?? (async ({ pipelineId, platform, nodeKey }: { pipelineId: string; platform: Platform | undefined; nodeKey: string }) => {
    const { getDevicePipelineRuntime } = await import("./device-pipeline-runtime");
    return getDevicePipelineRuntime().getNativeBinding(pipelineId, platform, nodeKey);
  });
  const storage = () => container.resolve<FileStorageManager>('StorageManager');
  async function selectedEmployee(node: Context['node']) {
    if(node.employeeId===undefined)return null;
    if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(node.employeeId))throw Error('Invalid registered pipeline employee');
    const store=storage(),deviceId=getLocalSessionDeviceId();
    const owner=await readInstalledDeviceEmployee(store,deviceId);
    if(!owner)throw Error('Original installed pipeline employee unavailable');
    // Selecting an owner-enrolled native runner does not require opening its
    // viewer session. The native request below still verifies both device keys.
    const inventory = await resolveOwnerPipelineEndpoints(store, [deviceId]);
    const registered = inventory.devices.filter(entry => entry.employeeId === node.employeeId);
    if (registered.length > 1) throw Error('Multiple enrolled devices report the selected Pipeline employee');
    if (registered.length === 1) {
      const targetDeviceId = registered[0].deviceId;
      const verified = await resolveOwnerPipelineEndpoints(store, [deviceId, targetDeviceId]);
      if (verified.ownerId !== inventory.ownerId || verified.email !== inventory.email ||
          verified.devices.filter(entry => entry.employeeId === node.employeeId).length !== 1 ||
          !verified.devices.some(entry => entry.deviceId === targetDeviceId && entry.employeeId === node.employeeId))
        throw Error('Original enrolled Pipeline employee changed');
      return {employeeId:node.employeeId,primaryLaptopDeviceId:targetDeviceId};
    }
    const roster=await privateEmployeeRoster(store,{id:'native-pipeline-discovery',employeeId:owner.employeeId});
    const matches=roster.employees.filter(entry=>entry.employeeId===node.employeeId);
    if (matches.length > 1) throw Error('Multiple enrolled devices report the selected Pipeline employee');
    if (!matches.length) {
      const inventoryFailure = roster.unavailable.find(entry => !entry.device_id);
      if (inventoryFailure?.advisory === 'Model account owner sign-in required') {
        throw Error('Sign in to the Pipeline controller as the original account owner');
      }
      if (inventoryFailure) throw Error('The Pipeline controller cannot read the enrolled device inventory');
      if (roster.unavailable.length) throw Error('The Pipeline controller cannot reach every enrolled device');
      throw Error('The selected Pipeline employee is absent from the enrolled device roster');
    }
    return {employeeId:matches[0].employeeId,primaryLaptopDeviceId:matches[0].deviceId};
  }

  async function platformFor(node: Context['node'], employee: Awaited<ReturnType<typeof selectedEmployee>>): Promise<Platform> {
    if (node.platform === 'darwin' || node.platform === 'win32' || node.platform === 'linux') return node.platform;
    if (!employee) throw Error('Registered native runner required.');
    const inventory = await resolveOwnerPipelineEndpoints(storage(), [getLocalSessionDeviceId(), employee.primaryLaptopDeviceId]);
    const platform = inventory.devices.find(device => device.deviceId === employee.primaryLaptopDeviceId)?.platform.toLowerCase();
    if (platform === 'darwin' || platform === 'macos' || platform === 'mac') return 'darwin';
    if (platform === 'win32' || platform === 'windows' || platform === 'win') return 'win32';
    if (platform === 'linux') return 'linux';
    throw Error('The enrolled Pipeline runner platform is unavailable.');
  }

  async function request(binding: Omit<NativePipelineBinding, 'authorizationId' | 'sourcePipelineId'>, operation: 'authorizations' | 'admissions' | 'cancellations' | 'receipts' | 'logs' | 'cli-acceptance' | 'receipt-ready', body: unknown,
    onSubmit?: () => void): Promise<Record<string, unknown>> {
    const store = storage(), sourceDeviceId = getLocalSessionDeviceId();
    if (binding.scopeKind === 'owner-account') {
      const owner = await resolveOwnerPipelineEndpoints(store, [sourceDeviceId, binding.targetDeviceId]);
      const identity = readManagedDeviceIdentity(store.userDataPath, sourceDeviceId);
      if (binding.sourceDeviceId !== sourceDeviceId || binding.ownerId !== owner.ownerId || binding.actorEmail !== owner.email ||
          createHash('sha256').update(createPublicKey(owner.keys.get(binding.targetDeviceId)!).export({ type: 'spki', format: 'der' })).digest('hex') !== binding.targetKeyFingerprint ||
          identity.keyFingerprint !== binding.sourceKeyFingerprint ||
          createHash('sha256').update(createPublicKey(owner.keys.get(sourceDeviceId)!).export({ type: 'spki', format: 'der' })).digest('hex') !== identity.keyFingerprint)
        throw Error('Native pipeline personal source registration changed');
      const baseUrl = getPublicApiBaseUrl();
      onSubmit?.();
      return signedManagedDeviceRequest({ baseUrl, method: 'POST',
        path: '/remote-access/api/pipelines/native/' + operation, body: body as Record<string, unknown>,
        deviceId: sourceDeviceId, privateKey: identity.privateKey, targetDeviceId: binding.targetDeviceId,
        targetPublicKey: owner.keys.get(binding.targetDeviceId)!, targetEmployeeId: ownerPipelineEmployeeId(binding.targetDeviceId),
        // A busy controller can take tens of seconds to answer. Every pipeline
        // operation is durable or a read the caller can repeat; only the
        // interactive log view keeps a short wait.
        timeoutMs: operation === 'logs' ? 8_000 : 60_000 });
    }
    throw Error('Account-owned native pipeline binding required');
  }

  async function initializeBinding(input: Pick<Context,'pipelineId'|'runId'|'sourceCommit'|'configRevision'|'node'>, platform: Platform): Promise<NativePipelineBinding> {
    const { getDevicePipelineRuntime } = await import('./device-pipeline-runtime');
    const service = getDevicePipelineRuntime(), sourceDeviceId = getLocalSessionDeviceId(), store = storage();
    const [pipeline, run, employee] = await Promise.all([
      service.getPipeline(input.pipelineId), service.getRun(input.pipelineId, input.runId), selectedEmployee(input.node),
    ]);
    const node = run.nodes.find(value => value.key === input.node.key);
    if (run.pipelineId !== pipeline.id || run.sourceCommit !== input.sourceCommit || run.configRevision !== input.configRevision ||
        !node || node.platform !== undefined && node.platform !== platform || node.employeeId !== input.node.employeeId ||
        node.command !== input.node.command || node.shellCommand !== input.node.shellCommand || node.agent !== input.node.agent)
      throw Error('Native pipeline repository selection changed');
    let targetDeviceId = employee?.primaryLaptopDeviceId;
    if (!targetDeviceId) {
      const inventory = await resolveOwnerPipelineEndpoints(store, [sourceDeviceId]);
      const aliases: Record<string, Platform> = { darwin:'darwin', macos:'darwin', mac:'darwin', win32:'win32', windows:'win32', win:'win32', linux:'linux' };
      const candidates = inventory.devices.filter(value => value.deviceId !== sourceDeviceId && aliases[value.platform.toLowerCase()] === platform);
      if (candidates.length !== 1) throw Error(candidates.length ?
        'Multiple native runners match this platform; assign runner.employeeId in the repository Pipeline' :
        'No enrolled account device matches the required native platform');
      targetDeviceId = candidates[0].deviceId;
    }
    if (targetDeviceId === sourceDeviceId) throw Error('Native pipeline destination must be another enrolled device');
    const owner = await resolveOwnerPipelineEndpoints(store, [sourceDeviceId, targetDeviceId]);
    const identity = readManagedDeviceIdentity(store.userDataPath, sourceDeviceId);
    const binding = { sourceDeviceId, sourcePipelineId: pipeline.id, targetDeviceId, platform, nodeKey: node.key,
      scopeKind:'owner-account' as const, ownerId:owner.ownerId, actorEmail:owner.email, sourceKeyFingerprint:identity.keyFingerprint,
      targetKeyFingerprint:createHash('sha256').update(createPublicKey(owner.keys.get(targetDeviceId)!).export({type:'spki',format:'der'})).digest('hex') };
    // The durable owner-selected repository supplies scope. The destination
    // revalidates the signed owner and later fetches the exact frozen source.
    const selection = { sourceDeviceId, sourcePipelineId:pipeline.id, repositoryUrl:pipeline.repositoryUrl,
      branch:pipeline.branch, configPath:pipeline.configPath, scopeKind:'owner-account' as const };
    const grant = await request(binding, 'authorizations', selection);
    if (typeof grant.id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(grant.id) ||
        Object.entries(selection).some(([key,value]) => grant[key] !== value) ||
        ['targetDeviceId','ownerId','actorEmail','sourceKeyFingerprint','targetKeyFingerprint'].some(key => grant[key] !== binding[key as keyof typeof binding]))
      throw Error('Native pipeline automatic binding scope differs');
    return service.setNativeBinding({ ...binding, authorizationId:grant.id });
  }

  /** The runner's own refusal text, without URLs, addresses, long ids or local paths. */
  function admissionRefusalReason(value: unknown): string {
    if (typeof value !== 'string' || !value.trim()) return 'The runner closed the admission without a reason.';
    return value.replace(/https?:\/\/\S+/g, '<url>').replace(/\S+@\S+/g, '<email>')
      .replace(/(?:[A-Za-z]:)?[\\/][^\s'"]+/g, '<path>').replace(/[A-Za-z0-9_-]{32,}/g, '<id>').trim().slice(0, 300);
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
  function boundReference(value: unknown) {
    const reference = value as Reference;
    if (!reference?.binding || reference.binding.authorizationId !== reference.authorizationId)
      throw Error('Native pipeline observation reference unavailable.');
    const binding = reference.binding;
    if (binding.sourcePipelineId !== reference.pipelineId || binding.platform !== reference.platform ||
        binding.nodeKey !== undefined && binding.nodeKey !== reference.nodeKey)
      throw Error('Native pipeline receipt route differs.');
    const admission = parsePipelineNativeAdmission(Object.fromEntries(
      ['authorizationId', 'pipelineId', 'runId', 'nodeKey', 'sourceCommit', 'configRevision', 'kind', 'command',
       'scriptSha256', 'instructionSha256', 'sourceAttemptId'].filter(key => Object.hasOwn(reference, key))
        .map(key => [key, (reference as unknown as Record<string, unknown>)[key]])));
    return { reference, binding, admission };
  }
  async function recoverAdmission(input: Pick<Context, 'pipelineId' | 'runId' | 'sourceCommit' | 'configRevision' | 'admissionKey' | 'node'> & {scriptSha256?:string;instructionSha256?:string;nativeAdmissionBinding?:Context['nativeAdmissionBinding'];receiptReadyId?:string;cancelBeforeStart?:boolean}): Promise<Reference> {
    // A verified receipt-ready event already identifies the bound runner. A
    // read of that receipt must survive changes in employee availability.
    const announcedReceipt = input.cancelBeforeStart ? undefined : input.receiptReadyId;
    const employee = announcedReceipt ? null : await selectedEmployee(input.node);
    const platformSelector = announcedReceipt && !input.node.platform ? undefined : await platformFor(input.node, employee);
    const binding = await resolveBinding({ pipelineId: input.pipelineId, platform: platformSelector, nodeKey: input.node.key });
    // An employee-only node has no declared platform. Only its exact saved
    // node binding can supply the destination platform for this receipt.
    const platform = platformSelector ?? binding?.platform;
    if (!platform || (!platformSelector && binding?.nodeKey !== input.node.key)) throw Error('Original native admission binding unavailable.');
    if (!binding || binding.sourcePipelineId !== input.pipelineId || binding.nodeKey !== undefined && binding.nodeKey !== input.node.key)
      throw Error('Original native admission binding unavailable.');
    assertAdmissionBinding(input.nativeAdmissionBinding,binding);
    if (employee && binding.targetDeviceId !== employee.primaryLaptopDeviceId) throw Error('Original native admission target changed.');
    const selector = { authorizationId: binding.authorizationId, runId: input.runId, nodeKey: input.node.key, sourceAttemptId: input.admissionKey };
    // These hashes come from the origin's durable frozen run, never from
    // destination metadata or whichever source happens to be checked out now.
    const execution = input.node.agent
      ? { kind:'agent', instructionSha256:input.instructionSha256 }
      : { kind:'command', command:input.node.command, scriptSha256:input.scriptSha256 };
    const admission = parsePipelineNativeAdmission({ ...selector, pipelineId:input.pipelineId, sourceCommit:input.sourceCommit, configRevision:input.configRevision, ...execution });
    const receipt = validateReceipt(await request(binding, input.cancelBeforeStart ? 'cancellations' : 'receipts',
      input.cancelBeforeStart ? admission : selector), admission, binding);
    if (announcedReceipt && receipt.id !== announcedReceipt) throw Error('Original native receipt event identity differs');
    return { ...admission, receiptId:receipt.id, platform, binding };
  }
  return {
    tracksSubmission: true,
    async prepare(input: Pick<Context,'pipelineId'|'runId'|'sourceCommit'|'configRevision'|'node'>) {
      const platform = await platformFor(input.node, await selectedEmployee(input.node));
      if (!await resolveBinding({pipelineId:input.pipelineId,platform,nodeKey:input.node.key})) await initializeBinding(input,platform);
    },
    recoverAdmission,
    async publishReceiptReady(grant: import('@aglit-ai/pipeline-app/device-service').NativePipelineAuthorization, event: PipelineNativeReceiptReady) {
      if (grant.id !== event.authorizationId || grant.sourcePipelineId !== event.pipelineId ||
          grant.targetDeviceId !== getLocalSessionDeviceId()) throw Error('Original runner receipt event scope differs');
      const result = await request({
        sourceDeviceId: grant.targetDeviceId, targetDeviceId: grant.sourceDeviceId,
        scopeKind: 'owner-account', ownerId: grant.ownerId, actorEmail: grant.actorEmail,
        sourceKeyFingerprint: grant.targetKeyFingerprint, targetKeyFingerprint: grant.sourceKeyFingerprint,
      }, 'receipt-ready', event);
      return result.accepted === true;
    },
    async readOriginCliAcceptance(input:{authorization:import('@aglit-ai/pipeline-app/device-service').NativePipelineAuthorization;selector:unknown}) {
      const grant=input.authorization,selector=parsePipelineNativeCliAcceptanceRead(input.selector);
      if(grant.scopeKind!=='owner-account')throw Error('Account-owned native pipeline grant required');
      const identity=readManagedDeviceIdentity(storage().userDataPath,getLocalSessionDeviceId());
      if(grant.targetDeviceId!==getLocalSessionDeviceId()||selector.authorizationId!==grant.id||selector.pipelineId!==grant.sourcePipelineId)
        throw Error('Original native acceptance grant changed');
      return request({sourceDeviceId:grant.targetDeviceId,
        targetDeviceId:grant.sourceDeviceId,sourceKeyFingerprint:identity.keyFingerprint,actorEmail:grant.actorEmail,
        scopeKind:'owner-account' as const,ownerId:grant.ownerId,targetKeyFingerprint:grant.sourceKeyFingerprint},'cli-acceptance',selector).catch(error => {
        // Only the original acceptance read may be repeated on an unavailable reply.
        if (error?.managedDeviceRequestNotDelivered === true || error?.pipelineControllerRequestNotSent === true || error?.status === 503)
          throw Object.assign(Error('Waiting for the original pipeline acceptance read'), { pipelineOriginReadDeferred: true });
        throw error;
      });
    },
    async requiresRemote(input:{pipelineId:string;node:Context['node'];destinationOnly?:boolean}) {
      if (input.destinationOnly) {
        if (!input.node.employeeId) throw Error('Explicit registered pipeline employee required');
        const installed = await readInstalledDeviceEmployee(storage(), getLocalSessionDeviceId());
        return installed?.employeeId !== input.node.employeeId;
      }
      const employee=await selectedEmployee(input.node);
      const binding = input.node.platform && ['darwin','win32','linux'].includes(input.node.platform)
        ? await resolveBinding({ pipelineId: input.pipelineId, platform: input.node.platform as Platform, nodeKey: input.node.key }) : null;
      if (binding && (binding.sourcePipelineId !== input.pipelineId || binding.nodeKey !== undefined && binding.nodeKey !== input.node.key))
        throw Error('Native pipeline node binding differs');
      return employee ? employee.primaryLaptopDeviceId !== getLocalSessionDeviceId() : Boolean(binding);
    },
    async start(input: Context): Promise<Reference> {
      let submitted = false;
      try {
      if (!input.node.command && !input.node.agent) throw Error('Native pipeline command or workflow required.');
      const employee = await selectedEmployee(input.node);
      const platform = await platformFor(input.node, employee);
      // Reconfirm the runner's grant before every new attempt. A reinstalled
      // runner loses its saved authorization, and the idempotent grant request
      // returns the runner's current one, so a stale binding self-heals.
      const binding = await initializeBinding(input, platform);
      if (!binding || binding.sourcePipelineId !== input.pipelineId || binding.nodeKey !== undefined && binding.nodeKey !== input.node.key)
        throw Error('Automatic native runner binding could not be confirmed');
      assertAdmissionBinding(input.nativeAdmissionBinding,binding);
      if(employee&&(binding.targetDeviceId!==employee.primaryLaptopDeviceId))
        throw Error('Installed native authorization does not match the selected employee original laptop');
      const packagePath = path.relative(input.buildDirectory, input.cwd).split(path.sep).join('/');
      if (packagePath && packagePath.split('/').some(part => !/^[A-Za-z0-9._-]+$/.test(part) || part === '..' || part === '.'))
        throw Error('Native pipeline package source binding is invalid.');
      if (!/^[a-f0-9]{40}$/.test(input.sourceCommit)) throw Error('Native pipeline source commit is invalid.');
      let execution: Record<string, string>;
      if (input.node.agent) {
        execution = { kind: 'agent', instructionSha256: createHash('sha256').update(input.node.agent).digest('hex') };
      } else if (input.node.shellCommand) {
        execution = { kind: 'command', command: input.node.command!, scriptSha256: createHash('sha256').update(input.node.shellCommand).digest('hex') };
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
      // Source roster or identity validation can fail before the destination sees any work.
      const receipt = validateReceipt(await request(binding, 'admissions', admission, () => {
        input.beforeSubmit?.();
        submitted = true;
      }), admission, binding);
      return { ...admission, receiptId: receipt.id, platform, binding };
      } catch (error) {
        if (!submitted && error instanceof Error) Object.assign(error, { pipelineAdmissionNotStarted: true });
        throw error;
      }
    },
    async cancel(value: unknown) {
      const { reference, binding, admission } = boundReference(value);
      const receipt = validateReceipt(await request(binding, 'cancellations', admission), admission, binding);
      if (receipt.id !== reference.receiptId) throw Error('Native pipeline receipt identity changed.');
      // A task reference only confirms admission. Keep sending cancellation to
      // the original workflow owner until it reports a terminal closure.
      return receipt.kind === 'command' || receipt.closureConfirmed === true;
    },
    async poll(value: unknown) {
      const { reference, binding: current, admission } = boundReference(value);
      const selector = { authorizationId: reference.authorizationId, receiptId: reference.receiptId };
      const receipt = validateReceipt(await request(current, 'receipts', selector), admission, current);
      if (receipt.id !== reference.receiptId) throw Error('Native pipeline receipt identity changed.');
      const terminal = receipt.status === 'succeeded' || receipt.status === 'failed';
      const unstartedFailure = receipt.status === 'failed' && receipt.executionStarted === false;
      if (unstartedFailure && receipt.closureConfirmed === true) console.error('[NativePipeline] Runner refused admission before execution', {
        runId: reference.runId, nodeKey: reference.nodeKey, receiptId: receipt.id,
        reason: admissionRefusalReason(receipt.reason) });
      // Native supervision can confirm a failed command closed after a signal
      // without a numeric exit code. Successful commands still require exit 0.
      const closedExecution = receipt.kind === 'agent' ? Boolean(receipt.task?.taskId && receipt.task?.runId) :
        Number.isInteger(receipt.exitCode) || receipt.status === 'failed' && receipt.exitCode === undefined;
      const closed = receipt.closureConfirmed === true && (unstartedFailure || closedExecution) &&
        typeof receipt.completedAt === 'string' && Number.isFinite(Date.parse(receipt.completedAt));
      if (closed && receipt.kind === 'command' && (receipt.status === 'succeeded' && receipt.exitCode !== 0 || receipt.status === 'failed' && receipt.exitCode === 0))
        throw Error('Native pipeline terminal receipt contradicts its actual exit outcome.');
      if(receipt.result!==undefined&&(typeof receipt.result?.message!=='string'||receipt.result.message.length>49152||
          typeof receipt.result.truncated!=='boolean'||Object.keys(receipt.result).some(key=>!['message','truncated'].includes(key))))
        throw Error('Native pipeline return message could not be confirmed.');
      const waiting = receipt.status === 'waiting' && receipt.executionStarted === true &&
        receipt.exitCode === 0 && closed && Boolean(receipt.result);
      // Keep admission distinct from an executed step waiting on its result.
      const awaitingRunner = receipt.kind === 'command' && receipt.status === 'waiting' && receipt.executionStarted === false;
      const status = awaitingRunner ? 'waiting' : receipt.status === 'interrupted' ? 'interrupted' :
        (terminal && closed) || waiting ? receipt.status : 'running';
      let logSnapshot;
      try {
        const rawLog = await request(current, 'logs', selector);
        if (typeof rawLog.available !== 'boolean' || typeof rawLog.complete !== 'boolean' ||
            typeof rawLog.truncated !== 'boolean' || !Array.isArray(rawLog.chunks) || rawLog.chunks.length > 256 ||
            rawLog.chunks.some(chunk => !chunk || typeof chunk !== 'object' || !Number.isSafeInteger(chunk.sequence) ||
              chunk.sequence < 1 || !['stdout','stderr'].includes(chunk.stream) || typeof chunk.text !== 'string' || chunk.text.length > 4096))
          throw Error('Native pipeline log observation could not be confirmed.');
        logSnapshot = { available: rawLog.available, complete: rawLog.complete, truncated: rawLog.truncated,
          chunks: rawLog.chunks as {sequence:number;stream:'stdout'|'stderr';text:string}[] };
      } catch (error) {
        // A slow log read cannot invalidate a signed, identity-checked Windows
        // Desktop heartbeat. Keep the previous snapshot. Only the receipt can
        // establish execution, exit status or closure.
        const runningDesktop = receipt.kind === 'command' && reference.platform === 'win32' &&
          reference.nodeKey.startsWith('windows/desktop-cli-') && receipt.status === 'running' &&
          receipt.executionStarted === true && receipt.closureConfirmed !== true;
        if (!runningDesktop && (!closed || (!terminal && !waiting))) throw error;
      }
      return { status, closureConfirmed: closed,
        ...((terminal || waiting || receipt.status === 'interrupted') && closed && receipt.result ? {result:receipt.result} : {}),
        // A running command must say it began, or latest-wins treats it as still queued.
        ...(waiting || receipt.executionStarted === true ? { executionStarted: true } : {}),
        ...(awaitingRunner ? { executionStarted: false, reason: typeof receipt.reason === 'string' && receipt.reason.trim()
          ? admissionRefusalReason(receipt.reason) : 'waiting for admission' } : {}),
        ...(closed && unstartedFailure && receipt.kind === 'command' &&
          receipt.reason === 'Source attempt cancelled before native preparation' ? {unstartedAdmissionFenced: true} : {}),
        ...(closed && unstartedFailure && receipt.kind === 'command' && receipt.exitCode === undefined &&
          !receipt.task && !receipt.result && receipt.reason === 'Waiting for the enrolled Pipeline owner inventory'
          ? { inventoryUnavailableBeforeExecution: true } : {}),
        ...(unstartedFailure ? { error: 'Native destination admission failed before execution.',
          admissionRefusal: admissionRefusalReason(receipt.reason) } : {}),
        ...(closed && receipt.kind === 'command' && Number.isInteger(receipt.exitCode) ? { exitCode: receipt.exitCode } : {}),
        ...(receipt.task ? { task: receipt.task } : {}),
        ...(closed && receipt.completedAt ? { completedAt: receipt.completedAt } : {}),
        ...(logSnapshot ? {logSnapshot} : {}),
      };
    },
  };
}
