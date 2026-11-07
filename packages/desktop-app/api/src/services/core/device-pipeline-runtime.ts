import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { PathManager } from '../../utils/path-manager';
import type { createDevicePipelineService } from '@aglit-ai/pipeline-app/device-service';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { container } from 'tsyringe';
import { FileStorageManager } from './file-storage-manager';
import { isOriginalRepository } from '@aglit-ai/pipeline-app/legacy-custody';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { createDevicePipelineAgentAdapter } from './device-pipeline-agent-adapter';
import { createNativePipelineExecutionAdapter } from './native-pipeline-execution-adapter';
import { createLegacyPipelineRemoteEvidenceReader } from '@aglit-ai/pipeline-app/legacy-remote-evidence';
import { revalidateNativePipelineAuthorization } from '../../middleware/native-pipeline-channel-auth';

import { readLocalPipelineExecution } from '@aglit-ai/pipeline-app/local-execution';
import { createControllerSupervisor } from '@aglit-ai/pipeline-app/controller-supervisor';
import { createAutomaticControllerAdoption, type InstalledControllerUpdater } from '@aglit-ai/pipeline-app/controller-adoption';
import { getInstalledControllerCandidate, holdControllerGenerationFiles, getDevelopmentControllerCandidate, holdDevelopmentControllerGenerationFiles } from './pipeline-controller-installed';

type Service = ReturnType<typeof createDevicePipelineService>;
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

/** Native main binds the existing signed updater, before the API starts. */
export function configureDevicePipelineInstalledRuntimeUpdater(updater: InstalledControllerUpdater): void {
  if (runtime || closing || installedRuntimeUpdater) throw new Error('Pipeline updater must be configured once before runtime startup');
  installedRuntimeUpdater = updater;
}

/** The native updater calls this before admitting an installed parent change.
 * Actual serving-parent qualification is enforced by that updater on resume.
 */
