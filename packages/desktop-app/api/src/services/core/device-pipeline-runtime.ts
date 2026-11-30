import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { PathManager } from '../../utils/path-manager';
import type { createDevicePipelineService } from '@aglit-ai/pipeline-app/device-service';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { container } from 'tsyringe';
import { FileStorageManager } from './file-storage-manager';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { createDevicePipelineAgentAdapter } from './device-pipeline-agent-adapter';
import { createNativePipelineExecutionAdapter } from './native-pipeline-execution-adapter';
import { NativePipelineOwnerInventoryUnavailable } from './native-pipeline-owner-scope';
import { revalidateNativePipelineAuthorization } from '../../middleware/native-pipeline-channel-auth';

import { ensureLocalPipelineExecution, readLocalPipelineExecution } from '@aglit-ai/pipeline-app/local-execution';
import { createControllerSupervisor } from '@aglit-ai/pipeline-app/controller-supervisor';
import { createAutomaticControllerAdoption, type InstalledControllerUpdater } from '@aglit-ai/pipeline-app/controller-adoption';
import { getInstalledControllerCandidate, holdControllerGenerationFiles, getDevelopmentControllerCandidate, holdDevelopmentControllerGenerationFiles } from './pipeline-controller-installed';

type Service = ReturnType<typeof createDevicePipelineService>;
type PipelineOptions = NonNullable<Parameters<typeof createDevicePipelineService>[0]>;
const localNodeEnvironment: NonNullable<PipelineOptions['nodeEnvironment']> = ({ pipeline, run, node }) =>
  readLocalPipelineExecution({ repositoryUrl: pipeline.repositoryUrl, packagePath: node.packageSource ?? run.packagePath,
    branch: node.branch, sourceCommit: run.sourceCommit })?.nativeEnvironment ?? {};
type HostProtocol = NonNullable<NonNullable<Parameters<typeof createDevicePipelineService>[0]>['hostProtocol']>;
let hostProtocol: HostProtocol | undefined;
let installedRuntimeUpdater: InstalledControllerUpdater | undefined;
async function qualifyNewAdmission(): Promise<{allowed:boolean;reason?:string}> {
  try {
    if (await installedRuntimeUpdater?.qualify() === 'serving') return { allowed: true };
  } catch { /* Unknown parent custody grants no new execution. */ }
  return { allowed: false, reason: 'Waiting for current native pipeline parent qualification' };
}
let controller: ReturnType<typeof createControllerSupervisor> | undefined;
let controllerAdoption: ReturnType<typeof createAutomaticControllerAdoption> | undefined;
let nativeRetirementRequirement: 'required' | 'not-required' | undefined;
type PromotionAttempt = Parameters<ReturnType<typeof createControllerSupervisor>['prepareInstalledPromotion']>[1];
/** Main composition records the same profile policy used for runtime startup. */
export function configureDevicePipelineNativeRetirement(required: boolean): void {
  if (typeof required !== 'boolean') throw new Error('Explicit pipeline native retirement policy required');
  if (!required && (runtime || controller || startRetry || closing))
    throw new Error('Existing pipeline lifecycle prevents non-pipeline retirement policy');
  const next = required ? 'required' : 'not-required';
  if (nativeRetirementRequirement && nativeRetirementRequirement !== next)
    throw new Error('Pipeline native retirement policy changed');
  nativeRetirementRequirement = next;
}
/** Null means explicitly configured non-pipeline profile, never unknown startup. */
export async function prepareDevicePipelineNativeRetirement(updateKey?: string, attempt?: PromotionAttempt): Promise<{ resume: () => Promise<void> } | null> {
  if (nativeRetirementRequirement === 'not-required' && !runtime && !controller && !startRetry && !closing) return null;
  if (nativeRetirementRequirement !== 'required') throw new Error('Pipeline native retirement policy unavailable');
  if (!runtime || stopped || closing || !controller) throw new Error('Installed pipeline controller is unavailable');
  return controller.prepareInstalledPromotion(updateKey, attempt);
}


/** Native main binds the existing signed updater, before the API starts. */
export function configureDevicePipelineInstalledRuntimeUpdater(updater: InstalledControllerUpdater): void {
  if (runtime || closing || installedRuntimeUpdater) throw new Error('Pipeline updater must be configured once before runtime startup');
  installedRuntimeUpdater = updater;
}

/** The native updater calls this before admitting an installed parent change.
 * Actual serving-parent qualification is enforced by that updater on resume.
 */
