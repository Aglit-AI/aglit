import fs from 'fs';
import path from 'path';
import { isDeepStrictEqual } from 'node:util';

type ApprovalIdentity = {
  id: string;
  employeeId: string;
  sessionId?: string;
  sessionPath?: string;
  requestedAt: string;
  toolName: string;
  pausedType?: string;
  arguments?: Record<string, unknown>;
};

/** The old logger marked delivery of a question completed while its durable
 * manual interaction remained pending. This is never a native/tool approval. */
export function isDeliveredClarificationRecord(entry: ApprovalIdentity, record: Record<string, any>): boolean {
  return entry.pausedType === 'manual' && entry.toolName === 'p1_system' &&
    entry.arguments?.action === 'request_clarification' && record.request?.toolName === 'p1_system' &&
    isDeepStrictEqual(record.request?.arguments, JSON.parse(JSON.stringify(entry.arguments))) &&
    record.metadata?.employeeId === entry.employeeId && record.metadata?.status === 'completed' &&
    record.metadata?.isExecuting === false && typeof record.metadata?.completedAt === 'string' &&
    record.metadata?.approvalStatus == null && record.metadata?.resolvedAt == null &&
    record.metadata?.approvalDecisionActor == null && record.isError === false &&
    record.response?.isError === false && record.response?._meta?.action === 'request_clarification' &&
    record.response?._meta?.success === true && record.response?._meta?.executionId === entry.id &&
    Date.parse(record.metadata.completedAt) >= Date.parse(entry.requestedAt);
}

/** Resolve existing evidence only. A saved path can outlive a session migration; neither
 * the pending entry nor a filename is sufficient authority to create or decide a record. */
export function findOriginalApprovalRecord(
  entry: ApprovalIdentity,
  canonicalSessionPath: string | null,
  allowDeliveredClarification = false
): { filePath: string; record: Record<string, any> } | null {
  if (!/^[a-zA-Z0-9-]+$/.test(entry.id) || !entry.employeeId || !entry.sessionId) return null;
  const roots = new Set(
    [entry.sessionPath, canonicalSessionPath].filter(
      (value): value is string => typeof value === 'string' && value.trim().length > 0
    ).map(value => path.resolve(value))
  );
  const matches = new Map<string, { filePath: string; record: Record<string, any> }>();
  for (const root of roots) {
    const directory = path.join(root, 'tool-use');
    let names: string[];
    try {
      if (fs.lstatSync(root).isSymbolicLink() || fs.lstatSync(directory).isSymbolicLink()) return null;
      names = fs.readdirSync(directory).filter(name => name.endsWith(`_${entry.id}.json`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      return null;
    }
    for (const name of names) {
      try {
        const filePath = path.join(directory, name);
        const stat = fs.lstatSync(filePath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) return null;
        const record = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
        const metadata = record.metadata;
        if (allowDeliveredClarification && canonicalSessionPath && root === path.resolve(canonicalSessionPath) &&
            metadata?.toolUseFileName === name && metadata?.toolUseFilePath === filePath &&
            isDeliveredClarificationRecord(entry, record)) {
          matches.set(fs.realpathSync(filePath), { filePath, record });
          continue;
        }
        if (metadata?.id !== entry.id || metadata?.employeeId !== entry.employeeId ||
            metadata?.sessionId !== entry.sessionId ||
            (metadata?.requestedAt ?? record.timestamp) !== entry.requestedAt ||
            metadata?.status !== 'pending' ||
            (metadata?.approvalStatus != null && metadata.approvalStatus !== 'pending') ||
            (record.response?.status != null && record.response.status !== 'pending_approval') ||
            metadata?.completedAt != null || record.request?.toolName !== entry.toolName) return null;
        matches.set(fs.realpathSync(filePath), { filePath, record });
      } catch { return null; }
    }
  }
  return matches.size === 1 ? matches.values().next().value ?? null : null;
}
