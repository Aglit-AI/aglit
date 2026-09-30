import type { ReactNode } from 'react';

import { buildRemoteBrowserRoutePath } from '@aglit-ai/types';

import { navigateEmployeeChatLink } from '../employeeChatLinkNavigation';

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** Use only the existing chat target returned by the authorized task tool. */
export function resolveTaskChatHref(task: Record<string, unknown>): string | null {
  const target = record(task.chatTarget);
  const deviceId = text(target?.deviceId);
  const sessionId = text(target?.sessionId);
  if (!deviceId || !sessionId) return null;
  const path = buildRemoteBrowserRoutePath('deviceChatSession', {
    employeeId: deviceId,
    sessionId,
  });
  const workspaceId = text(target?.workspaceId);
  return workspaceId ? `${path}?workspaceId=${encodeURIComponent(workspaceId)}` : path;
}

export function TaskChatLink({
  task,
  children,
  className,
}: {
  task: Record<string, unknown>;
  children: ReactNode;
  className?: string;
}) {
  const href = resolveTaskChatHref(task);
  if (!href) {
    return (
      <span className={className} title="No existing task chat available">
        {children}
      </span>
    );
  }
  return (
    <a
      href={href}
      className={className}
      title="Open existing task chat"
      onClick={event => {
        event.stopPropagation();
        navigateEmployeeChatLink(href, event);
      }}
    >
      {children}
    </a>
  );
}
