import { execFileSync } from 'node:child_process';

type OwnerRecord = {
  streamId: string;
  agentId: string;
  sessionId?: string;
  provider?: string;
  pid?: number;
  ownerProcessPid?: number;
  status?: string;
  pausedByUser?: boolean;
  finalized?: boolean;
  grokSessionId?: string;
  startTime?: number;
};

/** An authorized replacement may release a detached CLI whose app owner has exited.
 * Never treat an unknown owner, a retained live generation or another chat as a duplicate.
 */
export function findOrphanedProviderReplacements<T extends OwnerRecord>(input: {
  records: readonly T[];
  agentId: string;
  sessionId: string;
  provider?: string;
  replacementPid?: number;
  ownerPid: number;
  isAlive: (pid: number) => boolean;
}): T[] {
  // Grok has a dedicated CLI per chat; Codex hosts may be shared across threads.
  if (input.provider !== 'grok') return [];
  return input.records.filter(record =>
    record.agentId === input.agentId &&
    record.sessionId === input.sessionId &&
    record.provider === input.provider &&
    (!record.status || record.status === 'active' || record.status === 'releasing') &&
    record.pausedByUser !== true && record.finalized !== true &&
    Number.isInteger(record.pid) && record.pid! > 0 &&
    record.pid !== input.replacementPid && record.pid !== input.ownerPid &&
    Number.isInteger(record.ownerProcessPid) && record.ownerProcessPid! > 0 &&
    record.ownerProcessPid !== input.ownerPid &&
    !input.isAlive(record.ownerProcessPid!) && input.isAlive(record.pid!)
  );
}

/** Verify OS identity before signalling a persisted PID, which may have been reused. */
export function isBoundOrphanGrokProcess(record: OwnerRecord): boolean {
  if (record.provider !== 'grok' || !record.grokSessionId || !record.pid || !record.startTime) return false;
  try {
    const birth = execFileSync('/bin/ps', ['-p', String(record.pid), '-o', 'lstart='], {
      encoding: 'utf8', timeout: 1000, maxBuffer: 1024,
    }).trim();
    if (!isMatchingProviderBirth(birth, record.startTime)) return false;
    const command = execFileSync('/bin/ps', ['-p', String(record.pid), '-o', 'command='], {
      encoding: 'utf8', timeout: 1000, maxBuffer: 256 * 1024,
    }).trim();
    return isBoundGrokCommand(command, record.grokSessionId);
  } catch {
    return false;
  }
}

export function isBoundGrokCommand(command: string, nativeSessionId: string): boolean {
  // Read only the CLI flags before -p: user prompt text must never establish identity.
  const flags = command.split(/\s-p\s/)[0];
  const executable = flags.split(/\s+/)[0];
  if (!/(?:^|\/)grok$/.test(executable)) return false;
  const resume = flags.match(/(?:^|\s)-r\s+(\S+)/);
  return resume?.[1] === nativeSessionId;
}

export function isMatchingProviderBirth(birth: string, startTime: number): boolean {
  const timestamp = Date.parse(birth);
  return Number.isFinite(timestamp) && Number.isFinite(startTime) &&
    Math.abs(timestamp - startTime) <= 5 * 60 * 1000;
}
