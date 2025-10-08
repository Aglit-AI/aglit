interface KillableProcess {
  kill: (signal?: NodeJS.Signals) => void;
}

interface ProviderInvocationEntry {
  process?: KillableProcess;
  agentId: string;
  startTime: number;
  sessionId?: string;
  writeEvent?: (event: Record<string, unknown>) => void;
  terminate?: (signal?: NodeJS.Signals) => void;
}

const activeInvocations = new Map<string, ProviderInvocationEntry>();

export function registerProviderInvocation(streamId: string, entry: ProviderInvocationEntry): void {
  if (!streamId) {
    return;
  }
  activeInvocations.set(streamId, entry);
}

export function updateProviderInvocation(streamId: string, patch: Partial<ProviderInvocationEntry>): void {
  const existing = activeInvocations.get(streamId);
  if (!existing) {
    return;
  }
  activeInvocations.set(streamId, { ...existing, ...patch });
}

export function unregisterProviderInvocation(streamId: string): void {
  if (!streamId) {
    return;
  }
  activeInvocations.delete(streamId);
}

export function killProviderInvocation(streamId: string, signal: NodeJS.Signals = 'SIGTERM'): boolean {
  const entry = activeInvocations.get(streamId);
  if (!entry) {
    console.log(`⚠️ [ExecuteOneShotRegistry] No active process found for streamId: ${streamId}`);
    return false;
  }

  const { process, agentId, terminate } = entry;

  try {
    console.log(`🛑 [ExecuteOneShotRegistry] Killing CLI process for agent ${agentId}, streamId: ${streamId}`);

    if (typeof terminate === 'function') {
      terminate(signal);
    }

    if (process && typeof process.kill === 'function') {
      process.kill(signal);
      setTimeout(() => {
        if (activeInvocations.has(streamId)) {
          console.log(`⚠️ [ExecuteOneShotRegistry] Force killing process for streamId: ${streamId}`);
          try {
            process.kill('SIGKILL');
          } catch (killError) {
            console.warn('⚠️ [ExecuteOneShotRegistry] Failed to force kill process:', killError);
          }
        }
      }, 2000);
    }

    return true;
  } catch (error) {
    console.error(`❌ [ExecuteOneShotRegistry] Failed to kill process for streamId ${streamId}:`, error);
    return false;
  }
}

export function findInvocationBySessionId(sessionId: string | undefined): { streamId: string; entry: ProviderInvocationEntry } | undefined {
  if (!sessionId) {
    return undefined;
  }

  for (const [streamId, entry] of activeInvocations.entries()) {
    if (entry.sessionId === sessionId) {
      return { streamId, entry };
    }
  }
  return undefined;
}

export function emitEventToProcess(streamId: string, event: Record<string, unknown>): boolean {
  const entry = activeInvocations.get(streamId);
  if (!entry || typeof entry.writeEvent !== 'function') {
    return false;
  }

  try {
    entry.writeEvent(event);
    return true;
  } catch (error) {
    console.warn('⚠️ [ExecuteOneShotRegistry] Failed to emit event to process:', error);
    return false;
  }
}

export function emitEventToSession(sessionId: string | undefined, event: Record<string, unknown>): boolean {
  const result = findInvocationBySessionId(sessionId);
  if (!result) {
    return false;
  }
  return emitEventToProcess(result.streamId, event);
}

export function killProcessBySessionId(sessionId: string | undefined, signal: NodeJS.Signals = 'SIGTERM'): boolean {
  const result = findInvocationBySessionId(sessionId);
  if (!result) {
    return false;
  }
  return killProviderInvocation(result.streamId, signal);
}
