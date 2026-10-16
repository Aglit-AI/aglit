import fs from 'fs';
import path from 'path';

type ApprovalIdentity = {
  id: string;
  agentId: string;
  sessionId?: string;
  sessionPath?: string;
  requestedAt: string;
  toolName: string;
};

/** Resolve existing evidence only. A saved path can outlive a session migration; neither
 * the pending entry nor a filename is sufficient authority to create or decide a record. */
export function findOriginalApprovalRecord(
  entry: ApprovalIdentity,
  canonicalSessionPath: string | null
): { filePath: string; record: Record<string, any> } | null {
  if (!/^[a-zA-Z0-9-]+$/.test(entry.id) || !entry.agentId || !entry.sessionId) return null;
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
        if (metadata?.id !== entry.id || metadata?.agentId !== entry.agentId ||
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