// Explicit: the one-argument overload always returns a receipt, and an inferred
// type here cannot be named portably.
type InstalledPromotionHandoff = Awaited<ReturnType<ReturnType<typeof createControllerSupervisor>['prepareInstalledPromotion']>>;
export async function prepareDevicePipelineInstalledPromotion(updateKey?: string): Promise<InstalledPromotionHandoff & { receipt: NonNullable<InstalledPromotionHandoff['receipt']> }> {
  if (!runtime || stopped || closing || !controller) throw new Error('Installed pipeline controller is unavailable');
  return controller.prepareInstalledPromotion(updateKey);
}
/** Native composition injects the canonical shared contract before API startup. */
export function configureDevicePipelineHostProtocol(protocol: HostProtocol): void {
  if (runtime || closing) throw new Error('Pipeline host protocol must be configured before runtime startup');
  hostProtocol = protocol;
}
let runtime: Service | undefined;
let closing: Promise<void> | undefined;
let stopped = false;
let startRetry: ReturnType<typeof setTimeout> | undefined;
/** Source development has its own real scheduler and durable store. It never
 * adopts the installed controller, release ownership or cross-device grants. */
let sourceDevelopmentRuntime = false;
let developmentMetadata: { close(): Promise<void> } | undefined;
function sourceDevelopmentProfile(): string | null {
  if (!process.env.AGLIT_DEV_COMPUTER_USE_ROOT) return null;
  const { app } = require('electron') as typeof import('electron');
  if (!app || app.isPackaged || process.env.NODE_ENV !== 'development')
    throw new Error('Source Pipeline runtime requires the native development app');
  const receipt = require('../../../../shared/computer-use-development.cjs').readComputerUseDevelopment();
  const storage = container.resolve<FileStorageManager>('StorageManager');
  if (!receipt || fs.realpathSync(storage.userDataPath) !== receipt.profile ||
      fs.realpathSync(process.execPath) !== receipt.executable ||
      crypto.createHash('sha256').update(fs.readFileSync(receipt.executable)).digest('hex') !== receipt.sha256)
    throw new Error('Source Pipeline runtime differs from its development profile');
  return receipt.profile;
}

/** Only the automatically created migration hold is obsolete. User holds,
 * saved gates, admitted commands and historical records keep their authority. */
async function retireLegacyAdmissionHolds(service: Service): Promise<void> {
  for (const repository of (await service.listRepositories()).repositories) {
    if (repository.admissionHold === 'Waiting for verified adoption of original queues, gates and history')
      await service.setAdmissionHold(repository.id, null);
  }
}

/** The API runtime, rather than a viewer request, owns one durable scheduler.
 * Registered specs and source changes drive normal build/deploy admission.
 */
