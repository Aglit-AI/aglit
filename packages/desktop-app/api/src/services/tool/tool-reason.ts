/**
 * Fallback for tool reason - just return the x_aglit_ai_tool_reason if provided.
 * Each tool is responsible for its own annotation.
 */
export function buildDefaultToolReason(
  _actionType: string,
  meta: Record<string, any> = {}
): string {
  const reason = meta?.x_aglit_ai_tool_reason;
  if (typeof reason === 'string' && reason.trim()) {
    return reason.trim();
  }
  return '';
}
