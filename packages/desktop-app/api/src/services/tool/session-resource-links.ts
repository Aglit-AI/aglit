import type { CallToolResult } from '@aglit-ai/types';

/** Runs after provider response shaping and stream publication, for every tool. */
export function attachSessionResourceLink(
  result: CallToolResult,
  context?: { agentId?: string; sessionId?: string }
): CallToolResult {
  const streamId = result._meta?.streamId;
  if (
    result.isError ||
    !context?.agentId ||
    !context.sessionId ||
    typeof streamId !== 'string' ||
    !streamId.trim()
  )
    return result;
  const uri = `/session-resources/${encodeURIComponent(context.agentId)}/${encodeURIComponent(context.sessionId)}/${encodeURIComponent(streamId)}`;
  const content = result.content ?? [];
  const alreadyLinked = content.some(
    item => item.type === 'text' && item.text.includes(`](${uri})`)
  );
  return {
    ...result,
    _meta: { ...result._meta, sessionResourceUri: uri },
    structuredContent: { ...result.structuredContent, sessionResourceUri: uri },
    content: alreadyLinked
      ? content
      : [...content, { type: 'text', text: `Live resource: [Open resource](${uri})` }],
  };
}
