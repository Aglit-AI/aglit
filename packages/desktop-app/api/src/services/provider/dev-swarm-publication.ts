import { createHash } from 'node:crypto';
import type { FileStorageManager } from '../core/file-storage-manager';
import { preparePinnedReviewFeedback, verifyReviewPublicationClaim } from './dev-swarm-review';

type PublicationScope = {
  ownerId: string;
  deviceId: string;
  projectId: string;
};

type Publication = { repository: string; pullRequest: number; commit: string };
type PublicationChat = { employeeId: string; sessionId: string; codexThreadId?: string };

const namespace = 'dev-swarm-publications';

function publicationKey(scope: PublicationScope, publication: Publication) {
  return createHash('sha256').update(JSON.stringify([
    scope.ownerId, scope.deviceId, scope.projectId, publication.repository, publication.pullRequest, publication.commit,
  ])).digest('hex');
}

export async function recordReviewPublication(
  storage: Pick<FileStorageManager, 'get' | 'putIfAbsent'>,
  scope: PublicationScope,
  projectPath: string,
  pullRequest: number,
  commit: string,
  chat: PublicationChat,
  assertCurrent: () => Promise<void>,
) {
  const publication = await verifyReviewPublicationClaim(projectPath, pullRequest, commit, chat);
  if (!publication) throw Error('Commit is not published by this chat in the open dev swarm PR.');
  const key = publicationKey(scope, publication);
  await assertCurrent();
  await storage.putIfAbsent(namespace, key, chat);
  const recorded = await storage.get<PublicationChat>(namespace, key);
  if (recorded?.sessionId !== chat.sessionId || recorded?.employeeId !== chat.employeeId ||
    recorded?.codexThreadId !== chat.codexThreadId) throw Error('Publication already belongs to a different chat.');
  await assertCurrent();
}

export async function getReviewFeedbackDraft(
  storage: Pick<FileStorageManager, 'get'>,
  scope: PublicationScope,
  projectPath: string,
  pin: Parameters<typeof preparePinnedReviewFeedback>[1],
  anchor: Parameters<typeof preparePinnedReviewFeedback>[2],
) {
  const line = await preparePinnedReviewFeedback(projectPath, pin, anchor);
  if (!line?.originClaim) return;
  const chat = await storage.get<PublicationChat>(namespace, publicationKey(scope, line));
  if (!chat || line.originClaim.id !== (line.originClaim.kind === 'chat-session' ? chat.sessionId : chat.codexThreadId)) return;
  return {
    employee_id: chat.employeeId,
    session_id: line.originClaim.kind === 'codex-thread' ? line.originClaim.id : chat.sessionId,
    context: [
      `Code review: ${line.repository}#${line.pullRequest} (https://github.com/${line.repository}/pull/${line.pullRequest})`,
      `Reviewed range: ${line.base} → ${line.head}`,
      `Added line ${line.path}:${line.line} (commit ${line.commit})`,
      `Line content: ${JSON.stringify(line.text)}`,
    ].join('\n'),
  };
}
