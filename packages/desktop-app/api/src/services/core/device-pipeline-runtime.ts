import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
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
import type { createControllerSupervisor, ControllerCandidate } from '@aglit-ai/pipeline-app/controller-supervisor';
import type { InstalledControllerUpdater } from '@aglit-ai/pipeline-app/controller-adoption';
import { getDesktopDevControllerSource, getInstalledControllerCandidate, getDevelopmentControllerCandidate, readInstalledControllerDescriptor } from './pipeline-controller-installed';

type Service = ReturnType<typeof createDevicePipelineService>;
type PipelineOptions = NonNullable<Parameters<typeof createDevicePipelineService>[0]>;
const localNodeEnvironment: NonNullable<PipelineOptions['nodeEnvironment']> = ({ pipeline, run, node }) =>
  readLocalPipelineExecution({ repositoryUrl: pipeline.repositoryUrl, packagePath: node.packageSource ?? run.packagePath,
    branch: node.branch, sourceCommit: run.sourceCommit })?.nativeEnvironment ?? {};
type HostProtocol = NonNullable<NonNullable<Parameters<typeof createDevicePipelineService>[0]>['hostProtocol']>;
let installedRuntimeUpdater: InstalledControllerUpdater | undefined;
async function qualifyNewAdmission(): Promise<{allowed:boolean;reason?:string}> {
  try {
    if (await installedRuntimeUpdater?.qualify() === 'serving') return { allowed: true };
  } catch { /* Unknown parent custody grants no new execution. */ }
  return { allowed: false, reason: 'Waiting for current native pipeline parent qualification' };
}
type ResidentStatus = ReturnType<ReturnType<typeof createControllerSupervisor>['inspect']>;
type ResidentClient = { service: Service; inspect(): ResidentStatus; tick(): Promise<void>; close(): void };
const { createResidentControllerClient } = require('../../../../../pipeline-app/src/pipeline-controller-host.cjs') as {
  createResidentControllerClient(input: {
    stateRoot: string;
    options: PipelineOptions & { revalidateExternalAdmission?: (authorizationId: string) => Promise<boolean> };
    getCandidate(): Promise<ControllerCandidate>;
    readInstalledDescriptor?(): ControllerCandidate;
    launch(candidate: ControllerCandidate): Promise<void>;
    onError(error: unknown): void;
    qualifyAttachment?(): Promise<boolean>;
  }): ResidentClient;
};
let residentController: (ResidentClient & { selectionFile: string }) | undefined;
let nativeRetirementRequirement: 'required' | 'not-required' | undefined;
type PromotionAttempt = Parameters<ReturnType<typeof createControllerSupervisor>['prepareInstalledPromotion']>[1];
/** Main composition records the same profile policy used for runtime startup. */
export function configureDevicePipelineNativeRetirement(required: boolean): void {
  if (typeof required !== 'boolean') throw new Error('Explicit pipeline native retirement policy required');
  if (!required && (runtime || residentController || startRetry || closing))
    throw new Error('Existing pipeline lifecycle prevents non-pipeline retirement policy');
  const next = required ? 'required' : 'not-required';
  if (nativeRetirementRequirement && nativeRetirementRequirement !== next)
    throw new Error('Pipeline native retirement policy changed');
  nativeRetirementRequirement = next;
}
export async function prepareDevicePipelineNativeRetirement(_updateKey?: string, _attempt?: PromotionAttempt): Promise<{ resume: () => Promise<void> } | null> {
  if (nativeRetirementRequirement === 'not-required' && !runtime && !residentController && !startRetry && !closing) return null;
  if (nativeRetirementRequirement !== 'required') throw new Error('Pipeline native retirement policy unavailable');
  if (!installedRuntimeUpdater) throw new Error('Installed pipeline parent qualification is unavailable');
  return null;
}


/** Native main binds the existing signed updater, before the API starts. */
export function configureDevicePipelineInstalledRuntimeUpdater(updater: InstalledControllerUpdater): void {
  if (runtime || closing || installedRuntimeUpdater) throw new Error('Pipeline updater must be configured once before runtime startup');
  installedRuntimeUpdater = updater;
}

export async function prepareDevicePipelineInstalledPromotion(_updateKey?: string): Promise<undefined> {
  if (!installedRuntimeUpdater) throw new Error('Installed pipeline parent qualification is unavailable');
  return undefined;
}
/** Native composition injects the canonical shared contract before API startup. */
export function configureDevicePipelineHostProtocol(protocol: HostProtocol): void {
  if (runtime || closing) throw new Error('Pipeline host protocol must be configured before runtime startup');
  if ([protocol.parseInput, protocol.parseOwner, protocol.parseObservation].some(parse => typeof parse !== 'function'))
    throw new Error('Canonical host Pipeline protocol is unavailable');
}
let runtime: Service | undefined;
let closing: Promise<void> | undefined;
let stopped = false;
let startRetry: ReturnType<typeof setTimeout> | undefined;
/** Start-up attempts that failed in a row. This retry asked the controller to adopt every five
 * seconds for as long as it could not: on a controller whose worker waits for running steps before
 * a handoff, each attempt opened and cancelled a drain and asked about every owner (Mike,
 * 2026-12-22, all day). Five seconds for the first six failures, then double up to one minute. */
