import { recordNativeTurnTiming } from './nativeComputerDiagnostics';
let sequence = 0;
type Phase = 'accepted' | 'message_saved' | 'runtime_ready' | 'account_ready' | 'thread_ready' | 'turn_started' | 'first_response' | 'provider_complete' | 'provider_error' | 'complete' | 'stopped' | 'error';

/** Local diagnostics only. Never include account/session IDs, prompts, URLs or credentials. */
export function startMobileTurnTiming() {
  const run = ++sequence, started = performance.now();
  let previous = started;
  const phases = new Set<Phase>();
  return { mark(phase: Phase) {
    if (phases.has(phase)) return;
    phases.add(phase);
    const now = performance.now();
    const value = { run, phase, elapsedMs: Math.round(now - started), phaseMs: Math.round(now - previous) };
    recordNativeTurnTiming(value);
    console.info('[MobileTurnTiming]', JSON.stringify(value));
    previous = now;
  } };
}
export type MobileTurnTiming = ReturnType<typeof startMobileTurnTiming>;
