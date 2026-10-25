import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { PathManager } from '../../utils/path-manager';
import type { createDevicePipelineService } from '@aglit-ai/pipeline-app/device-service';
import { createLegacyPipelineCustody, isOriginalRepository, originalControllerSourceDirectory, requiresPrivateSourceParent } from '@aglit-ai/pipeline-app/legacy-custody';
import { getLocalSessionDeviceId } from '../chat/session-config-utils';
import { createDevicePipelineAgentAdapter } from './device-pipeline-agent-adapter';
import { createNativePipelineExecutionAdapter } from './native-pipeline-execution-adapter';
import { createLegacyPipelineRemoteEvidenceReader } from '@aglit-ai/pipeline-app/legacy-remote-evidence';
import { revalidateNativePipelineAuthorization } from '../../middleware/native-pipeline-channel-auth';

import { readOriginalAgleLaunchContextPolicy } from '@aglit-ai/pipeline-app/original-launch-context';
import { createControllerSupervisor } from '@aglit-ai/pipeline-app/controller-supervisor';
import { createControllerSourcePreparer } from '@aglit-ai/pipeline-app/controller-source';
import { createAutomaticControllerAdoption, type InstalledControllerUpdater } from '@aglit-ai/pipeline-app/controller-adoption';
import { getInstalledControllerCandidate, holdControllerGenerationFiles } from './pipeline-controller-installed';
import { loadPrivatePipelineParent } from './pipeline-controller-private-parent';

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
export async function prepareDevicePipelineInstalledPromotion() {
  if (!runtime || stopped || closing || !controller) throw new Error('Installed pipeline controller is unavailable');
  return controller.prepareInstalledPromotion();
}
/** Native composition injects the canonical shared contract before API startup. */
export function configureDevicePipelineHostProtocol(protocol: HostProtocol): void {
  if (runtime || closing) throw new Error('Pipeline host protocol must be configured before runtime startup');
  hostProtocol = protocol;
}
let runtime: Service | undefined;
let custody: ReturnType<typeof createLegacyPipelineCustody> | undefined;
let privateParent: Awaited<ReturnType<typeof loadPrivatePipelineParent>> | undefined;
let closing: Promise<void> | undefined;
let stopped = false;
let startRetry: ReturnType<typeof setTimeout> | undefined;
let adoptionRetry: ReturnType<typeof setTimeout> | undefined;
let adopting: Promise<void> | undefined;
let adoptionReady = false;
let historyRetry: ReturnType<typeof setTimeout> | undefined;
let archiving: Promise<void> | undefined;
let historyEnumerationComplete = false;
let legacyEvidence: ReturnType<typeof createLegacyPipelineRemoteEvidenceReader> | undefined;