let startFailures = 0;
function scheduleStartRetry(): void {
  startFailures++;
  const delay = Math.min(60_000, 5000 * 2 ** Math.max(0, startFailures - 6));
  startRetry = setTimeout(() => { startRetry = undefined; startDevicePipelineRuntime(); }, delay);
  startRetry.unref();
}
/** Source development has its own real scheduler and durable store. It never
 * adopts the installed controller, release ownership or cross-device grants. */
let sourceDevelopmentRuntime = false;
const startupFailures = new Map<string, string>();
let lastStartupFailure: { detail: string; at: number } | undefined;
/** Why the controller on this computer last failed to start, while that is recent.
 * Retries wait up to five minutes, so an older reason describes no current attempt. */
export function recentDevicePipelineStartupFailure(): string | undefined {
  return lastStartupFailure && Date.now() - lastStartupFailure.at < 10 * 60_000 ? lastStartupFailure.detail : undefined;
}
function reportStartupFailure(message: string, error: unknown): void {
  const detail = (error instanceof Error ? error.message : String(error)).slice(0, 500);
  lastStartupFailure = { detail, at: Date.now() };
  const failure = `${message}: ${detail}`;
  // Two callers report the same wait in turn (for example a signed-out computer,
  // every five seconds). Remember each caller's last line so neither repeats.
  if (startupFailures.get(message) === failure) return;
  startupFailures.set(message, failure);
  console.warn(failure);
}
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

