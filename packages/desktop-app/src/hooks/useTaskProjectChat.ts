import { useRef } from 'react';

import { getRemoteRuntime } from '../config/remote-runtime';
import { useWebChatDockStore } from '../stores/webChatDockStore';
import type { PersistedTaskPresentationMetadata } from '../utils/persistedTaskTitle';
import { normalizeTaskChatTarget } from '../utils/taskChatTarget';
import { useOpenProjectChat } from './useTasks';
import { useToast } from './useToast';

export function useTaskProjectChat({
  project,
  deviceId,
  workspaceId,
  agentId,
}: {
  project?: PersistedTaskPresentationMetadata['project'];
  deviceId?: string | null;
  workspaceId?: string | null;
  agentId: string;
}) {
  const remote = getRemoteRuntime().enabled;
  const ready = Boolean(project && (!remote || (deviceId && workspaceId)));
  const scope = deviceId && workspaceId ? { deviceId, workspaceId, agentId } : undefined;
  const scopeKey = JSON.stringify([project?.id, deviceId, workspaceId, agentId]);
  const currentScope = useRef(scopeKey);
  currentScope.current = scopeKey;
  const mutation = useOpenProjectChat(scope, ready);
  const openChat = useWebChatDockStore(state => state.openChat);
  const { error: showError } = useToast();
  return {
    pending: mutation.isPending,
    openProject:
      ready && project && !project.isSelf
        ? () => {
            void mutation
              .mutateAsync(project.id)
              .then(task => {
                if (currentScope.current !== scopeKey) return;
                const target = normalizeTaskChatTarget(task, {
                  deviceId: deviceId ?? undefined,
                  agentId,
                }).chatTarget;
                if (
                  !target?.sessionId ||
                  !target.deviceId ||
                  !target.agentId ||
                  !target.workspaceId
                ) {
                  throw new Error('Project chat target is unavailable.');
                }
                openChat({
                  sessionId: target.sessionId,
                  deviceId: target.deviceId,
                  workspaceId: target.workspaceId,
                  agentId: target.agentId,
                  title: task.name,
                  taskId: task.id,
                  ticketLabel: task.ticketId,
                  requestedByEmail: task.requestedByEmail,
                  participants: [],
                  hasExplicitTitle: true,
                });
              })
              .catch(error =>
                showError(error instanceof Error ? error.message : 'Project chat unavailable')
              );
          }
        : undefined,
  };
}
