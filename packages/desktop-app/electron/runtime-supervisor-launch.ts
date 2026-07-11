import type { SupervisorOptions } from '../api/src/services/deploy/runtime-generation-supervisor';

export const isRuntimeSupervisorStandbyRequested = (): boolean =>
  process.argv.includes('--aglit-runtime-supervisor-standby') ||
  process.env.AGLIT_RUNTIME_SUPERVISOR_STANDBY === '1';

export const resolveRuntimeSupervisorLaunchOptions = (
  standby: boolean
): SupervisorOptions | undefined => {
  if (!standby) {
    return undefined;
  }
  const standbyPort = Number.parseInt(
    (process.env.AGLIT_RUNTIME_SUPERVISOR_STANDBY_PORT || '').trim(),
    10
  );
  return {
    stableRemotePort: Number.isFinite(standbyPort) && standbyPort > 0 ? standbyPort : 49318,
    autostartGeneration: false,
    startTunnel: false,
    standby: true,
  };
};
