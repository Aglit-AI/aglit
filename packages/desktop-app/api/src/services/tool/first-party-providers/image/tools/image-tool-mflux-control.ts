import {
  ensureMfluxInstalled,
  getMfluxWorkerStatus,
  loadMfluxWorkerModels,
  unloadMfluxWorker,
} from '../mflux-runtime';
import { asBackend, asOptionalNumber } from './image-tool-utils';

export const buildMfluxLoadResponse = async (params: {
  args: Record<string, any>;
  defaultQuantize: number;
}) => {
  const backend = asBackend(params.args.backend);
  if (backend !== 'mflux') {
    throw new Error('load is only supported for backend="mflux" (keeps FLUX2 warm in memory).');
  }

  const install = await ensureMfluxInstalled();
  const quantize = asOptionalNumber(params.args.quantize) ?? params.defaultQuantize;
  const loadSeedvr2 =
    params.args.loadSeedvr2 === true ||
    params.args.load_seedvr2 === true ||
    params.args.loadUpscaler === true ||
    params.args.load_upscaler === true;

  // Default to true: load should actually warm the model in memory.
  const warmup = params.args.warmup === undefined ? true : params.args.warmup === true;
  const warmupWidth = asOptionalNumber(params.args.warmupWidth ?? params.args.warmup_width);
  const warmupHeight = asOptionalNumber(params.args.warmupHeight ?? params.args.warmup_height);
  const warmupSteps = asOptionalNumber(params.args.warmupSteps ?? params.args.warmup_steps);

  const loaded = await loadMfluxWorkerModels({
    mfluxRoot: install.mfluxRoot,
    quantize,
    loadSeedvr2,
    warmup,
    warmupWidth,
    warmupHeight,
    warmupSteps,
  });

  return {
    data: {
      success: true,
      action: 'load',
      backend,
      quantize,
      loadSeedvr2,
      warmup,
      worker: {
        pid: loaded.pid,
        loaded: loaded.loaded,
        status: getMfluxWorkerStatus(),
      },
    },
    message: `MFLUX worker loaded${loadSeedvr2 ? ' (Flux2 + SeedVR2)' : ' (Flux2)'}${
      warmup ? ' with warmup' : ''
    }.`,
  };
};

export const buildMfluxUnloadResponse = async (params: { args: Record<string, any> }) => {
  const backend = asBackend(params.args.backend);
  if (backend !== 'mflux') {
    throw new Error('unload is only supported for backend="mflux".');
  }

  const stopped = await unloadMfluxWorker({ exit: params.args.exit !== false });
  return {
    data: {
      success: true,
      action: 'unload',
      backend,
      ...stopped,
      worker: getMfluxWorkerStatus(),
    },
    message: 'MFLUX worker unloaded.',
  };
};
