import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { controllerCodeFingerprint, validateManifest } from '@aglit-ai/pipeline-app/controller-manifest';
import { createControllerSupervisor, type ControllerCandidate } from '@aglit-ai/pipeline-app/controller-supervisor';
import { holdControllerGenerationFiles, holdDesktopDevControllerGeneration, holdDevelopmentControllerGenerationFiles, qualifyDesktopDevControllerCandidate, qualifyResidentControllerCandidate } from '../api/src/services/core/pipeline-controller-installed';

const { startResidentController } = require('../../pipeline-app/src/pipeline-controller-host.cjs');

async function main(): Promise<void> {
  const [stateRoot, localSdkControlPath, mode] = process.argv.slice(2);
  if (!stateRoot || !path.isAbsolute(stateRoot) || !localSdkControlPath || !path.isAbsolute(localSdkControlPath) ||
      !['desktop-dev', 'development', 'installed'].includes(mode)) throw Error('Original Pipeline profile and runtime mode required');
  const development = mode === 'development';
  const entry = process.argv[1];
  const launchManifest = validateManifest(JSON.parse(readFileSync(path.join(path.dirname(entry), 'pipeline-controller-manifest.json'), 'utf8')));
  const entryDigest = createHash('sha256').update(readFileSync(entry)).digest('hex');
  if (!launchManifest.files.some(file => file.path === path.basename(entry) && file.sha256 === entryDigest))
    throw Error('Pipeline host differs from its launch manifest');
  const hostFingerprint = controllerCodeFingerprint(launchManifest);
  const selectionFile = path.join(stateRoot, 'controller-selection.json');
  const nativeMetadata = development && process.platform === 'win32'
    ? require('../shared/pipeline-development-metadata.cjs').createDevelopmentControllerMetadata({
        profile: path.dirname(stateRoot), selectionFile,
      })
    : undefined;
  const onError = (error: unknown) => console.error('[Pipelines] Resident controller is waiting:', error);
  let authorityRoot: string | undefined;
  let liveSupervisor: ReturnType<typeof createControllerSupervisor> | undefined;
  const listener = await startResidentController({
    stateRoot,
    // A moved installation must still hand off to its own host, even for
    // byte-identical code. Only this host's already verified directory qualifies.
    heldInstalledRoot: mode === 'installed' && process.platform === 'win32' ? path.dirname(entry) : undefined,
    createSupervisor: (options: NonNullable<Parameters<typeof createControllerSupervisor>[0]['options']>) => liveSupervisor = createControllerSupervisor({
      stateRoot, selectionFile, workerExecPath: process.execPath, nativeMetadata, retainActiveGeneration: true, onError,
      holdGenerationFiles: (candidate: ControllerCandidate) => {
        if (!authorityRoot) throw Error('Verified attached Pipeline generation required');
        if (mode === 'desktop-dev') return holdDesktopDevControllerGeneration(candidate, authorityRoot, stateRoot);
        return development
          ? holdDevelopmentControllerGenerationFiles(candidate, authorityRoot)
          : holdControllerGenerationFiles(candidate, authorityRoot);
      },
      options: { ...options, localSdkControlPath, onError },
    }),
    adoptCandidate: async (supervisor: ReturnType<typeof createControllerSupervisor>, candidate: ControllerCandidate) => {
      authorityRoot = mode === 'desktop-dev'
        ? await qualifyDesktopDevControllerCandidate(candidate, path.dirname(entry), stateRoot)
        : await qualifyResidentControllerCandidate(candidate, stateRoot, development);
      if (!candidate.manifest.files.some(file => file.path === 'pipeline-controller-host.js'))
        throw Error('Verified Pipeline host artifact required');
      const { ready, phase } = supervisor.inspect();
      // An installed update moves Desktop to a new runtime directory. Hand over to
      // that generation's host even when the controller code is unchanged, so no
      // process keeps running from (and pinning) a retired runtime.
      const sameDirectory = (a: string, b: string) => process.platform === 'win32'
        ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
      const movedRuntime = mode === 'installed' && !sameDirectory(candidate.root, path.dirname(entry));
      if (phase === 'closing' || movedRuntime || controllerCodeFingerprint(candidate.manifest) !== hostFingerprint) {
        // A moved installation can meet a worker whose activation returned
        // without confirming the prepared selection. close() refuses a live
        // unconfirmed worker. Reconcile its original binding before retiring
        // this host, as in normal adoption. Any uncertainty stops the handoff.
        if ((phase === 'interrupted' || (movedRuntime && phase === 'activating')) &&
            supervisor.hasSelection()) {
          await supervisor.restore(candidate);
        }
        try {
          await supervisor.service.close();
        } catch (error) {
          // A worker fix may be required to reconcile an interrupted admission.
          // Keep the parent and its leases. The normal worker handoff rechecks
          // the owner set and waits for the old worker to exit before activation.
          if (!movedRuntime || !ready || (error as NodeJS.ErrnoException)?.code !== 'PIPELINE_RETAINED_INTERRUPTED_COMMANDS')
            throw error;
          await supervisor.adopt(candidate);
          return;
        }
        await nativeMetadata?.close();
        return 'replace-host';
      }
      if (!ready && supervisor.hasSelection()) await supervisor.restore(candidate);
      await supervisor.adopt(candidate);
    },
  });
  console.info(`[Pipelines] Resident controller listening (pid=${process.pid}, fingerprint=${hostFingerprint})`);
  if (mode === 'installed') {
    // This host outlives Desktop so updates can hand over. An uninstall must end
    // it too: Desktop writes uninstalling.json beside the profile before it quits,
    // and the CLI then removes the runtime this host runs from. Only those two
    // positive signs count, never a missing receipt.
    const uninstalling = path.join(path.dirname(path.dirname(path.dirname(localSdkControlPath))), 'uninstalling.json');
    const watch = setInterval(() => {
      if (!existsSync(uninstalling) && existsSync(entry)) return;
      clearInterval(watch);
      console.info(`[Pipelines] Resident controller stopping: installation removed (pid=${process.pid})`);
      const hardStop = setTimeout(() => process.exit(0), 5000);
      void (async () => {
        try { await liveSupervisor?.service.close(); } catch (error) { console.warn('[Pipelines] Resident controller close failed during uninstall:', error); }
        try { await listener.close(); } catch { /* exiting */ }
        clearTimeout(hardStop);
        process.exit(0);
      })();
    }, 400);
    // The listening server keeps the installed host alive between attachments.
    // After handoff this watcher must not pin the retired runtime on disk.
    watch.unref();
  }
}

void main().catch(error => {
  console.error('[Pipelines] Unable to start resident controller:', error);
  process.exitCode = 1;
});
