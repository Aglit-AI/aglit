import { runtimeAPI, type SendMessageAttachmentInput } from '../api/runtime-api';
import type { AttachmentPayload } from '../components/chat/dialog/types';
import { type PendingAttachmentState, useAttachmentStore } from '../stores/attachmentStore';
import { matchesRemoteNewChatLaunchScope, useRemoteNewChatLaunchStore } from '../stores/remoteNewChatLaunchStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useWebChatDockStore } from '../stores/webChatDockStore';
import { dispatchRemoteNewChatLaunch } from './handoffNewChatAttachments';
import { appendNewChatLaunchMessage, markNewChatLaunchMessageSent } from './newChatLaunchMessage';
import { beginOptimisticRemoteSessionTurn } from './sessionStreaming';

export const buildAttachmentPayloadFromPending = async (attachment: PendingAttachmentState): Promise<AttachmentPayload> => {
  const base64 = await useAttachmentStore.getState().readAttachmentAsBase64(attachment.file);
  const mimeType = attachment.mimeType || attachment.file.type || 'application/octet-stream';
  return {
    ...attachment,
    name: attachment.name || attachment.file.name || 'attachment',
    mimeType,
    size: attachment.size ?? attachment.file.size,
    base64,
    // The attachment store revokes previewUrl as soon as the composer clears. Keep the
    // optimistic timeline preview alive until the uploaded session asset replaces it.
    localUri: `data:${mimeType};base64,${base64}`,
    // previewUrl is the composer's object URL, revoked with it; the data URL stays valid.
    previewUrl: undefined,
  };
};

export const queuePendingRemoteNewChatLaunch = async (input: {
  sessionId: string;
  employeeId: string;
  agentName?: string;
  deviceId?: string | null;
  projectId?: string;
  projectAccount?: string | null;
  message: string;
  attachments?: SendMessageAttachmentInput[] | null;
}) => {
  const trimmedMessage = input.message.trim();
  const attachments = input.attachments?.length ? input.attachments : undefined;
  if (!trimmedMessage && !attachments) {
    return;
  }

  const selectedDeviceId =
    input.deviceId?.trim() ||
    useRemoteRouteStore.getState().deviceId ||
    useRemoteScopeStore.getState().deviceId ||
    null;
  const accountScopeKey = useWebChatDockStore.getState().accountScopeKey;
  const existingLaunch = useRemoteNewChatLaunchStore.getState().peekLaunch(input.sessionId);
  if (existingLaunch?.dispatchState === 'dispatching' &&
    matchesRemoteNewChatLaunchScope(existingLaunch, {
      sessionId: input.sessionId,
      employeeId: input.employeeId,
      deviceId: selectedDeviceId,
      accountScopeKey,
    })) {
    return;
  }

  const clientMessageId = appendNewChatLaunchMessage(input);

  const rollbackTurn = beginOptimisticRemoteSessionTurn(input.sessionId, input.employeeId, input.agentName);

  const createdAt = Date.now();
  try {
    await dispatchRemoteNewChatLaunch(
      {
        sessionId: input.sessionId,
        employeeId: input.employeeId,
        deviceId: selectedDeviceId,
        accountScopeKey,
        projectId: input.projectAccount === accountScopeKey ? input.projectId : undefined,
        message: trimmedMessage,
        attachments: attachments ?? null,
        clientMessageId,
        dispatchState: 'dispatching',
        createdAt,
      },
      signal => runtimeAPI.sendMessage(trimmedMessage, input.employeeId, input.sessionId, {
        signal,
        attachments: attachments ?? null,
        deviceId: selectedDeviceId,
        clientMessageId,
      }),
      runtimeAPI.instance
    );
    markNewChatLaunchMessageSent(input, clientMessageId);
  } catch (error) {
    rollbackTurn();
    console.warn('[NewChatPage] New chat dispatch is awaiting retry', {
      sessionId: input.sessionId,
      clientMessageId,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
};
