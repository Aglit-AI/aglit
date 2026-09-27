const pendingApprovalMissingMessage = (toolExecutionId: string): string =>
  `Pending approval entry not found for toolExecutionId ${toolExecutionId}`;

export const isApprovalInRequestedScope = (
  approval: { agentId: string; sessionId?: string },
  agentId: string,
  sessionId: string
): boolean =>
  Boolean(sessionId && approval.sessionId === sessionId && approval.agentId === agentId);

export const resolvePendingApprovalIdempotently = async ({
  toolExecutionId,
  resolve,
  hadPendingApproval,
  hasPendingApproval,
}: {
  toolExecutionId: string;
  resolve: () => Promise<void>;
  hadPendingApproval: boolean;
  hasPendingApproval: () => boolean;
}): Promise<'resolved' | 'already_resolved'> => {
  try {
    await resolve();
    return 'resolved';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      message !== pendingApprovalMissingMessage(toolExecutionId) ||
      !hadPendingApproval ||
      hasPendingApproval()
    ) {
      throw error;
    }
    return 'already_resolved';
  }
};
