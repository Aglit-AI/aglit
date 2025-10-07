import type { ChildProcess } from 'child_process';

interface ExecuteOneShotEntry {
  process: ChildProcess;
  agentId: string;
  startTime: number;
  sessionId?: string;
  writeEvent?: (event: Record<string, unknown>) => void;
  terminate?: (signal?: NodeJS.Signals) => void;
}

const activeCliProcesses = new Map<string, ExecuteOneShotEntry>();

export function registerExecuteOneShotProcess(streamId: string, entry: ExecuteOneShotEntry): void {
  if (!streamId) {
    return;
  }
  activeCliProcesses.set(streamId, entry);
}

export function updateExecuteOneShotProcess(streamId: string, patch: Partial<ExecuteOneShotEntry>): void {
  const existing = activeCliProcesses.get(streamId);
  if (!existing) {
    return;
  }
  activeCliProcesses.set(streamId, { ...existing, ...patch });
}

export function unregisterExecuteOneShotProcess(streamId: string): void {
  if (!streamId) {
    return;
  }
  activeCliProcesses.delete(streamId);
}

export function killExecuteOneShotProcess(streamId: string, signal: NodeJS.Signals = 'SIGTERM'): boolean {
  const entry = activeCliProcesses.get(streamId);
  if (!entry) {
    console.log(`⚠️ [ExecuteOneShotRegistry] No active process found for streamId: ${streamId}`);
    return false;
  }

  const { process, agentId, terminate } = entry;

  try {
    console.log(`🛑 [ExecuteOneShotRegistry] Killing CLI process for agent ${agentId}, streamId: ${streamId}`);

    if (typeof terminate === 'function') {
      terminate(signal);
    } else if (process && typeof process.kill === 'function') {
      process.kill(signal);
      setTimeout(() => {
        if (activeCliProcesses.has(streamId)) {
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

export function findProcessBySessionId(sessionId: string | undefined): { streamId: string; entry: ExecuteOneShotEntry } | undefined {
  if (!sessionId) {
    return undefined;
  }

  for (const [streamId, entry] of activeCliProcesses.entries()) {
    if (entry.sessionId === sessionId) {
      return { streamId, entry };
    }
  }
  return undefined;
}

export function emitEventToProcess(streamId: string, event: Record<string, unknown>): boolean {
  const entry = activeCliProcesses.get(streamId);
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
  const result = findProcessBySessionId(sessionId);
  if (!result) {
    return false;
  }
  return emitEventToProcess(result.streamId, event);
}

export function killProcessBySessionId(sessionId: string | undefined, signal: NodeJS.Signals = 'SIGTERM'): boolean {
  const result = findProcessBySessionId(sessionId);
  if (!result) {
    return false;
  }
  return killExecuteOneShotProcess(result.streamId, signal);
}