export function getDevicePipelineRuntime(): Service {
  if (nativeRetirementRequirement === 'not-required') throw new Error('Pipeline runtime is not configured for this profile');
  if (closing || stopped) throw new Error('Pipeline runtime is shutting down');
  if (runtime) return runtime;
  let agent: ReturnType<typeof createDevicePipelineAgentAdapter> | undefined;
  const agentRuntime = () => agent ??= createDevicePipelineAgentAdapter();
  const developmentProfile = sourceDevelopmentProfile();
  if (developmentProfile) {
    // Native custody checks and source preparation may block for seconds on
    // Windows. Keep them in the existing scheduler worker, never Electron's
    // event loop that also serves stream signaling, auth and desktop input.
    const stateRoot = path.join(developmentProfile, 'pipelines');
    const onError = (error: unknown) => console.warn('[Pipelines development] Controller is waiting; existing work is preserved.', error);
    const metadata = process.platform === 'win32' ? require('../../../../shared/pipeline-development-metadata.cjs').createDevelopmentControllerMetadata({
      profile: developmentProfile, selectionFile: path.join(stateRoot, 'controller-selection.json'),
    }) : undefined;
    developmentMetadata = metadata;
    controller = createControllerSupervisor({
      nativeMetadata: metadata,
      stateRoot,
      workerExecPath: PathManager.getNodeExecutablePath(),
      selectionFile: path.join(stateRoot, 'controller-selection.json'),
      holdGenerationFiles: holdDevelopmentControllerGenerationFiles,
      onError,
      options: {
        localSdkControlPath: path.join(developmentProfile, 'ipc/sdk-ipc.json'),
        nodeEnvironment: localNodeEnvironment,
        admissionPolicy: () => ({ allowed: sourceDevelopmentProfile() === developmentProfile }),
        externalAdmissionPolicy: () => ({ allowed: false, reason: 'Source development cannot admit cross-device execution' }),
        executionAdapter: {
          requiresRemote: async ({node}) => {
            if (sourceDevelopmentProfile() !== developmentProfile)
              throw Error('Original source development profile changed');
            const owner = await agentRuntime().getRepairScope();
            if (node.employeeId && node.employeeId !== owner.employeeId ||
                node.platform && node.platform !== process.platform)
              throw Error('Source development supports only its original local employee and platform');
            return false;
          },
          start: async () => { throw Error('Source development cannot dispatch cross-device execution'); },
          poll: async () => { throw Error('Source development cannot observe cross-device execution'); },
        },
        agentAdapter: {
          tracksSubmission: true,
          getRepairScope: () => agentRuntime().getRepairScope(),
          getStepNotificationScope: () => agentRuntime().getStepNotificationScope(),
          notifyStepCompleted: input => agentRuntime().notifyStepCompleted(input),
          start: input => agentRuntime().start(input),
          recoverAdmission: input => agentRuntime().recoverAdmission(input),
          cancelAdmittedWorkflow: input => agentRuntime().cancelAdmittedWorkflow(input),
          cancelUnstartedAdmission: input => agentRuntime().cancelUnstartedAdmission(input),
          readUnstartedAdmissionFence: input => agentRuntime().readUnstartedAdmissionFence(input),
          poll: reference => agentRuntime().poll(reference),
          notifyRepair: input => agentRuntime().notifyRepair(input),
        },
        onError,
      },
    });
    controllerAdoption = createAutomaticControllerAdoption({
      supervisor: controller,
      initialCandidate: getDevelopmentControllerCandidate,
      onError,
    });
    runtime = controller.service;
    sourceDevelopmentRuntime = true;
    return runtime;
  }
  // Preserve the original Computer Use queue. Other app profiles own their
  // own queue; Staging must never claim the production worker's SQLite lease.
  const storage = container.resolve<FileStorageManager>('StorageManager');
  const scoped = require('../../../../shared/desktop-environment.cjs').packagedDescriptor();
  const stateRoot = process.argv.includes('--computer-use') && !scoped
    ? path.join(os.homedir(), '.aglit-ai', 'pipelines', 'device')
    : path.join(storage.userDataPath, 'pipelines');
  // Keep the cause: a controller that never activates (no worker log, every
  // protected call 'unavailable during verified handoff') is otherwise undiagnosable.
  const onError = (error?: unknown) => console.error('[Pipelines] Durable controller is waiting; existing work is preserved.',
    error instanceof Error ? error.message.slice(0, 500) : error === undefined ? '' : String(error).slice(0, 500));
  // The Staging profile runs Aglit's Pipelines, so it owns this device's execution
  // configuration and writes it when missing. Other profiles only read it.
  const ownsExecutionConfiguration = scoped?.environment === 'staging';
  const localExecution = async (input: Parameters<typeof readLocalPipelineExecution>[0]) => {
    if (ownsExecutionConfiguration) await ensureLocalPipelineExecution({ repositoryUrl: input.repositoryUrl, stateDirectory: stateRoot });
    return readLocalPipelineExecution(input);
  };
  controller = createControllerSupervisor({
    stateRoot,
    workerExecPath: PathManager.getNodeExecutablePath(),
    selectionFile: path.join(stateRoot, 'controller-selection.json'),
    holdGenerationFiles: holdControllerGenerationFiles,
    onError,
    options: {
    localSdkControlPath: path.join(PathManager.getUserDataPath(), 'ipc/sdk-ipc.json'),
    hostProtocol,
    admissionPolicy: qualifyNewAdmission,
    commandContext: async ({ pipeline, run, node }) => (await localExecution({
      repositoryUrl: pipeline.repositoryUrl, packagePath: node.packageSource ?? run.packagePath,
      branch: node.branch, sourceCommit: run.sourceCommit,
    }))?.commandContext ?? null,
    executionAdapter: createNativePipelineExecutionAdapter(),
    externalAdmissionPolicy: async context => {
      const before = await qualifyNewAdmission();
      if (!before.allowed) return before;
      try {
        await revalidateNativePipelineAuthorization(context.authorization);
      } catch (error) {
        const current = await qualifyNewAdmission();
        if (!current.allowed) return current;
        if (error instanceof NativePipelineOwnerInventoryUnavailable) {
          return { allowed: false, reason: error.message };
        }
        throw error;
      }
      const qualification = await qualifyNewAdmission();
      if (!qualification.allowed) return qualification;
      let local: Awaited<ReturnType<typeof localExecution>>;
      try {
        local = await localExecution({ repositoryUrl: context.authorization.repositoryUrl,
          packagePath: context.packagePath, branch: context.node.branch, sourceCommit: context.request.sourceCommit });
      } catch (error) {
        // Say why this runner cannot take the step instead of failing inside the package build.
        return { allowed: false, reason: 'This runner cannot set up Pipeline execution: ' + (error instanceof Error ? error.message : String(error)) };
      }
      return { allowed: true, ...local, close: () => {}, revalidate: async () => {
        const grant = await runtime!.getNativeAuthorization(context.authorization.id);
        await revalidateNativePipelineAuthorization(grant);
        return (await qualifyNewAdmission()).allowed;
      }};
    },
    nodeEnvironment: async ({ pipeline, run, node }) => (await localExecution({ repositoryUrl: pipeline.repositoryUrl,
      packagePath: node.packageSource ?? run.packagePath, branch: node.branch, sourceCommit: run.sourceCommit }))?.nativeEnvironment ?? {},
    getLocalDeviceId: getLocalSessionDeviceId,
    agentAdapter: {
      tracksSubmission: true,
      getRepairScope: () => agentRuntime().getRepairScope(),
      getStepNotificationScope: () => agentRuntime().getStepNotificationScope(),
      notifyStepCompleted: input => agentRuntime().notifyStepCompleted(input),
      start: input => agentRuntime().start(input),
      recoverAdmission: input => agentRuntime().recoverAdmission(input),
      cancelAdmittedWorkflow: input => agentRuntime().cancelAdmittedWorkflow(input),
      cancelUnstartedAdmission: input => agentRuntime().cancelUnstartedAdmission(input),
      readUnstartedAdmissionFence: input => agentRuntime().readUnstartedAdmissionFence(input),
      poll: reference => agentRuntime().poll(reference),
      notifyRepair: input => agentRuntime().notifyRepair(input),
    },
    onError,
    },
  });
  runtime = controller.service;
  // Controllers follow the verified installed Desktop. A master revision never
  // creates another controller source checkout, dependency tree or build cache.
  controllerAdoption = createAutomaticControllerAdoption({
    supervisor: controller,
    initialCandidate: () => getInstalledControllerCandidate(controller?.hasActiveCustodyFor),
    installedRuntime: installedRuntimeUpdater,
    onError,
  });
  return runtime;
}

