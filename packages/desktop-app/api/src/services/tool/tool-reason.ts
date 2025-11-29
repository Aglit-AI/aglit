/**
 * Fallback for tool reason - return toolReason or x_aglit_ai_tool_reason if provided.
 * Each tool is responsible for its own annotation.
 */
export function buildDefaultToolReason(
  _actionType: string,
  meta: Record<string, any> = {}
): string {
  // Check toolReason first (set by tool implementations), then fall back to x_aglit_ai_tool_reason
  const reason = meta?.toolReason ?? meta?.x_aglit_ai_tool_reason;
  if (typeof reason === 'string' && reason.trim()) {
    return reason.trim();
  }
  return '';
}
