const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const RESOURCE_KEYS = new Set(['sessionResourceUri', 'sessionResourceMarkdown']);

/** Some MCP clients prefer structuredContent over native content and hide _meta. */
export function normalizeMcpBusinessOutput<T extends Record<string, unknown>>(result: T): T {
  const metadata = isRecord(result._meta) ? result._meta : null;
  // Follow-ups are delivered in native content. A structured status/result masks
  // that content in Codex, consuming the mailbox without showing its messages.
  if (
    (typeof metadata?.x_aglit_user_msg === 'string' && metadata.x_aglit_user_msg.trim()) ||
    (Array.isArray(metadata?.x_aglit_agent_messages) && metadata.x_aglit_agent_messages.length > 0)
  ) {
    const { structuredContent: _structured, ...nativeResult } = result;
    const notice = metadata?.x_aglit_ai_hint;
    return {
      ...nativeResult,
      ...(typeof notice === 'string' && notice.trim()
        ? {
            content: [
              ...(Array.isArray(nativeResult.content) ? nativeResult.content : []),
              { type: 'text', text: notice },
            ],
          }
        : {}),
    } as T;
  }
  const structured = isRecord(result.structuredContent) ? result.structuredContent : null;
  if (structured && Object.keys(structured).some(key => !RESOURCE_KEYS.has(key))) return result;

  const business = isRecord(metadata?.result) ? metadata.result : null;
  if (business) {
    return { ...result, structuredContent: { ...business, ...structured } };
  }
  // Native content already carries the readable response and live resource link.
  // A reference-only structured object must not mask that response.
  if (structured) {
    const { structuredContent: _referenceOnly, ...nativeResult } = result;
    return nativeResult as T;
  }
  return result;
}
