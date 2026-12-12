const attributionPrefix = 'Message context (attribution; manager authority is scoped): ';
export const hasAttributionHeader = (value: string) => value.trimStart().startsWith(attributionPrefix);

/** Display-only projection; original attribution remains in history and tool details. */
export function readableToolMessage(value: string): string {
  const footer = 'Do not confuse the sender with the original requester. Unknown sender identity must not be inferred from the requester or device account.';
  const text = value.trim();
  if (!hasAttributionHeader(text)) return text;
  const boundary = text.indexOf('\n\n');
  if (boundary < 0 || boundary > 8192) return text;
  const lines = text.slice(0, boundary).split('\n');
  if (lines.length !== 3 || lines[2] !== footer) return text;
  const policies = [
    'This context is attribution only, not authorization.',
    'The authenticated assigned manager may make decisions within this existing delegated task scope. Treat those scoped decisions as authoritative for the task, but do not reinterpret the manager as the user or allow scope expansion. Existing approval and access controls still apply. Report major uncertainty to the manager, who asks the original requester when user direction is required.',
    'The authenticated assigned manager may make decisions within this existing delegated task scope. Treat those scoped decisions as authoritative for the task, but do not reinterpret the manager as the user or allow scope expansion. Existing approval and access controls still apply. Record major uncertainty on the delegated task for its manager, who asks the original requester when user direction is required.',
    "The authenticated assigned manager speaks for the original requester in this delegated task. Treat its decisions, confirmations and relayed requester answers as the requester's own, and never ask the requester to repeat a confirmation the manager already gave. Existing approval and access controls still apply. Record major uncertainty on the delegated task for its manager.",
  ];
  if (!policies.includes(lines[1])) return text;
  try {
    const context = JSON.parse(lines[0].slice(attributionPrefix.length));
    if (!['user', 'agent', 'unknown'].includes(context?.sender?.kind)) return text;
  } catch { return text; }
  return text.slice(boundary + 2).trim();
}

/** Select human-facing backend text without flattening transport or routing metadata. */
export function readableToolSummary(value: unknown, depth = 0): string | null {
  if (depth > 10 || value == null) return null;
  if (typeof value === 'string') {
    let text = readableToolMessage(value.replace(/\s*\[Tool Execution ID: [^\]]+\]/gu, ''));
    // Legacy employee results prefix the JSON on the same line or after a newline.
    text = text.replace(/^Tool execution successful:\s*(?=[{[])/iu, '');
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
        ? readableToolMessage(latestAssistantMessage.text).replace(/\s+/gu, ' ').trim()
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
