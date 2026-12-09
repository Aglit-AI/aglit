import { performance } from 'node:perf_hooks';

type StartupPhase = 'process_start' | 'app_ready' | 'stores_open' | 'api_listening' |
  'sdk_ipc_ready' | 'remote_access_connected' | 'identity_restored' |
  'provider_routing_restored' | 'chat_recovery_started' | 'first_chat_resumed' |
  'window_ready' | 'window_skipped';

const recorded = new Set<StartupPhase>();

export function recordDesktopStartupPhase(phase: StartupPhase): void {
  if (process.type !== 'browser' || recorded.has(phase)) return;
  recorded.add(phase);
  const elapsedMs = phase === 'process_start' ? 0 : performance.now();
  const at = new Date(performance.timeOrigin + elapsedMs).toISOString();
  console.warn(`[DesktopStartup] ${at} pid=${process.pid} elapsedMs=${Math.round(elapsedMs)} phase=${phase}`);
}