export async function prepareDevicePipelineInstalledPromotion(): ReturnType<ReturnType<typeof createControllerSupervisor>['prepareInstalledPromotion']> {
  if (!runtime || stopped || closing || !controller) throw new Error('Installed pipeline controller is unavailable');
  return controller.prepareInstalledPromotion();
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
let historyRetry: ReturnType<typeof setTimeout> | undefined;
let archiving: Promise<void> | undefined;
let historyEnumerationComplete = false;
let legacyEvidence: ReturnType<typeof createLegacyPipelineRemoteEvidenceReader> | undefined;

function scheduleLegacyHistoryArchive(): void {
  if (stopped || historyEnumerationComplete || archiving || historyRetry || !runtime || !legacyEvidence) return;
  const service = runtime, evidence = legacyEvidence;
  archiving = (async () => {
    const repositories = (await service.listRepositories()).repositories.filter(value =>
      value.branch === 'master' && isOriginalRepository(value.repositoryUrl));
    if (repositories.length !== 1) return;
    const request = await service.getLegacyHistoryArchiveRequest(repositories[0].id);
    if (!request) { historyEnumerationComplete = true; return; }
    // Canonical network I/O stays outside the worker's serialized mutation lock.
    // The append rechecks the committed receipt and exact cursor after the read.
    const remoteEvidence = await evidence.read({
      configuration: request.configuration, includeHistory: true,
      historyPage: { targetId: request.targetId, ...(request.startCursor ? { cursor: request.startCursor } : {}), limit: 25 },
    });
    if (!stopped) await service.appendLegacyHistoryPage({ request, remoteEvidence });
  })().catch(() => {
    // Keep original evidence and the last committed cursor on any unavailable or
    // conflicting page. An archive read cannot start or retry package work.
  }).finally(() => {
    archiving = undefined;
    if (!stopped && !historyEnumerationComplete) {
      historyRetry = setTimeout(() => { historyRetry = undefined; scheduleLegacyHistoryArchive(); }, 30000);
      historyRetry.unref();
    }
  });
}

/** Source development has its own real scheduler and durable store. It never
 * adopts the installed controller, release ownership or cross-device grants. */
let sourceDevelopmentRuntime = false;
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
  if (closing || stopped) throw new Error('Pipeline runtime is shutting down');
  if (runtime) return runtime;
  const developmentProfile = sourceDevelopmentProfile();
  if (developmentProfile) {
    // Native custody checks and source preparation may block for seconds on
    // Windows. Keep them in the existing scheduler worker, never Electron's
    // event loop that also serves stream signaling, auth and desktop input.
    const stateRoot = path.join(developmentProfile, 'pipelines');
    const onError = () => console.warn('[Pipelines development] Controller is waiting; existing work is preserved.');
    controller = createControllerSupervisor({
      stateRoot,
      workerExecPath: PathManager.getNodeExecutablePath(),
      selectionFile: path.join(stateRoot, 'controller-selection.json'),
      holdGenerationFiles: holdDevelopmentControllerGenerationFiles,
      onError,
      options: {
        admissionPolicy: () => ({ allowed: sourceDevelopmentProfile() === developmentProfile }),
        externalAdmissionPolicy: () => ({ allowed: false, reason: 'Source development cannot admit cross-device execution' }),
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
  const evidence = createLegacyPipelineRemoteEvidenceReader();
  legacyEvidence = evidence;
  let agent: ReturnType<typeof createDevicePipelineAgentAdapter> | undefined;
  const agentRuntime = () => agent ??= createDevicePipelineAgentAdapter();
  // Preserve the original Computer Use queue. Other app profiles own their
  // own queue; Staging must never claim the production worker's SQLite lease.
  const storage = container.resolve<FileStorageManager>('StorageManager');
  const scoped = require('../../../../shared/desktop-environment.cjs').packagedDescriptor();
  const stateRoot = process.argv.includes('--computer-use') && !scoped
    ? path.join(os.homedir(), '.aglit-ai', 'pipelines', 'device')
    : path.join(storage.userDataPath, 'pipelines');
  const onError = () => console.warn('[Pipelines] Durable controller is waiting; existing work is preserved.');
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
    commandContext: ({ pipeline, run, node }) => readLocalPipelineExecution({
      repositoryUrl: pipeline.repositoryUrl, packagePath: run.packagePath,
      branch: node.branch, sourceCommit: run.sourceCommit,
    })?.commandContext ?? null,
    executionAdapter: createNativePipelineExecutionAdapter(),
    legacyLogReader: async reference => {
      // Historical reads are optional and cannot block current delivery.
      const fs = await import('node:fs/promises');
      const config = JSON.parse(await fs.readFile(path.join(os.homedir(), '.aglit-ai/package-cd/config.json'), 'utf8'));
      return evidence.readLog(reference, config);
    },
    externalAdmissionPolicy: async context => {
      await revalidateNativePipelineAuthorization(context.authorization);
      const qualification = await qualifyNewAdmission();
      if (!qualification.allowed) return qualification;
      const local = readLocalPipelineExecution({ repositoryUrl: context.authorization.repositoryUrl,
        packagePath: context.packagePath, branch: context.node.branch, sourceCommit: context.request.sourceCommit });
      return { allowed: true, ...local, close: () => {}, revalidate: async () => {
        const grant = await runtime!.getNativeAuthorization(context.authorization.id);
        await revalidateNativePipelineAuthorization(grant);
        return (await qualifyNewAdmission()).allowed;
      }};
    },
    nodeEnvironment: ({ pipeline, run, node }) => readLocalPipelineExecution({
      repositoryUrl: pipeline.repositoryUrl, packagePath: run.packagePath,
      branch: node.branch, sourceCommit: run.sourceCommit,
    })?.nativeEnvironment ?? {},
    agentAdapter: {
      getRepairScope: () => agentRuntime().getRepairScope(),
      start: input => agentRuntime().start(input),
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
    initialCandidate: getInstalledControllerCandidate,
    installedRuntime: installedRuntimeUpdater,
    onError,
  });
  return runtime;
}

export function startDevicePipelineRuntime(): void {
  if (closing || startRetry) return;
  stopped = false;
  try {
    const service = getDevicePipelineRuntime();
    service.start();
    controllerAdoption?.start();
    if (sourceDevelopmentRuntime) return;
    void controllerAdoption!.tick().then(() => retireLegacyAdmissionHolds(service)).then(scheduleLegacyHistoryArchive).catch(error => {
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
  clearTimeout(startRetry);
  startRetry = undefined;
  clearTimeout(historyRetry);
  historyRetry = undefined;
  const service = runtime;
  closing = (async () => {
    await controllerAdoption?.close();
    await archiving;
    if (service) await service.close();
    // A failed close retains the singleton and its real parent custody. It is
    // never evidence that the worker, native handles or SQL owner have closed.
    runtime = undefined;
    sourceDevelopmentRuntime = false;
    controller = undefined;
    controllerAdoption = undefined;
    historyEnumerationComplete = false;
    legacyEvidence = undefined;
  })();
  try { await closing; } finally { closing = undefined; }
}
