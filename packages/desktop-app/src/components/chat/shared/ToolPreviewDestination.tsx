import type { ReactNode } from 'react';

import type { ToolPreviewNavigation } from '@aglit-ai/types';

import { navigateToRemoteScopedChatSession } from '../../../utils/remoteScopedNavigation';
import { resolveTaskChatHref } from '../../tasks/TaskChatLink';

const readString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/** Only a complete, backend-projected scoped destination can make a receipt navigable. */
export function resolveToolPreviewNavigation(value: unknown): ToolPreviewNavigation | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const path = readString(candidate.path);
  const sessionId = readString(candidate.sessionId);
  const agentId = readString(candidate.agentId);
  const deviceId = readString(candidate.deviceId);
  const workspaceId = readString(candidate.workspaceId);
  if (
    candidate.kind !== 'chat' ||
    !path ||
    !sessionId ||
    !agentId ||
    !deviceId ||
    !workspaceId ||
    (path !==
      `/devices/${encodeURIComponent(deviceId)}/workspaces/${encodeURIComponent(workspaceId)}/chats/${encodeURIComponent(sessionId)}` &&
      path !== `/employees/${encodeURIComponent(deviceId)}/chats/${encodeURIComponent(sessionId)}`)
  ) {
    return null;
  }
  const canonicalPath = path.startsWith('/devices/')
    ? resolveTaskChatHref({ chatTarget: { deviceId, sessionId, workspaceId } })
    : path;
  if (!canonicalPath) return null;
  return { kind: 'chat', path: canonicalPath, sessionId, agentId, deviceId, workspaceId };
}

export function ToolPreviewDestination({
  navigation,
  children,
  className,
}: {
  navigation: unknown;
  children: ReactNode;
  className?: string;
}) {
  const target = resolveToolPreviewNavigation(navigation);
  if (!target) return <div className={className}>{children}</div>;
  return (
    <a
      href={target.path}
      className={className}
      data-tool-preview-destination="chat"
      onClick={event => {
        event.stopPropagation();
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        navigateToRemoteScopedChatSession(target.sessionId, {
          agentId: target.agentId,
          deviceId: target.deviceId,
          workspaceId: target.workspaceId,
          mode: 'text',
        });
      }}
    >
      {children}
    </a>
  );
}
