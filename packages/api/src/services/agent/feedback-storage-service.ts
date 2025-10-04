import { injectable, inject } from 'tsyringe';
import { AgentToolFeedback } from '@aglit-ai/types';
import { FileStorageManager } from '../storage/file-storage-manager';

/**
 * Service for managing agent and tool feedback
 * Stores feedback submissions and tracks addressed status
 */
@injectable()
export class FeedbackStorageService {
  private feedbackCache: Map<string, AgentToolFeedback[]> = new Map();

  constructor(
    @inject('StorageManager') private storageManager: FileStorageManager
  ) {
    this.loadFeedbackCache();
  }

  /**
   * Load all feedback from storage into cache
   */
  private async loadFeedbackCache(): Promise<void> {
    try {
      const feedbackData = await this.storageManager.get<Record<string, AgentToolFeedback[]>>('feedback', 'all-feedback');
      if (feedbackData) {
        this.feedbackCache = new Map(Object.entries(feedbackData));
      }
    } catch (error) {
      console.error('❌ [FeedbackStorageService] Failed to load feedback cache:', error);
    }
  }

  /**
   * Save feedback cache to storage
   */
  private async saveFeedbackCache(): Promise<void> {
    try {
      const feedbackData = Object.fromEntries(this.feedbackCache.entries());
      await this.storageManager.put('feedback', 'all-feedback', feedbackData);
    } catch (error) {
      console.error('❌ [FeedbackStorageService] Failed to save feedback cache:', error);
      throw error;
    }
  }

  /**
   * Submit feedback for an agent or tool
   */
  async submitFeedback(
    targetType: 'agent' | 'tool',
    targetId: string,
    feedback: string,
    metadata?: {
      version?: string;
      chatId?: string;
      toolExecutionId?: string;
      [key: string]: any;
    }
  ): Promise<AgentToolFeedback> {
    const feedbackEntry: AgentToolFeedback = {
      id: `${targetType}-${targetId}-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
      targetType,
      targetId,
      feedback,
      createdAt: new Date().toISOString(),
      addressed: false,
      metadata,
    };

    const key = `${targetType}:${targetId}`;
    const existing = this.feedbackCache.get(key) || [];
    existing.push(feedbackEntry);
    this.feedbackCache.set(key, existing);

    await this.saveFeedbackCache();

    console.log(`✅ [FeedbackStorageService] Submitted feedback for ${targetType} ${targetId}:`, feedbackEntry.id);

    return feedbackEntry;
  }

  /**
   * Get all feedback for a specific agent or tool
   */
  async getFeedback(
    targetType: 'agent' | 'tool',
    targetId: string,
    includeAddressed: boolean = true
  ): Promise<AgentToolFeedback[]> {
    const key = `${targetType}:${targetId}`;
    const feedback = this.feedbackCache.get(key) || [];

    if (!includeAddressed) {
      return feedback.filter(f => !f.addressed);
    }

    return feedback;
  }

  /**
   * Mark feedback as addressed
   */
  async markFeedbackAsAddressed(feedbackIds: string[]): Promise<{ updated: number; errors: string[] }> {
    let updated = 0;
    const errors: string[] = [];

    for (const feedbackId of feedbackIds) {
      let found = false;

      // Search through all feedback entries
      for (const [key, feedbackList] of this.feedbackCache.entries()) {
        const feedbackIndex = feedbackList.findIndex(f => f.id === feedbackId);
        if (feedbackIndex !== -1) {
          const feedback = feedbackList[feedbackIndex];
          if (!feedback.addressed) {
            feedback.addressed = true;
            feedback.addressedAt = new Date().toISOString();
            updated++;
            found = true;
            console.log(`✅ [FeedbackStorageService] Marked feedback as addressed: ${feedbackId}`);
          }
          break;
        }
      }

      if (!found) {
        errors.push(`Feedback not found: ${feedbackId}`);
      }
    }

    if (updated > 0) {
      await this.saveFeedbackCache();
    }

    return { updated, errors };
  }

  /**
   * Get a summary of feedback counts
   */
  async getFeedbackSummary(
    targetType: 'agent' | 'tool',
    targetId: string
  ): Promise<{ total: number; unaddressed: number; addressed: number }> {
    const feedback = await this.getFeedback(targetType, targetId);
    const unaddressed = feedback.filter(f => !f.addressed).length;

    return {
      total: feedback.length,
      unaddressed,
      addressed: feedback.length - unaddressed,
    };
  }

  /**
   * Get most recent unaddressed feedback
   */
  async getLatestUnaddressedFeedback(
    targetType: 'agent' | 'tool',
    targetId: string,
    limit: number = 1
  ): Promise<AgentToolFeedback[]> {
    const feedback = await this.getFeedback(targetType, targetId, false);
    return feedback
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, limit);
  }

  /**
   * Delete all feedback for a target (used when deleting agents/tools)
   */
  async deleteFeedbackForTarget(targetType: 'agent' | 'tool', targetId: string): Promise<number> {
    const key = `${targetType}:${targetId}`;
    const feedback = this.feedbackCache.get(key);
    const count = feedback?.length || 0;

    this.feedbackCache.delete(key);
    await this.saveFeedbackCache();

    console.log(`✅ [FeedbackStorageService] Deleted ${count} feedback entries for ${targetType} ${targetId}`);

    return count;
  }
}
