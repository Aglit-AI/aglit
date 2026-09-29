const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const RESOURCE_KEYS = new Set(['sessionResourceUri', 'sessionResourceMarkdown']);

/** Runtime control messages are part of tool delivery, never optional UI metadata. */
export function appendMcpControlMessages<T extends Record<string, unknown>>(
  result: T,
  sourceMeta: unknown = result._meta
): T {
  const meta = isRecord(sourceMeta) ? sourceMeta : {};
  const fields: Record<string, unknown> = {};
  for (const key of [
    'x_aglit_user_msg',
    'x_aglit_ai_hint',
    'x_aglit_ai_warning',
    'x_aglit_resource_hint',
  ]) {
    if (typeof meta[key] === 'string' && meta[key].trim()) fields[key] = meta[key];
  }
  for (const key of ['x_aglit_agent_messages', 'x_aglit_ai_warnings']) {
    if (Array.isArray(meta[key])) {
      const messages = meta[key].filter(
        (value): value is string => typeof value === 'string' && Boolean(value.trim())
      );
      if (messages.length) fields[key] = messages;
    }
  }
  if (!Object.keys(fields).length) return result;
  const text = '[AGLIT RUNTIME MESSAGES]\n' + JSON.stringify({ _meta: fields });
  const content = Array.isArray(result.content) ? [...result.content] : [];
  if (isRecord(result.structuredContent)) {
    const businessText = JSON.stringify(result.structuredContent);
    if (
      !content.some(
        item => isRecord(item) && typeof item.text === 'string' && item.text.includes(businessText)
      )
    ) {
      content.push({ type: 'text', text: '[TOOL RESULT]\n' + businessText });
    }
  }
  const { structuredContent: _structured, ...nativeResult } = result;
  return {
    ...nativeResult,
    content: content.some(item => isRecord(item) && item.type === 'text' && item.text === text)
      ? content
      : [...content, { type: 'text', text }],
  } as unknown as T;
}

/** Some MCP clients prefer structuredContent over native content and hide _meta. */
export function normalizeMcpBusinessOutput<T extends Record<string, unknown>>(result: T): T {
  const metadata = isRecord(result._meta) ? result._meta : null;
  // Follow-ups must stay model-visible in native content because several MCP clients hide
  // `_meta`. Keep authenticated team coordination explicitly attributed so it cannot be
  // mistaken for user authorship or generic instruction text.
  const userFollowUp =
    typeof metadata?.x_aglit_user_msg === 'string' ? metadata.x_aglit_user_msg.trim() : '';
  const hasAgentMessages =
    Array.isArray(metadata?.x_aglit_agent_messages) && metadata.x_aglit_agent_messages.length > 0;
  const agentMessages = hasAgentMessages
    ? (metadata!.x_aglit_agent_messages as unknown[])
        .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
        .map(value => value.trim())
    : [];
  if (userFollowUp || hasAgentMessages) {
    const { structuredContent: _structured, ...nativeResult } = result;
    return appendMcpControlMessages({
      ...nativeResult,
      content: [
        ...(Array.isArray(nativeResult.content) ? nativeResult.content : []),
        ...(userFollowUp ? [{ type: 'text', text: userFollowUp }] : []),
        ...(agentMessages.length
          ? [
              {
                type: 'text',
                text: `[AGENT COORDINATION]\n${agentMessages.join('\n\n')}`,
              },
            ]
          : []),
      ],
    } as unknown as T);
  }
  const structured = isRecord(result.structuredContent) ? result.structuredContent : null;
  if (structured && Object.keys(structured).some(key => !RESOURCE_KEYS.has(key)))
    return appendMcpControlMessages(result);

  const business = isRecord(metadata?.result) ? metadata.result : null;
  if (business) {
    return appendMcpControlMessages({
      ...result,
      structuredContent: { ...business, ...structured },
    });
  }
  // Native content already carries the readable response and live resource link.
  // A reference-only structured object must not mask that response.
  if (structured) {
    const { structuredContent: _referenceOnly, ...nativeResult } = result;
    return appendMcpControlMessages(nativeResult as T, metadata);
  }
  return appendMcpControlMessages(result);
}
