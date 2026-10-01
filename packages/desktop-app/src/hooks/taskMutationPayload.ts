import type { components } from '@aglit-ai/types/generated/desktop-api-types';

type CreateTaskRequest = components['schemas']['CreateTaskRequest'];

export type CreateTaskMutationPayload = Partial<CreateTaskRequest> & {
  workspaceId?: string | null;
  defaultWorkspaceId?: string | null;
  source?: string | null;
  parentTaskId?: string | null;
  blockedByTaskIds?: string[] | null;
  images?: Array<{
    imageAssetUri?: string;
    dataUrl?: string;
    name?: string;
    mimeType?: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  }>;
};

export function normalizeCreateTaskPayload(
  payload: CreateTaskMutationPayload
): CreateTaskRequest & {
  workspaceId?: string;
  defaultWorkspaceId?: string;
  source?: string;
} {
  const workspaceId =
    typeof payload.workspaceId === 'string' && payload.workspaceId.trim().length > 0
      ? payload.workspaceId.trim()
      : undefined;
  const defaultWorkspaceId =
    typeof payload.defaultWorkspaceId === 'string' && payload.defaultWorkspaceId.trim().length > 0
      ? payload.defaultWorkspaceId.trim()
      : undefined;
  const source =
    typeof payload.source === 'string' && payload.source.trim().length > 0
      ? payload.source.trim()
      : undefined;
  const requestedByEmail =
    typeof payload.requestedByEmail === 'string' && payload.requestedByEmail.trim().length > 0
      ? payload.requestedByEmail.trim().toLowerCase()
      : undefined;
  const allowedNotificationRecipientEmails = Array.isArray(
    payload.allowedNotificationRecipientEmails
  )
    ? Array.from(
        new Set(
          payload.allowedNotificationRecipientEmails
            .map(value => (typeof value === 'string' ? value.trim().toLowerCase() : ''))
            .filter(Boolean)
        )
      )
    : undefined;
  const parentTaskId =
    typeof payload.parentTaskId === 'string' && payload.parentTaskId.trim().length > 0
      ? payload.parentTaskId.trim()
      : undefined;
  const blockedByTaskIds = Array.isArray(payload.blockedByTaskIds)
    ? Array.from(
        new Set(
          payload.blockedByTaskIds
            .map(taskId => (typeof taskId === 'string' ? taskId.trim() : ''))
            .filter(Boolean)
        )
      )
    : undefined;

  return {
    name: payload.name ?? 'Untitled Task',
    ...(payload.kind !== undefined ? { kind: payload.kind } : {}),
    ...(payload.projectColor !== undefined ? { projectColor: payload.projectColor } : {}),
    ...(payload.description !== undefined ? { description: payload.description } : {}),
    ...(payload.categories !== undefined ? { categories: payload.categories } : {}),
    ...(payload.status !== undefined ? { status: payload.status } : {}),
    ...(payload.trigger !== undefined ? { trigger: payload.trigger } : {}),
    ...(payload.sequence !== undefined ? { sequence: payload.sequence } : {}),
    ...(requestedByEmail ? { requestedByEmail } : {}),
    ...(allowedNotificationRecipientEmails && allowedNotificationRecipientEmails.length > 0
      ? { allowedNotificationRecipientEmails }
      : {}),
    ...(parentTaskId ? { parentTaskId } : {}),
    ...(blockedByTaskIds && blockedByTaskIds.length > 0 ? { blockedByTaskIds } : {}),
    ...(payload.images && payload.images.length > 0 ? { images: payload.images } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}),
    ...(source ? { source } : {}),
  } as CreateTaskRequest & {
    workspaceId?: string;
    defaultWorkspaceId?: string;
    source?: string;
  };
}
