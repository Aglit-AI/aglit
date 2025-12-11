/**
 * Fallback for tool reason - return toolReason or x_aglit_ai_tool_reason if provided.
 * Each tool is responsible for its own annotation.
 */
export function buildDefaultToolReason(
  actionType: string,
  meta: Record<string, any> = {}
): string {
  const pickString = (...candidates: Array<unknown>): string | null => {
    for (const candidate of candidates) {
      if (typeof candidate === 'string') {
        const trimmed = candidate.trim();
        if (trimmed.length > 0) {
          return trimmed;
        }
      }
    }
    return null;
  };

  // Prefer explicit tool reason fields first
  const explicitReason = pickString(
    meta?.toolReason,
    meta?.x_aglit_ai_tool_reason,
    meta?.reason,
    meta?.justification,
    meta?.description,
    meta?.note
  );
  if (explicitReason) {
    return explicitReason;
  }

  // Fall back to display names / tool identifiers if available
  const labelReason = pickString(meta?.displayName, meta?.toolName, meta?.actionLabel);
  if (labelReason) {
    return labelReason;
  }

  // Final fallback: humanize the action type so annotations still render
  if (typeof actionType === 'string' && actionType.trim().length > 0) {
    const normalized = actionType
      .trim()
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/\b\w/g, char => char.toUpperCase());
    if (normalized.length > 0) {
      return normalized;
    }
  }

  return 'Tool action';
}
