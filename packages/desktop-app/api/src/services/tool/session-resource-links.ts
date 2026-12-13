import type { CallToolResult } from '@aglit-ai/types';

type PublishedResource = { employeeId?: string; sessionId?: string; status?: string };

/** Runs after publication; metadata alone must never invent a usable resource. */
export function attachSessionResourceLink(
  result: CallToolResult,
  context?: { employeeId?: string; sessionId?: string; deviceId?: string },
  publishedResources?: Record<string, PublishedResource | undefined>
): CallToolResult {
  const streamId = result._meta?.streamId;
  const resource = typeof streamId === 'string' ? publishedResources?.[streamId] : undefined;
  if (
    result.isError ||
    result._meta?.agentToolError === true ||
    !context?.employeeId ||
    !context.sessionId ||
    typeof streamId !== 'string' ||
    !streamId.trim() ||
    !resource ||
    (resource.employeeId && resource.employeeId !== context.employeeId) ||
    (resource.sessionId && resource.sessionId !== context.sessionId) ||
    (result._meta?.sessionId && result._meta.sessionId !== context.sessionId) ||
    resource.status === 'ended' ||
    resource.status === 'error'
  )
    return result;
  const deviceQuery = context.deviceId?.trim()
    ? `?deviceId=${encodeURIComponent(context.deviceId.trim())}`
    : '';
  const uri = `/session-resources/${encodeURIComponent(context.employeeId)}/${encodeURIComponent(context.sessionId)}/${encodeURIComponent(streamId)}${deviceQuery}`;
  const markdown = `[Open resource](${uri})`;
  const content = Array.isArray(result.content) ? result.content : [];
  const alreadyLinked = content.some(
    item =>
      item?.type === 'text' && typeof item.text === 'string' && item.text.includes(`](${uri})`)
  );
  return {
    ...result,
    _meta: { ...result._meta, sessionResourceUri: uri, sessionResourceMarkdown: markdown },
    structuredContent: {
      ...(result.structuredContent && typeof result.structuredContent === 'object'
        ? result.structuredContent
        : {}),
      sessionResourceUri: uri,
      sessionResourceMarkdown: markdown,
    },
    content: alreadyLinked
      ? content
      : [...content, { type: 'text', text: `Live resource: ${markdown}` }],
  };
}
