import type { RuntimeApi } from '@aglit-ai/types';

export type OversightItem = RuntimeApi.ApprovalOversightItem;
export type OversightApproval = RuntimeApi.ApprovalOversightApproval;
export type OversightResult = RuntimeApi.ApprovalOversightDecisionResult;

export const oversightKey = (row: OversightItem) =>
  JSON.stringify([row.workspaceId, row.deviceId, row.employeeId, row.sessionId, row.id]);

export function approvalPage(items: readonly OversightItem[], page: number, size: number) {
  const approvals = items.filter((item): item is OversightApproval => item.kind === 'approval');
  const pageSize = Math.max(1, Math.floor(size) || 1);
  const totalPages = Math.max(1, Math.ceil(approvals.length / pageSize));
  const currentPage = Math.max(0, Math.min(Math.floor(page) || 0, totalPages - 1));
  return {
    totalPages,
    currentPage,
    rows: approvals.slice(currentPage * pageSize, (currentPage + 1) * pageSize),
  };
}

// Capture exact visible request identities before the first await. Never query an approve-all
// endpoint or expand the set when a new row arrives during native approval prompts.
export function snapshotEligiblePage(rows: readonly OversightApproval[]): OversightApproval[] {
  const seen = new Set<string>();
  return rows
    .filter(row => {
      const key = oversightKey(row);
      if (row.canApprove !== true || row.canBatchApprove !== true || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(row => ({ ...row }));
}

export async function decideApprovalSnapshot(
  rows: readonly OversightApproval[],
  decide: (row: OversightApproval) => Promise<OversightResult>
): Promise<Array<OversightResult & { key: string }>> {
  const snapshot = rows.map(row => ({ ...row }));
  const results: Array<OversightResult & { key: string }> = [];
  for (const row of snapshot) {
    const key = oversightKey(row);
    if (row.canApprove !== true) {
      results.push({
        id: row.id,
        key,
        status: 'denied',
        message: row.denialReason || 'Approval unavailable.',
      });
      continue;
    }
    try {
      const result = await decide(row);
      if (
        result.id !== row.id ||
        !['approved', 'rejected', 'already_resolved', 'denied', 'failed'].includes(result.status)
      )
        throw new Error('Approval response identity or status changed.');
      results.push({ ...result, key });
    } catch {
      results.push({
        id: row.id,
        key,
        status: 'failed',
        message: 'Decision could not be verified. Refresh this request.',
      });
    }
  }
  return results;
}
