import type { FileStorageManager } from '../../../../core/file-storage-manager';
import { getAgentSessionPath } from '../../../../chat/session-path-resolver';
import { resolveSessionScopedApprovalImage } from '../../../../agent/approval-image-policy';

export const resolveAvatarSpeakProofForSession = async (
  input: {
    imageAssetUri: string;
    caption?: string;
    agentId: string;
    sessionId: string;
  },
  storageManager: FileStorageManager
): Promise<{ imageAssetUri: string; caption?: string } | null> => {
  const validatedImageAssetUri = await resolveSessionScopedApprovalImage({
    imageAssetUri: input.imageAssetUri,
    agentId: input.agentId,
    sessionId: input.sessionId,
    sessionPath: getAgentSessionPath(storageManager, input.agentId, input.sessionId),
  });
  if (!validatedImageAssetUri) return null;
  return {
    imageAssetUri: validatedImageAssetUri,
    ...(input.caption?.trim() ? { caption: input.caption.trim() } : {}),
  };
};
