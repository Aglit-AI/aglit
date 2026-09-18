import { createHash } from 'node:crypto';
import type { P1TaskReviewer, P1TaskReviewerConfiguration } from '@aglit-ai/types';
import type { FileStorageManager } from '../core/file-storage-manager';

const DATABASE = 'workspace-reviewers';
export const DEFAULT_REVIEWER: P1TaskReviewer = { id: 'song', name: 'Song', instructions: '' };
export type SelectedReviewer = P1TaskReviewer & { workspaceId?: string };
// Storage remains team-scoped internally; employee-facing tool schemas carry no workspace ID.
type WorkspaceReviewerConfiguration = P1TaskReviewerConfiguration & { workspaceId: string };

export const reviewerAuthor = (reviewer: SelectedReviewer) => ({
  kind: 'agent' as const,
  id: reviewer.workspaceId
    ? `completion-reviewer-${createHash('sha256')
        .update(JSON.stringify([reviewer.workspaceId, reviewer.id]))
        .digest('hex')
        .slice(0, 24)}`
    : 'completion-proof-verifier',
  displayName: `${reviewer.name} (Reviewer)`,
  role: 'reviewer',
});

export function validateReviewerConfiguration(
  workspaceId: string,
  reviewers: P1TaskReviewer[],
  defaultReviewerId: string
): WorkspaceReviewerConfiguration {
  if (!workspaceId.trim()) throw new Error('A workspace is required.');
  if (!Array.isArray(reviewers) || reviewers.length < 1 || reviewers.length > 20) {
    throw new Error('Keep between 1 and 20 reviewers.');
  }
  const ids = new Set<string>();
  const normalized = reviewers.map(reviewer => {
    if (!reviewer || !/^[a-zA-Z0-9_-]{1,80}$/.test(reviewer.id) || ids.has(reviewer.id)) {
      throw new Error('Reviewer IDs must be unique.');
    }
    if (
      typeof reviewer.name !== 'string' ||
      !reviewer.name.trim() ||
      reviewer.name.trim().length > 80
    ) {
      throw new Error('Each reviewer needs a name of at most 80 characters.');
    }
    if (typeof reviewer.instructions !== 'string' || reviewer.instructions.length > 8000) {
      throw new Error('Reviewer instructions must be at most 8,000 characters.');
    }
    ids.add(reviewer.id);
    return {
      id: reviewer.id,
      name: reviewer.name.trim(),
      instructions: reviewer.instructions.trim(),
    };
  });
  if (!ids.has(defaultReviewerId)) throw new Error('Choose an existing reviewer as the default.');
  return { workspaceId: workspaceId.trim(), reviewers: normalized, defaultReviewerId };
}

export class WorkspaceReviewers {
  constructor(private readonly storage: Pick<FileStorageManager, 'get' | 'put'>) {}

  async get(workspaceId: string): Promise<WorkspaceReviewerConfiguration> {
    if (!workspaceId.trim()) throw new Error('A workspace is required.');
    const stored = await this.storage.get<WorkspaceReviewerConfiguration>(
      DATABASE,
      workspaceId.trim()
    );
    return stored
      ? validateReviewerConfiguration(workspaceId, stored.reviewers, stored.defaultReviewerId)
      : {
          workspaceId: workspaceId.trim(),
          reviewers: [{ ...DEFAULT_REVIEWER }],
          defaultReviewerId: DEFAULT_REVIEWER.id,
        };
  }

  async save(workspaceId: string, reviewers: P1TaskReviewer[], defaultReviewerId: string) {
    const configuration = validateReviewerConfiguration(workspaceId, reviewers, defaultReviewerId);
    await this.storage.put(DATABASE, configuration.workspaceId, configuration);
    return configuration;
  }

  async selected(workspaceId?: string): Promise<SelectedReviewer> {
    if (!workspaceId) return { ...DEFAULT_REVIEWER };
    const configuration = await this.get(workspaceId);
    return {
      ...configuration.reviewers.find(item => item.id === configuration.defaultReviewerId)!,
      workspaceId: configuration.workspaceId,
    };
  }
}
