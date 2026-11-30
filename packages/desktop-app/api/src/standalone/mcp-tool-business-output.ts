const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const RESOURCE_KEYS = new Set(['sessionResourceUri', 'sessionResourceMarkdown']);

/** Strings shorter than this are kept even when repeated: ids, statuses and links stay cheap. */
const REPEATED_TEXT_MIN_LENGTH = 200;
export const REPEATED_TEXT_PLACEHOLDER = '[shown in the text above]';

/**
 * Every model call resends earlier tool results, so a long value that the readable text
 * already carries (terminal output, file contents) is replaced by a short pointer. All keys
 * and every value that does not appear verbatim, raw or JSON-escaped, are kept.
 */
export function omitRepeatedText(value: unknown, nativeText: string, depth = 0): unknown {
  if (typeof value === 'string') {
    if (value.length < REPEATED_TEXT_MIN_LENGTH || !nativeText) return value;
    return nativeText.includes(value) || nativeText.includes(JSON.stringify(value).slice(1, -1))
      ? REPEATED_TEXT_PLACEHOLDER
      : value;
  }
  if (depth > 8) return value;
  // The top-level record always keeps its keys; only nested values collapse.
  if (depth > 0 && (Array.isArray(value) || isRecord(value)) && nativeText) {
    const serialized = JSON.stringify(value);
    if (serialized.length >= REPEATED_TEXT_MIN_LENGTH && nativeText.includes(serialized)) {
      return REPEATED_TEXT_PLACEHOLDER;
    }
  }
  if (Array.isArray(value)) return value.map(item => omitRepeatedText(item, nativeText, depth + 1));
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) result[key] = omitRepeatedText(item, nativeText, depth + 1);
    return result;
  }
  return value;
}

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
  const content = Array.isArray(result.content) ? [...result.content] : [];
  // A barge-in already shown as its own text block is not repeated in the runtime
  // messages or as the [USER MESSAGE] copy inside the hint.
  const shownText = content
    .map(item => (isRecord(item) && typeof item.text === 'string' ? item.text : ''))
    .join('\n');
  const userMessage = typeof fields.x_aglit_user_msg === 'string' ? fields.x_aglit_user_msg.trim() : '';
  if (userMessage && shownText.includes(userMessage)) {
    delete fields.x_aglit_user_msg;
    if (typeof fields.x_aglit_ai_hint === 'string') {
      const marker = '[USER MESSAGE] ';
      const at = fields.x_aglit_ai_hint.indexOf(marker);
      if (at >= 0 && fields.x_aglit_ai_hint.slice(at + marker.length).trim().startsWith(userMessage)) {
        const after = fields.x_aglit_ai_hint.slice(at + marker.length).trim().slice(userMessage.length);
        fields.x_aglit_ai_hint = `${fields.x_aglit_ai_hint.slice(0, at)}${marker}(shown above)${after}`;
      }
    }
  }
  if (!Object.keys(fields).length) return { ...result, content } as unknown as T;
  const text = '[AGLIT RUNTIME MESSAGES]\n' + JSON.stringify({ _meta: fields });
  if (isRecord(result.structuredContent)) {
    // A view with no new output keeps the previous output for UI previews only;
    // the model already received it in that earlier result.
    const structured =
      result.structuredContent.outputUnchanged === true && typeof result.structuredContent.output === 'string'
        ? { ...result.structuredContent, output: '[unchanged since the last view]' }
        : result.structuredContent;
    const businessText = JSON.stringify(structured);
    if (
      !content.some(
        item => isRecord(item) && typeof item.text === 'string' && item.text.includes(businessText)
      )
    ) {
      const nativeText = content
        .map(item => (isRecord(item) && typeof item.text === 'string' ? item.text : ''))
        .join('\n');
      content.push({
        type: 'text',
        text: '[TOOL RESULT]\n' + JSON.stringify(omitRepeatedText(structured, nativeText)),
      });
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