export function startDevicePipelineRuntime(): void {
  if (nativeRetirementRequirement === 'not-required') return;
  if (closing || startRetry) return;
  stopped = false;
  // Dev swarm automations a project owner turned on for this computer (Setup tab).
  void import('../provider/dev-swarm-setup').then(module => module.startDevSwarmAutomation()).catch(() => undefined);
  try {
    const service = getDevicePipelineRuntime();
    service.start();
    controllerAdoption?.start();
    if (sourceDevelopmentRuntime) return;
    void controllerAdoption!.tick().then(() => retireLegacyAdmissionHolds(service)).catch(error => {
      console.error('[Pipelines] Unable to retire automatic migration hold', error);
      if (!stopped && !closing && !startRetry) {
        startRetry = setTimeout(() => { startRetry = undefined; startDevicePipelineRuntime(); }, 5000);
        startRetry.unref();
      }
    });
  } catch {
    // A previous API generation may still hold the durable scheduler lease.
    // Its pipeline ownership must not prevent the rest of the API from starting.
    startRetry = setTimeout(() => {
      startRetry = undefined;
      startDevicePipelineRuntime();
    }, 5000);
    startRetry.unref();
  }
}


/** Passive metadata only: never start/drain a controller or transfer custody. */
export async function readDevicePipelineRepairActivity(): Promise<
  { available: true; activeLocalReferences: number; activeExternalReceipts: number } |
  { available: false; reason: string }
