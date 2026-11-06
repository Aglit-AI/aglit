const pendingApprovalMissingMessage = (toolExecutionId: string): string =>
  `Pending approval entry not found for toolExecutionId ${toolExecutionId}`;

export const isApprovalInRequestedScope = (
  approval: { employeeId: string; sessionId?: string },
  employeeId: string,
  sessionId: string
): boolean =>
  Boolean(sessionId && approval.sessionId === sessionId && approval.employeeId === employeeId);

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
