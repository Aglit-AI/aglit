import { buildRemoteBrowserRoutePath, type MessageOrigin } from '@aglit-ai/types';

/** Read only backend author provenance. A requester or destination is never the source. */
export function getMessageOriginLink(message: { metadata?: Record<string, unknown> }) {
  const author = message.metadata?.author as Record<string, unknown> | undefined;
  if (author?.kind !== 'agent') return null;
  const origin = author.origin as MessageOrigin | undefined;
  if (
    !origin ||
    !['task', 'chat', 'project'].includes(origin.kind) ||
    typeof origin.title !== 'string' ||
    !origin.title.trim() ||
    ['agentId', 'sessionId', 'deviceId', 'workspaceId'].some(
      key =>
        typeof origin[key as keyof MessageOrigin] !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(String(origin[key as keyof MessageOrigin]))
    ) ||
    origin.agentId !== author.id
  )
    return null;
  const kind = origin.kind === 'project' ? 'Project' : origin.kind;
  const href =
    buildRemoteBrowserRoutePath('deviceChatSession', {
      employeeId: origin.deviceId,
      sessionId: origin.sessionId,
    }) + `?workspaceId=${encodeURIComponent(origin.workspaceId)}`;
  const source = origin.kind === 'task' ? origin.ticketId?.trim() || origin.taskId : origin.title;
  if (!source) return null;
  return { label: `Sent from ${kind} ${source}`, href };
}