> {
  const service = runtime, owner = controller;
  if (!service || !owner || closing || stopped || !owner.inspect().ready)
    return { available: false, reason: 'pipeline-runtime-unavailable' };
  try {
    const external = path.join(path.dirname(owner.selectionFile), 'external');
    const readExternal = () => {
      const file = path.join(external, 'index.json');
      let st: fs.Stats;
      try { st = fs.lstatSync(file); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        try { fs.lstatSync(external); } catch (missing) {
          if ((missing as NodeJS.ErrnoException).code === 'ENOENT') return { count: 0, bytes: '' };
          throw missing;
        }
        throw new Error('External activity index unavailable');
      }
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 2 * 1024 ** 2 ||
          process.platform !== 'win32' && (st.uid !== process.getuid?.() || (st.mode & 0o077)) ||
          (process.platform === 'win32' ? fs.realpathSync(file).toLowerCase() !== path.resolve(file).toLowerCase() : fs.realpathSync(file) !== path.resolve(file)))
        throw new Error('Original external activity index required');
      const bytes = fs.readFileSync(file, 'utf8'), index = JSON.parse(bytes);
      if (index.version !== 1 || !Array.isArray(index.active) || index.active.length > 256 ||
          index.active.some((id: unknown) => typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)))
        throw new Error('External activity index incomplete');
      return { count: index.active.length, bytes };
    };
    const revision = await service.getControllerStateRevision(), externalBefore = readExternal();
    const { pipelines } = await service.listPipelines();
    if (pipelines.length > 64) throw new Error('Pipeline activity bound exceeded');
    let activeLocalReferences = 0, runCount = 0, attemptCount = 0;
    for (const entry of pipelines) {
      const pipeline = entry as typeof entry & { retainedRunIds?: string[]; openRunIds?: string[]; preparationHold?: unknown };
      if (pipeline.preparationHold) activeLocalReferences++;
      if (pipeline.retainedRunIds !== undefined && !Array.isArray(pipeline.retainedRunIds))
        throw new Error('Retained activity unavailable');
      for (const id of new Set([...(pipeline.retainedRunIds ?? []), ...(Array.isArray(pipeline.openRunIds) ? pipeline.openRunIds : pipeline.activeRunId ? [pipeline.activeRunId] : [])])) {
        if (++runCount > 64) throw new Error('Pipeline activity bound exceeded');
        const run = await service.getRun(pipeline.id, id);
        if (!Array.isArray(run.commands) || run.commands.length > 128) throw new Error('Pipeline activity incomplete');
        for (const item of run.commands) {
          const command = item as typeof item & { repair?: { phase?: string } };
          if (command.repair && !['admitting','running','interrupted','blocked','failed','repaired','source-change'].includes(command.repair.phase ?? ''))
            throw new Error('Pipeline repair activity unknown');
          if (command.repair && ['admitting','running','interrupted'].includes(command.repair.phase ?? ''))
            activeLocalReferences++;
          if (command.resourceBlockage && ['admitting','running','interrupted'].includes(command.resourceBlockage.phase))
            activeLocalReferences++;
          if (!Array.isArray(command.attempts)) throw new Error('Pipeline attempt activity incomplete');
          for (const attempt of command.attempts) {
            if (++attemptCount > 4096) throw new Error('Pipeline activity bound exceeded');
            if (attempt.closureConfirmed !== true && ['running','interrupted'].includes(attempt.status))
              activeLocalReferences++;
          }
        }
      }
    }
    if (runtime !== service || controller !== owner || closing || stopped || !owner.inspect().ready ||
        (await service.getControllerStateRevision()).stateSha256 !== revision.stateSha256 ||
        readExternal().bytes !== externalBefore.bytes) throw new Error('Pipeline activity changed during observation');
    return { available: true, activeLocalReferences, activeExternalReceipts: externalBefore.count };
  } catch { return { available: false, reason: 'pipeline-activity-unavailable' }; }
}

/** Reads may arrive on the same request that lazily starts the controller.
 * Other lifecycle phases remain subject to the original facade's custody guards. */
export async function waitForDevicePipelineStartup(): Promise<void> {
  const deadline = performance.now() + 5000;
  while (!closing && !stopped) {
    const status = controller?.inspect();
    if (status && (status.ready || !['idle', 'activating'].includes(status.phase))) return;
    if (performance.now() >= deadline) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw Object.assign(new Error('Pipeline controller is unavailable'), { code: 'PIPELINE_STARTING' });
}

/** Called by controlled runtime shutdown; native commands retain their own supervisors. */
export async function closeDevicePipelineRuntime(): Promise<void> {
  if (closing) return closing;
  stopped = true;
  void import('../provider/dev-swarm-setup').then(module => module.stopDevSwarmAutomation()).catch(() => undefined);
  clearTimeout(startRetry);
  startRetry = undefined;
  const service = runtime;
  closing = (async () => {
    await controllerAdoption?.close();
    if (service) await service.close();
    await developmentMetadata?.close();
    developmentMetadata = undefined;
    // A failed close retains the singleton and its real parent custody. It is
    // never evidence that the worker, native handles or SQL owner have closed.
    runtime = undefined;
    sourceDevelopmentRuntime = false;
    controller = undefined;
    controllerAdoption = undefined;
  })();
  try { await closing; } finally { closing = undefined; }
}
