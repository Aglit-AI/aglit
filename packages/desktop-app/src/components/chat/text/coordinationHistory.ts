/** Keep historical employee projections out of the normal manager conversation.
 * Original records remain on disk and available in diagnostic history.
 */
export function isLegacyEmployeeProjection(message: { metadata?: Record<string, unknown> }): boolean {
  return message.metadata?.source === 'employee_task_report' || Boolean(message.metadata?.sharedChatSource);
}
