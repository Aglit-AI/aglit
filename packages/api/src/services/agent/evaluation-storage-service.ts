import { injectable, inject } from 'tsyringe';
import { AgentToolEvaluation } from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';

/**
 * Service for managing agent and tool evaluations
 * Stores evaluation submissions and tracks addressed status
 */
@injectable()
export class EvaluationStorageService {
  private evaluationCache: Map<string, AgentToolEvaluation[]> = new Map();

  constructor(
    @inject('StorageManager') private storageManager: FileStorageManager
  ) {
    this.loadEvaluationCache();
  }

  /**
   * Load all evaluations from storage into cache
   */
  private async loadEvaluationCache(): Promise<void> {
    try {
      const evaluationData = await this.storageManager.get<Record<string, AgentToolEvaluation[]>>('evaluations', 'all-evaluations');
      if (evaluationData) {
        this.evaluationCache = new Map(Object.entries(evaluationData));
      }
    } catch (error) {
      console.error('❌ [EvaluationStorageService] Failed to load evaluation cache:', error);
    }
  }

  /**
   * Save evaluation cache to storage
   */
  private async saveEvaluationCache(): Promise<void> {
    try {
      const evaluationData = Object.fromEntries(this.evaluationCache.entries());
      await this.storageManager.put('evaluations', 'all-evaluations', evaluationData);
    } catch (error) {
      console.error('❌ [EvaluationStorageService] Failed to save evaluation cache:', error);
      throw error;
    }
  }

  /**
   * Submit evaluation for an agent or tool
   */
  async submitEvaluation(
    targetType: 'agent' | 'tool',
    targetId: string,
    evaluation: string,
    metadata?: {
      version?: string;
      chatId?: string;
      toolExecutionId?: string;
      sessionId?: string;
      summary?: string;
      subscores?: Record<string, any>;
      [key: string]: any;
    }
  ): Promise<AgentToolEvaluation> {
    const evaluationEntry: AgentToolEvaluation = {
      id: `${targetType}-${targetId}-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
      targetType,
      targetId,
      evaluation,
      createdAt: new Date().toISOString(),
      addressed: false,
      metadata,
    };

    const key = `${targetType}:${targetId}`;
    const existing = this.evaluationCache.get(key) || [];
    existing.push(evaluationEntry);
    this.evaluationCache.set(key, existing);

    await this.saveEvaluationCache();

    console.log(`✅ [EvaluationStorageService] Submitted evaluation for ${targetType} ${targetId}:`, evaluationEntry.id);

    return evaluationEntry;
  }

  /**
   * Get all evaluations for a specific agent or tool
   */
  async getEvaluations(
    targetType: 'agent' | 'tool',
    targetId: string,
    includeAddressed: boolean = true
  ): Promise<AgentToolEvaluation[]> {
    const key = `${targetType}:${targetId}`;
    const evaluations = this.evaluationCache.get(key) || [];

    if (!includeAddressed) {
      return evaluations.filter(f => !f.addressed);
    }

    return evaluations;
  }

  /**
   * Mark evaluation as addressed
   */
  async markEvaluationAsAddressed(evaluationIds: string[]): Promise<{ updated: number; errors: string[] }> {
    let updated = 0;
    const errors: string[] = [];

    for (const evaluationId of evaluationIds) {
      let found = false;

      // Search through all evaluation entries
      for (const [key, evaluationList] of this.evaluationCache.entries()) {
        const evaluationIndex = evaluationList.findIndex(f => f.id === evaluationId);
        if (evaluationIndex !== -1) {
          const evaluation = evaluationList[evaluationIndex];
          if (!evaluation.addressed) {
            evaluation.addressed = true;
            evaluation.addressedAt = new Date().toISOString();
            updated++;
            found = true;
            console.log(`✅ [EvaluationStorageService] Marked evaluation as addressed: ${evaluationId}`);
          }
          break;
        }
      }

      if (!found) {
        errors.push(`Evaluation not found: ${evaluationId}`);
      }
    }

    if (updated > 0) {
      await this.saveEvaluationCache();
    }

    return { updated, errors };
  }

  /**
   * Get a summary of evaluation counts
   */
  async getEvaluationSummary(
    targetType: 'agent' | 'tool',
    targetId: string
  ): Promise<{ total: number; unaddressed: number; addressed: number }> {
    const evaluations = await this.getEvaluations(targetType, targetId);
    const unaddressed = evaluations.filter(f => !f.addressed).length;

    return {
      total: evaluations.length,
      unaddressed,
      addressed: evaluations.length - unaddressed,
    };
  }

  /**
   * Get most recent unaddressed evaluation
   */
  async getLatestUnaddressedEvaluation(
    targetType: 'agent' | 'tool',
    targetId: string,
    limit: number = 1
  ): Promise<AgentToolEvaluation[]> {
    const evaluations = await this.getEvaluations(targetType, targetId, false);
    return evaluations
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, limit);
  }

  /**
   * Delete all evaluations for a target (used when deleting agents/tools)
   */
  async deleteEvaluationsForTarget(targetType: 'agent' | 'tool', targetId: string): Promise<number> {
    const key = `${targetType}:${targetId}`;
    const evaluations = this.evaluationCache.get(key);
    const count = evaluations?.length || 0;

    this.evaluationCache.delete(key);
    await this.saveEvaluationCache();

    console.log(`✅ [EvaluationStorageService] Deleted ${count} evaluation entries for ${targetType} ${targetId}`);

    return count;
  }
}
