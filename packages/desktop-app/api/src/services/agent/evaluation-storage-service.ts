import { singleton, inject } from 'tsyringe';
import { AgentToolEvaluation } from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';

/**
 * Service for managing agent and tool evaluations
 * Stores evaluation submissions and tracks addressed status
 */
@singleton()
export class EvaluationStorageService {
  private evaluationCache: Map<string, AgentToolEvaluation[]> = new Map();

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    this.loadEvaluationCache();
  }

  /**
   * Load all evaluations from storage into cache
   */
  private async loadEvaluationCache(): Promise<void> {
    try {
      const evaluationData = await this.storageManager.get<Record<string, AgentToolEvaluation[]>>(
        'evaluations',
        'all-evaluations'
      );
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
   * Submit evaluation for an agent
   */
  async submitEvaluation(
    agentId: string,
    evaluation: string,
    metadata?: {
      version?: string;
      agentVersion?: string;
      chatId?: string;
      toolExecutionId?: string;
      sessionId?: string;
      summary?: string;
      overallScore?: number;
      subscores?: Record<string, any>;
      [key: string]: any;
    }
  ): Promise<AgentToolEvaluation> {
    const evaluationEntry: AgentToolEvaluation = {
      id: `agent-${agentId}-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
      targetType: 'agent',
      targetId: agentId,
      evaluation,
      createdAt: new Date().toISOString(),
      addressed: false,
      metadata,
    };

    const key = agentId;
    const existing = this.evaluationCache.get(key) || [];
    existing.push(evaluationEntry);
    this.evaluationCache.set(key, existing);

    await this.saveEvaluationCache();

    console.log(
      `✅ [EvaluationStorageService] Submitted evaluation for agent ${agentId} (version: ${metadata?.agentVersion || 'N/A'}):`,
      evaluationEntry.id
    );

    return evaluationEntry;
  }

  /**
   * Get all evaluations for a specific agent
   * Optionally filter by version
   */
  async getEvaluations(
    agentId: string,
    includeAddressed: boolean = true,
    version?: string
  ): Promise<AgentToolEvaluation[]> {
    const evaluations = this.evaluationCache.get(agentId) || [];

    let filtered = evaluations;

    // Filter by addressed status
    if (!includeAddressed) {
      filtered = filtered.filter(f => !f.addressed);
    }

    // Filter by version if specified
    if (version) {
      filtered = filtered.filter(
        f => f.metadata?.agentVersion === version || f.metadata?.version === version
      );
    }

    return filtered;
  }

  /**
   * Mark evaluation as addressed
   */
  async markEvaluationAsAddressed(
    evaluationIds: string[]
  ): Promise<{ updated: number; errors: string[] }> {
    let updated = 0;
    const errors: string[] = [];

    for (const evaluationId of evaluationIds) {
      let found = false;

      // Search through all evaluation entries
      for (const [, evaluationList] of this.evaluationCache.entries()) {
        const evaluationIndex = evaluationList.findIndex(f => f.id === evaluationId);
        if (evaluationIndex !== -1) {
          const evaluation = evaluationList[evaluationIndex];
          if (!evaluation.addressed) {
            evaluation.addressed = true;
            evaluation.addressedAt = new Date().toISOString();
            updated++;
            found = true;
            console.log(
              `✅ [EvaluationStorageService] Marked evaluation as addressed: ${evaluationId}`
            );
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
   * Get a summary of evaluation counts for an agent
   */
  async getEvaluationSummary(
    agentId: string
  ): Promise<{ total: number; unaddressed: number; addressed: number }> {
    const evaluations = await this.getEvaluations(agentId, true);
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
    targetId: string,
    limit: number = 1
  ): Promise<AgentToolEvaluation[]> {
    const evaluations = await this.getEvaluations(targetId, false);
    return evaluations
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, limit);
  }

  /**
   * Delete all evaluations for an agent
   */
  async deleteEvaluationsForAgent(agentId: string): Promise<number> {
    const evaluations = this.evaluationCache.get(agentId);
    const count = evaluations?.length || 0;

    this.evaluationCache.delete(agentId);
    await this.saveEvaluationCache();

    console.log(
      `✅ [EvaluationStorageService] Deleted ${count} evaluation entries for agent ${agentId}`
    );

    return count;
  }

  /**
   * Backwards-compatible wrapper used by p1_agent.get_evaluation
   */
  async getAgentEvaluation(
    agentId: string,
    options?: { includeAddressed?: boolean; limit?: number; version?: string }
  ): Promise<AgentToolEvaluation[]> {
    const includeAddressed = options?.includeAddressed ?? true;
    const evaluations = await this.getEvaluations(
      agentId,
      includeAddressed,
      options?.version ?? undefined
    );

    if (typeof options?.limit === 'number' && options.limit > 0) {
      return evaluations.slice(0, options.limit);
    }

    return evaluations;
  }

  /**
   * Backwards-compatible wrapper used by p1_agent.clear_evaluation
   */
  async markAsAddressed(evaluationIds: string[]): Promise<number> {
    const result = await this.markEvaluationAsAddressed(evaluationIds);
    return result.updated;
  }
}