function launchResidentController(candidate: ControllerCandidate, stateRoot: string, localSdkControlPath: string,
  mode: 'desktop-dev' | 'development' | 'installed'): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(PathManager.getNodeExecutablePath(),
      [path.join(candidate.root, 'pipeline-controller-host.js'), stateRoot, localSdkControlPath, mode],
      { cwd: path.dirname(path.dirname(localSdkControlPath)), detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

/** The API runtime, rather than a viewer request, owns one durable scheduler.
 * Registered specs and source changes drive normal build/deploy admission.
 */
export function getDevicePipelineRuntime(): Service {
  if (nativeRetirementRequirement === 'not-required') throw new Error('Pipeline runtime is not configured for this profile');
  if (closing || stopped) throw new Error('Pipeline runtime is shutting down');
  if (runtime) return runtime;
  let agent: ReturnType<typeof createDevicePipelineAgentAdapter> | undefined;
  const developmentProfile = sourceDevelopmentProfile();
  const storage = container.resolve<FileStorageManager>('StorageManager');
  const scoped = require('../../../../shared/desktop-environment.cjs').packagedDescriptor();
  const stateRoot = developmentProfile ? path.join(developmentProfile, 'pipelines') : process.argv.includes('--computer-use') && !scoped
    ? path.join(os.homedir(), '.aglit-ai', 'pipelines', 'device')
    : path.join(storage.userDataPath, 'pipelines');
  const agentRuntime = () => agent ??= createDevicePipelineAgentAdapter(container, stateRoot);
  const desktopDev = developmentProfile ? undefined : getDesktopDevControllerSource(stateRoot);
  if (developmentProfile || desktopDev) {
    const profile = developmentProfile ?? storage.userDataPath;
    const localSdkControlPath = path.join(profile, 'ipc/sdk-ipc.json');
    const hasOriginalProfile = () => developmentProfile
      ? sourceDevelopmentProfile() === developmentProfile
      : fs.realpathSync(storage.userDataPath) === profile;
    const onError = (error: unknown) => reportStartupFailure('[Pipelines development] Controller is waiting; existing work is preserved', error);
    const resident = createResidentControllerClient({
      stateRoot,
      getCandidate: desktopDev?.getCandidate ?? getDevelopmentControllerCandidate,
      launch: candidate => launchResidentController(candidate, stateRoot, localSdkControlPath, desktopDev ? 'desktop-dev' : 'development'),
      onError,
      options: {
        nodeEnvironment: localNodeEnvironment,
        admissionPolicy: () => ({ allowed: hasOriginalProfile() }),
        externalAdmissionPolicy: () => ({ allowed: false, reason: 'Source development cannot admit cross-device execution' }),
        executionAdapter: {
          requiresRemote: async ({node}) => {
            if (!hasOriginalProfile())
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
          getStepNotificationScope: input => agentRuntime().getStepNotificationScope(input),
          notifyStepCompleted: input => agentRuntime().notifyStepCompleted(input),
          start: input => agentRuntime().start(input),
          recoverAdmission: input => agentRuntime().recoverAdmission(input),
          cancelAdmittedWorkflow: input => agentRuntime().cancelAdmittedWorkflow(input),
          cancelUnstartedAdmission: input => agentRuntime().cancelUnstartedAdmission(input),
          readUnstartedAdmissionFence: input => agentRuntime().readUnstartedAdmissionFence(input),
          poll: reference => agentRuntime().poll(reference),
          notifyRepair: input => agentRuntime().notifyRepair(input),
        },
      },
    });
    residentController = { ...resident, selectionFile: path.join(stateRoot, 'controller-selection.json') };
    runtime = resident.service;
    sourceDevelopmentRuntime = true;
    return runtime;
  }
  // Keep the cause: a controller that never activates (no worker log, every
  // protected call 'unavailable during verified handoff') is otherwise undiagnosable.
  const onError = (error: unknown) => reportStartupFailure('[Pipelines] Durable controller is waiting; existing work is preserved', error);
  // The Staging profile runs Aglit's Pipelines, so it owns this device's execution
  // configuration and writes it when missing. Other profiles only read it.
  const ownsExecutionConfiguration = scoped?.environment === 'staging';
  const localExecution = async (input: Parameters<typeof readLocalPipelineExecution>[0]) => {
    if (ownsExecutionConfiguration) await ensureLocalPipelineExecution({ repositoryUrl: input.repositoryUrl, stateDirectory: stateRoot });
    return readLocalPipelineExecution(input);
  };
  const localSdkControlPath = path.join(PathManager.getUserDataPath(), 'ipc/sdk-ipc.json');
  const resident = createResidentControllerClient({
    stateRoot,
    getCandidate: getInstalledControllerCandidate,
    readInstalledDescriptor: process.platform === 'win32' ? readInstalledControllerDescriptor : undefined,
    launch: candidate => launchResidentController(candidate, stateRoot, localSdkControlPath, 'installed'),
    qualifyAttachment: async () => (await qualifyNewAdmission()).allowed,
    onError,
    options: {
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
      return { allowed: true, ...local };
    },
    revalidateExternalAdmission: async authorizationId => {
      const grant = await runtime!.getNativeAuthorization(authorizationId);
      await revalidateNativePipelineAuthorization(grant);
      return (await qualifyNewAdmission()).allowed;
    },
    nodeEnvironment: async ({ pipeline, run, node }) => (await localExecution({ repositoryUrl: pipeline.repositoryUrl,
      packagePath: node.packageSource ?? run.packagePath, branch: node.branch, sourceCommit: run.sourceCommit }))?.nativeEnvironment ?? {},
    getLocalDeviceId: getLocalSessionDeviceId,
    agentAdapter: {
      tracksSubmission: true,
      getRepairScope: () => agentRuntime().getRepairScope(),
      getStepNotificationScope: input => agentRuntime().getStepNotificationScope(input),
      notifyStepCompleted: input => agentRuntime().notifyStepCompleted(input),
      start: input => agentRuntime().start(input),
      recoverAdmission: input => agentRuntime().recoverAdmission(input),
      cancelAdmittedWorkflow: input => agentRuntime().cancelAdmittedWorkflow(input),
      cancelUnstartedAdmission: input => agentRuntime().cancelUnstartedAdmission(input),
      readUnstartedAdmissionFence: input => agentRuntime().readUnstartedAdmissionFence(input),
      poll: reference => agentRuntime().poll(reference),
      notifyRepair: input => agentRuntime().notifyRepair(input),
    },
    },
  });
  residentController = { ...resident, selectionFile: path.join(stateRoot, 'controller-selection.json') };
  runtime = resident.service;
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
    if (sourceDevelopmentRuntime) { startFailures = 0; return; }
    void residentController!.tick().then(() => retireLegacyAdmissionHolds(service)).then(() => {
      startupFailures.clear();
      startFailures = 0;
    }).catch(error => {
      reportStartupFailure('[Pipelines] Unable to retire automatic migration hold', error);
      if (!stopped && !closing && !startRetry) scheduleStartRetry();
    });
  } catch (error) {
    reportStartupFailure('[Pipelines] Controller startup deferred', error);
    // A previous API generation may still hold the durable scheduler lease.
    // Its pipeline ownership must not prevent the rest of the API from starting.
    scheduleStartRetry();
  }
}


/** Passive metadata only: never start/drain a controller or transfer custody. */
export async function readDevicePipelineRepairActivity(): Promise<
  { available: true; activeLocalReferences: number; activeExternalReceipts: number } |
  { available: false; reason: string }
> {
  const service = runtime, owner = residentController;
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
    if (runtime !== service || residentController !== owner || closing || stopped || !owner.inspect().ready ||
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
    const status = residentController?.inspect();
    if (status && (status.ready || !['idle', 'activating'].includes(status.phase))) return;
    // A failed activation can still report 'activating' until the next tick.
    // During retry backoff, report the existing unavailable result immediately.
    // An ordinary cold start or handoff keeps the full readiness window.
    if (nativeRetirementRequirement === 'not-required' || startRetry) break;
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
  startFailures = 0;
  const service = runtime;
  closing = (async () => {
    if (service) await service.close();
    residentController = undefined;
    runtime = undefined;
    sourceDevelopmentRuntime = false;
  })();
  try { await closing; } finally { closing = undefined; }
}