function scheduleLegacyHistoryArchive(): void {
  if (stopped || !adoptionReady || historyEnumerationComplete || archiving || historyRetry || !runtime || !legacyEvidence) return;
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

const originalTargetBranches: Readonly<Record<string, string>> = {
  'public-api': '', 'web-app': '', 'model-proxy': '',
  'mobile-ios': 'ios', 'mobile-android': 'android',
  'desktop-mac': 'mac', 'host-mac': 'mac',
};

/** Registration uses the ordinary owner-authorized repository API. Adoption
 * remains held until the old launcher has been deliberately retired and every
 * original owner is positively idle. Each new API generation restores custody
 * from the committed receipt without replacing newer runs or gates.
 */
async function reconcileLegacyAdoption(service: Service): Promise<void> {
  if (stopped || adoptionReady || !custody || getLocalSessionDeviceId() !== '6274c588cc041450') return;
  const fence = custody;
  const repositories = (await service.listRepositories()).repositories.filter(
    value => value.branch === 'master' && isOriginalRepository(value.repositoryUrl)
  );
  if (repositories.length !== 1 || stopped) return;
  const repository = repositories[0];
  if (await service.getLegacyAdoptionReceipt(repository.id)) {
    await fence.restoreAdoption(service, { repositoryId: repository.id });
    adoptionReady = true;
    return;
  }
  if (!repository.admissionHold)
    await service.setAdmissionHold(repository.id, 'Waiting for verified adoption of original queues, gates and history');
  const prepared = fence.prepareAdoption();
  const configuration = prepared.configuration as { targets: {
    id: string; package: string; stages: string[];
  }[] };
  const registered = (await service.listPipelines()).pipelines.filter(value => value.repositoryId === repository.id);
  const bindings: Parameters<Service['getLegacyAdoptionDefinitions']>[1] = {};
  for (const pipeline of registered) {
    bindings[pipeline.id] = configuration.targets.filter(target => target.package === pipeline.packagePath).map(target => {
      const branch = originalTargetBranches[target.id];
      if (branch === undefined) throw Error('Original target branch has no reviewed migration binding');
      return { targetId: target.id, branch };
    });
  }
  const definitions = await service.getLegacyAdoptionDefinitions(repository.id, bindings);
  const expectedPackages = new Set([
    'packages/public-api', 'packages/web-app', 'packages/model-proxy-service',
    'packages/mobile-app', 'packages/desktop-app', 'packages/host-app',
  ]);
  if (definitions.length !== expectedPackages.size ||
      definitions.some(value => !expectedPackages.delete(value.packagePath)) || expectedPackages.size)
    throw Error('All six original package pipeline definitions are required for adoption');
  for (const definition of definitions) {
    bindings[definition.id] = configuration.targets.filter(target => target.package === definition.packagePath).map(target => {
      const branch = originalTargetBranches[target.id];
      if (branch === undefined) throw Error('Original target branch has no reviewed migration binding');
      const gateStages: Record<string, string> = {};
      const available = new Set(['build', ...target.stages]);
      for (const node of definition.nodes.filter(value => value.branch === branch)) {
        // Dependency installation was part of the original build gate.
        const stage = node.command === 'pipeline:install' ? 'build' :
          node.workflow ? node.key.split('/').at(-1)! : node.stageId;
        if (available.has(stage)) gateStages[node.key] = stage;
      }
      return { targetId: target.id, branch, gateStages };
    });
  }
  if (stopped) return;
  await fence.commitAdoption(service, { repositoryId: repository.id, legacyTargetsByPipeline: bindings });
  adoptionReady = true;
}

function scheduleLegacyAdoption(): void {
  if (stopped || adopting || adoptionRetry || adoptionReady || getLocalSessionDeviceId() !== '6274c588cc041450') return;
  const service = runtime;
  if (!service) return;
  adopting = reconcileLegacyAdoption(service).catch(() => {
    // The durable pipeline wait reason remains visible. Waiting for positive
    // legacy custody must never stop unrelated packages or the API.
  }).finally(() => {
    adopting = undefined;
    if (!stopped && adoptionReady) scheduleLegacyHistoryArchive();
    if (!stopped && !adoptionReady) {
      adoptionRetry = setTimeout(() => {
        adoptionRetry = undefined;
        scheduleLegacyAdoption();
      }, 30000);
      adoptionRetry.unref();
    }
  });
}

/** The API runtime, rather than a viewer request, owns one durable scheduler.
 * Existing native package work retains custody until deliberate migration.
 */
export function getDevicePipelineRuntime(): Service {
  if (closing || stopped) throw new Error('Pipeline runtime is shutting down');
  if (runtime) return runtime;
  const evidence = createLegacyPipelineRemoteEvidenceReader();
  legacyEvidence = evidence;
  let fence = createLegacyPipelineCustody({
    deviceId: getLocalSessionDeviceId(),
    readRemoteEvidence: input => evidence.read(input),
  });
  let readCommandContext = readOriginalAgleLaunchContextPolicy;
  let agent: ReturnType<typeof createDevicePipelineAgentAdapter> | undefined;
  const agentRuntime = () => agent ??= createDevicePipelineAgentAdapter();
  const stateRoot = path.join(os.homedir(), '.aglit-ai', 'pipelines', 'device');
  const onError = () => console.warn('[Pipelines] Durable controller is waiting; existing work is preserved.');
  controller = createControllerSupervisor({
    stateRoot,
    workerExecPath: PathManager.getNodeExecutablePath(),
    selectionFile: path.join(stateRoot, 'controller-selection.json'),
    holdGenerationFiles: holdControllerGenerationFiles,
    onError,
    options: {
    hostProtocol,
    admissionPolicy: async pipeline => {
      const legacy = await fence.policy(pipeline);
      return legacy.allowed ? qualifyNewAdmission() : legacy;
    },
    commandContext: ({ pipeline }) => {
      if (!isOriginalRepository(pipeline.repositoryUrl)) return null;
      const context = readCommandContext();
      if (!context) throw new Error('Original native command context has not been certified');
      return context;
    },
    executionAdapter: createNativePipelineExecutionAdapter(),
    legacyLogReader: reference => legacyEvidence!.readLog(reference, fence.inspect().config),
    externalAdmissionPolicy: async context => {
      await revalidateNativePipelineAuthorization(context.authorization);
      const qualification = await qualifyNewAdmission();
      if (!qualification.allowed) return qualification;
      if (isOriginalRepository(context.authorization.repositoryUrl))
        return { allowed: false, reason: 'Original native work is waiting for its certified physical-host controller handoff' };
      return { allowed: true, close: () => {}, revalidate: async () => {
        const grant = await runtime!.getNativeAuthorization(context.authorization.id);
        await revalidateNativePipelineAuthorization(grant);
        return !isOriginalRepository(grant.repositoryUrl);
      }};
    },
    nodeEnvironment: ({ pipeline, run, node }) => fence.nativeEnvironment({
      id: pipeline.id, repositoryId: pipeline.repositoryId,
      repositoryUrl: pipeline.repositoryUrl, packagePath: run.packagePath,
      sourceCommit: run.sourceCommit, node,
    }),
    agentAdapter: {
      start: input => agentRuntime().start(input),
      poll: reference => agentRuntime().poll(reference),
    },
    onError,
    },
  });
  runtime = controller.service;
  let sourcePreparer: ReturnType<typeof createControllerSourcePreparer> | undefined;
  // Only the original managed Agle profile polls our privileged controller
  // source. Other employee devices bootstrap the real installed signed worker.
  const source = getLocalSessionDeviceId() === '6274c588cc041450' ? {
    prepare: async (previousSourceCommit?: string) => {
      const repositoryDirectory = originalControllerSourceDirectory();
      sourcePreparer ??= createControllerSourcePreparer({ repositoryDirectory, stateRoot });
      const candidate = await sourcePreparer.prepare(previousSourceCommit);
      if (requiresPrivateSourceParent && !privateParent) {
        if (!(await qualifyNewAdmission()).allowed || stopped || closing)
          throw Error('Serving native parent required for private controller custody');
        const prepared = await loadPrivatePipelineParent(candidate, stateRoot, getLocalSessionDeviceId());
        if (stopped || closing) { await prepared.close(); throw Error('Pipeline parent is closing'); }
        // The unavailable public fence has never admitted original work. Keep
        // the verified private source held for this parent's entire lifetime;
        // independent worker updates must not release its original SQL leases.
        fence.close();
        fence = prepared.hooks.custody;
        custody = fence;
        legacyEvidence = prepared.hooks.evidence;
        readCommandContext = prepared.hooks.readCommandContext;
        privateParent = prepared;
        scheduleLegacyAdoption();
      }
      return candidate;
    },
  } : undefined;
  controllerAdoption = createAutomaticControllerAdoption({
    supervisor: controller,
    initialCandidate: getInstalledControllerCandidate,
    sourcePreparer: source,
    installedRuntime: installedRuntimeUpdater,
    onError,
  });
  custody = fence;
  return runtime;
}

export function startDevicePipelineRuntime(): void {
  if (closing || startRetry) return;
  stopped = false;
  try {
    getDevicePipelineRuntime().start();
    controllerAdoption?.start();
    scheduleLegacyAdoption();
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
  clearTimeout(adoptionRetry);
  adoptionRetry = undefined;
  clearTimeout(historyRetry);
  historyRetry = undefined;
  const service = runtime;
  const owner = custody;
  closing = (async () => {
    await controllerAdoption?.close();
    await adopting;
    await archiving;
    if (service) await service.close();
    // A failed close retains the singleton and its real parent custody. It is
    // never evidence that the worker, native handles or SQL owner have closed.
    owner?.close();
    await privateParent?.close();
    runtime = undefined;
    controller = undefined;
    controllerAdoption = undefined;
    custody = undefined;
    privateParent = undefined;
    adoptionReady = false;
    historyEnumerationComplete = false;
    legacyEvidence = undefined;
  })();
  try { await closing; } finally { closing = undefined; }
}
