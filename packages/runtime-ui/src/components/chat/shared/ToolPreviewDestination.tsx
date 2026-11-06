import type { ReactNode } from 'react';

import type { ToolPreviewNavigation } from '@aglit-ai/types';

import { navigateEmployeeChatLink } from '../../employeeChatLinkNavigation';
import { resolveTaskChatHref } from '../../tasks/TaskChatLink';

const readString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/** Only a complete, backend-projected scoped destination can make a receipt navigable. */
export function resolveToolPreviewNavigation(value: unknown): ToolPreviewNavigation | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const path = readString(candidate.path);
  const sessionId = readString(candidate.sessionId);
  const employeeId = readString(candidate.employeeId);
  const deviceId = readString(candidate.deviceId);
  if (
    candidate.kind !== 'chat' ||
    !path ||
    !sessionId ||
    !employeeId ||
    !deviceId
  ) {
    return null;
  }
  const canonicalPath = resolveTaskChatHref({ chatTarget: { deviceId, sessionId } });
  if (!canonicalPath) return null;
  const legacy = path.split('/');
  const isLegacyPath = legacy.length === 7 && legacy[1] === 'devices' &&
    legacy[2] === encodeURIComponent(deviceId) && legacy[3] === 'workspaces' &&
    Boolean(legacy[4]) && legacy[5] === 'chats' && legacy[6] === encodeURIComponent(sessionId);
  if (path !== canonicalPath && !isLegacyPath) return null;
  return { kind: 'chat', path: canonicalPath, sessionId, employeeId, deviceId };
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
        navigateEmployeeChatLink(target.path, event);
      }}
    >
      {children}
    </a>
  );
}
