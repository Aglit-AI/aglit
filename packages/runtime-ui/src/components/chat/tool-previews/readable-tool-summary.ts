/** Select human-facing backend text without flattening transport or routing metadata. */
export function readableToolSummary(value: unknown, depth = 0): string | null {
  if (depth > 10 || value == null) return null;
  if (typeof value === 'string') {
    let text = value.replace(/\s*\[Tool Execution ID: [^\]]+\]/gu, '').trim();
    if (!text || /^(PENDING_APPROVAL|PENDING_EXECUTION)$/iu.test(text)) return null;
    if (/^[{[]/u.test(text)) {
      try {
        return readableToolSummary(JSON.parse(text), depth + 1);
      } catch {
        // Incomplete structured payloads are not useful preview prose.
        if (/^[{[]\s*["{[]/u.test(text)) return null;
      }
    }
    // Some MCP-facing tools append a complete machine-readable payload after a
    // useful sentence. The model still needs that payload, but the timeline does
    // not: keep the prose and leave the JSON available in tool details.
    const structuredSuffix = text.match(/\n\s*\n([[{][\s\S]*)$/u);
    if (structuredSuffix?.index !== undefined) {
      try {
        const structuredValue = JSON.parse(structuredSuffix[1]);
        text = text.slice(0, structuredSuffix.index).trim();
        // Older first-party results used boilerplate plus JSON as their entire
        // response. Keep that transport wrapper in details, not preview copy.
        if (/^Tool execution successful:\s*$/iu.test(text)) {
          return readableToolSummary(structuredValue, depth + 1);
        }
      } catch {
        // Keep ordinary prose containing braces or incomplete diagnostic output.
      }
    }
    return text.length > 600 ? `${text.slice(0, 600)}…` : text;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 20)) {
      const summary = readableToolSummary(item, depth + 1);
      if (summary) return summary;
    }
    return null;
  }
  if (typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  for (const key of ['error', 'summary', 'inspectionSummary', 'message', 'response', 'text']) {
    const summary = readableToolSummary(record[key], depth + 1);
    if (summary) return summary;
  }
  for (const key of ['structuredContent', 'result', 'content', 'output']) {
    const summary = readableToolSummary(record[key], depth + 1);
    if (summary) return summary;
  }
  // Compatibility for persisted results that predate backend-authored preview
  // summaries. This stays structural and tool-agnostic so audited metadata is
  // still authoritative and renderers do not grow tool-id conditionals.
  if (record.activity && typeof record.activity === 'object' && !Array.isArray(record.activity)) {
    const activity = record.activity as Record<string, unknown>;
    const durableState =
      record.durable_state &&
      typeof record.durable_state === 'object' &&
      !Array.isArray(record.durable_state)
        ? (record.durable_state as Record<string, unknown>)
        : null;
    const run =
      record.run && typeof record.run === 'object' && !Array.isArray(record.run)
        ? (record.run as Record<string, unknown>)
        : null;
    const task =
      record.task && typeof record.task === 'object' && !Array.isArray(record.task)
        ? (record.task as Record<string, unknown>)
        : null;
    const rawStatus = [durableState?.status, run?.status, task?.status].find(
      value => typeof value === 'string' && value.trim()
    );
    const status = typeof rawStatus === 'string' ? rawStatus.trim().replace(/[_-]+/gu, ' ') : null;
    const statusLabel = status ? `${status.charAt(0).toUpperCase()}${status.slice(1)}` : null;
    const messages = Array.isArray(activity.messages) ? activity.messages : [];
    const latestAssistantMessage = messages
      .slice()
      .reverse()
      .find(
        message =>
          message &&
          typeof message === 'object' &&
          !Array.isArray(message) &&
          (message as Record<string, unknown>).role === 'assistant' &&
          typeof (message as Record<string, unknown>).text === 'string' &&
          ((message as Record<string, unknown>).text as string).trim()
      ) as Record<string, unknown> | undefined;
    const latestText =
      typeof latestAssistantMessage?.text === 'string'
        ? latestAssistantMessage.text.replace(/\s+/gu, ' ').trim()
        : null;
    const boundedLatestText =
      latestText && latestText.length > 240 ? `${latestText.slice(0, 240).trimEnd()}…` : latestText;
    if (statusLabel && boundedLatestText) {
      return `${statusLabel} — ${boundedLatestText}`;
    }
    if (statusLabel) {
      return `Status: ${statusLabel}`;
    }
    if (boundedLatestText) {
      return boundedLatestText;
    }
    if (typeof activity.status === 'string' && activity.status.trim()) {
      const status = activity.status.trim().replace(/[_-]+/gu, ' ');
      return `Status: ${status.charAt(0).toUpperCase()}${status.slice(1)}`;
    }
  }
  return null;
}

export const resolveToolResponsePreviewSummary = (
  result: unknown,
  presentationResult: unknown
): string | null => readableToolSummary(result) ?? readableToolSummary(presentationResult);

/** Generic response cards preserve readable output before falling back to lifecycle status. */
export const resolveToolResponseFallbackSummary = (
  result: unknown,
  presentationResult: unknown,
  isExecuting = false
): string => {
  if (isExecuting) return 'Running';
  return resolveToolResponsePreviewSummary(result, presentationResult) ??
    (result == null ? 'Waiting for result' : 'Completed');
};
