import { singleton, inject } from 'tsyringe';
import {
  PromptSetVersion,
  PromptSetPrompt,
  EvaluationRun,
  EvaluationRunStatus,
  PromptEvaluationResult,
  PromptEvaluationStatus,
} from '@aglit-ai/types';
import { FileStorageManager } from '../core/file-storage-manager';

/**
 * Service for managing versioned prompt sets and evaluation runs.
 * Enables graceful failure recovery by tracking per-prompt status.
 */
@singleton()
export class PromptSetStorageService {
  private promptSetsCache: Map<string, PromptSetVersion> = new Map();
  private runsCache: Map<string, EvaluationRun> = new Map();
  private readyPromise: Promise<void>;

  constructor(@inject('StorageManager') private storageManager: FileStorageManager) {
    this.readyPromise = this.loadCaches();
  }

  /**
   * Ensure caches are loaded before any operation.
   */
  async ensureReady(): Promise<void> {
    await this.readyPromise;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Cache Management
  // ═══════════════════════════════════════════════════════════════════════════

  private async loadCaches(): Promise<void> {
    try {
      // Load prompt sets
      const promptSetsData = await this.storageManager.get<Record<string, PromptSetVersion>>(
        'evaluations',
        'prompt-sets'
      );
      if (promptSetsData) {
        this.promptSetsCache = new Map(Object.entries(promptSetsData));
        console.log(`📦 [PromptSetStorageService] Loaded ${this.promptSetsCache.size} prompt sets`);
      }

      // Load evaluation runs
      const runsData = await this.storageManager.get<Record<string, EvaluationRun>>(
        'evaluations',
        'evaluation-runs'
      );
      if (runsData) {
        this.runsCache = new Map(Object.entries(runsData));
        console.log(`📦 [PromptSetStorageService] Loaded ${this.runsCache.size} evaluation runs`);
      }
    } catch (error) {
      console.error('❌ [PromptSetStorageService] Failed to load caches:', error);
    }
  }

  private async savePromptSetsCache(): Promise<void> {
    try {
      const data = Object.fromEntries(this.promptSetsCache.entries());
      await this.storageManager.put('evaluations', 'prompt-sets', data);
    } catch (error) {
      console.error('❌ [PromptSetStorageService] Failed to save prompt sets cache:', error);
      throw error;
    }
  }

  private async saveRunsCache(): Promise<void> {
    try {
      const data = Object.fromEntries(this.runsCache.entries());
      await this.storageManager.put('evaluations', 'evaluation-runs', data);
    } catch (error) {
      console.error('❌ [PromptSetStorageService] Failed to save runs cache:', error);
      throw error;
    }
  }

  private generateId(prefix: string): string {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Prompt Set Operations
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Create a new prompt set version.
   * Auto-increments version number if a prompt set with the same name exists.
   */
  async createPromptSetVersion(input: {
    name: string;
    description?: string;
    prompts: Array<{ text: string }>;
  }): Promise<PromptSetVersion> {
    await this.ensureReady();

    // Find the latest version for this name
    const existingVersions = Array.from(this.promptSetsCache.values())
      .filter(ps => ps.name === input.name && !ps.isArchived)
      .sort((a, b) => b.version - a.version);

    const nextVersion = existingVersions.length > 0 ? existingVersions[0].version + 1 : 1;

    const prompts: PromptSetPrompt[] = input.prompts.map((p, index) => ({
      id: this.generateId('prompt'),
      text: p.text,
      order: index,
    }));

    const promptSet: PromptSetVersion = {
      id: this.generateId('ps'),
      name: input.name,
      description: input.description,
      version: nextVersion,
      createdAt: new Date().toISOString(),
      prompts,
      totalPrompts: prompts.length,
      isArchived: false,
    };

    this.promptSetsCache.set(promptSet.id, promptSet);
    await this.savePromptSetsCache();

    console.log(
      `✅ [PromptSetStorageService] Created prompt set "${input.name}" v${nextVersion} with ${prompts.length} prompts`
    );

    return promptSet;
  }

  /**
   * Get a prompt set version by ID.
   */
  async getPromptSetVersion(id: string): Promise<PromptSetVersion | null> {
    await this.ensureReady();
    return this.promptSetsCache.get(id) || null;
  }

  /**
   * Get the latest version of a prompt set by name.
   */
  async getLatestPromptSetByName(name: string): Promise<PromptSetVersion | null> {
    await this.ensureReady();
    const versions = Array.from(this.promptSetsCache.values())
      .filter(ps => ps.name === name && !ps.isArchived)
      .sort((a, b) => b.version - a.version);

    return versions.length > 0 ? versions[0] : null;
  }

  /**
   * List prompt set versions with optional filtering.
   */
  async listPromptSetVersions(options?: {
    name?: string;
    includeArchived?: boolean;
    limit?: number;
  }): Promise<PromptSetVersion[]> {
    await this.ensureReady();
    let results = Array.from(this.promptSetsCache.values());

    // Filter by name prefix
    if (options?.name) {
      results = results.filter(ps => ps.name.toLowerCase().includes(options.name!.toLowerCase()));
    }

    // Filter out archived unless requested
    if (!options?.includeArchived) {
      results = results.filter(ps => !ps.isArchived);
    }

    // Sort by creation date descending
    results.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    // Apply limit
    if (options?.limit && options.limit > 0) {
      results = results.slice(0, options.limit);
    }

    return results;
  }

  /**
   * Archive a prompt set version (soft delete).
   */
  async archivePromptSetVersion(id: string): Promise<boolean> {
    await this.ensureReady();
    const promptSet = this.promptSetsCache.get(id);
    if (!promptSet) {
      return false;
    }

    promptSet.isArchived = true;
    await this.savePromptSetsCache();

    console.log(`✅ [PromptSetStorageService] Archived prompt set: ${id}`);
    return true;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Evaluation Run Operations
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Create a new evaluation run for an agent against a prompt set.
   */
  async createEvaluationRun(input: {
    agentId: string;
    agentVersion?: number;
    promptSetVersionId: string;
    provider: string;
  }): Promise<EvaluationRun> {
    const promptSet = await this.getPromptSetVersion(input.promptSetVersionId);
    if (!promptSet) {
      throw new Error(`Prompt set not found: ${input.promptSetVersionId}`);
    }

    // Initialize all prompts as not_evaluated
    const results: PromptEvaluationResult[] = promptSet.prompts.map(p => ({
      promptId: p.id,
      promptText: p.text,
      status: 'not_evaluated' as PromptEvaluationStatus,
    }));

    const run: EvaluationRun = {
      id: this.generateId('run'),
      agentId: input.agentId,
      agentVersion: input.agentVersion,
      promptSetVersionId: input.promptSetVersionId,
      promptSetName: promptSet.name,
      provider: input.provider,
      status: 'pending',
      createdAt: new Date().toISOString(),
      currentPromptIndex: 0,
      totalPrompts: promptSet.totalPrompts,
      evaluatedCount: 0,
      erroredCount: 0,
      results,
    };

    this.runsCache.set(run.id, run);
    await this.saveRunsCache();

    console.log(
      `✅ [PromptSetStorageService] Created evaluation run ${run.id} for agent ${input.agentId}`
    );

    return run;
  }

  /**
   * Get an evaluation run by ID.
   */
  async getEvaluationRun(runId: string): Promise<EvaluationRun | null> {
    await this.ensureReady();
    return this.runsCache.get(runId) || null;
  }

  /**
   * Update an evaluation run.
   */
  async updateEvaluationRun(
    runId: string,
    updates: Partial<Omit<EvaluationRun, 'id' | 'createdAt' | 'promptSetVersionId'>>
  ): Promise<EvaluationRun> {
    await this.ensureReady();
    const run = this.runsCache.get(runId);
    if (!run) {
      throw new Error(`Evaluation run not found: ${runId}`);
    }

    Object.assign(run, updates);
    await this.saveRunsCache();

    return run;
  }

  /**
   * List evaluation runs with optional filtering.
   */
  async listEvaluationRuns(options?: {
    agentId?: string;
    promptSetVersionId?: string;
    status?: EvaluationRunStatus[];
    limit?: number;
  }): Promise<EvaluationRun[]> {
    await this.ensureReady();
    let results = Array.from(this.runsCache.values());

    if (options?.agentId) {
      results = results.filter(r => r.agentId === options.agentId);
    }

    if (options?.promptSetVersionId) {
      results = results.filter(r => r.promptSetVersionId === options.promptSetVersionId);
    }

    if (options?.status && options.status.length > 0) {
      results = results.filter(r => options.status!.includes(r.status));
    }

    // Sort by creation date descending
    results.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    if (options?.limit && options.limit > 0) {
      results = results.slice(0, options.limit);
    }

    return results;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // Per-Prompt Result Operations
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Update the result for a specific prompt within a run.
   */
  async updatePromptResult(
    runId: string,
    promptId: string,
    result: Partial<PromptEvaluationResult>
  ): Promise<void> {
    await this.ensureReady();
    const run = this.runsCache.get(runId);
    if (!run) {
      throw new Error(`Evaluation run not found: ${runId}`);
    }

    const promptResult = run.results.find(r => r.promptId === promptId);
    if (!promptResult) {
      throw new Error(`Prompt result not found: ${promptId}`);
    }

    // Track status changes for counts
    const oldStatus = promptResult.status;
    Object.assign(promptResult, result);
    const newStatus = promptResult.status;

    // Update counts based on status transitions
    if (oldStatus !== newStatus) {
      if (newStatus === 'evaluated') {
        run.evaluatedCount++;
      } else if (newStatus === 'errored') {
        run.erroredCount++;
      }
      // Handle transitions from evaluated/errored (for reruns)
      if (oldStatus === 'evaluated' && newStatus !== 'evaluated') {
        run.evaluatedCount = Math.max(0, run.evaluatedCount - 1);
      }
      if (oldStatus === 'errored' && newStatus !== 'errored') {
        run.erroredCount = Math.max(0, run.erroredCount - 1);
      }
    }

    await this.saveRunsCache();
  }

  /**
   * Save a checkpoint for resuming after a crash.
   */
  async saveCheckpoint(runId: string, promptIndex: number): Promise<void> {
    await this.ensureReady();
    const run = this.runsCache.get(runId);
    if (!run) {
      throw new Error(`Evaluation run not found: ${runId}`);
    }

    run.checkpoint = {
      lastSuccessfulPromptIndex: promptIndex,
      savedAt: new Date().toISOString(),
    };
    run.currentPromptIndex = promptIndex + 1;

    await this.saveRunsCache();

    console.log(
      `✅ [PromptSetStorageService] Saved checkpoint for run ${runId} at index ${promptIndex}`
    );
  }

  /**
   * Get prompts to run based on run mode.
   */
  getPromptsToRun(
    run: EvaluationRun,
    mode: 'all' | 'failed_only' | 'unevaluated_only'
  ): PromptEvaluationResult[] {
    switch (mode) {
      case 'all':
        return run.results;
      case 'failed_only':
        return run.results.filter(r => r.status === 'errored');
      case 'unevaluated_only':
        return run.results.filter(r => r.status === 'not_evaluated');
      default:
        return run.results;
    }
  }

  /**
   * Reset prompt statuses for a rerun.
   */
  async resetPromptsForRerun(
    runId: string,
    mode: 'all' | 'failed_only' | 'unevaluated_only'
  ): Promise<void> {
    await this.ensureReady();
    const run = this.runsCache.get(runId);
    if (!run) {
      throw new Error(`Evaluation run not found: ${runId}`);
    }

    for (const result of run.results) {
      const shouldReset =
        mode === 'all' ||
        (mode === 'failed_only' && result.status === 'errored') ||
        (mode === 'unevaluated_only' && result.status === 'not_evaluated');

      if (shouldReset && result.status !== 'not_evaluated') {
        // Track count decrements
        if (result.status === 'evaluated') {
          run.evaluatedCount = Math.max(0, run.evaluatedCount - 1);
        } else if (result.status === 'errored') {
          run.erroredCount = Math.max(0, run.erroredCount - 1);
        }

        result.status = 'not_evaluated';
        result.sessionId = undefined;
        result.score = undefined;
        result.errorMessage = undefined;
        result.startedAt = undefined;
        result.completedAt = undefined;
        result.durationMs = undefined;
        result.metadata = undefined;
      }
    }

    // Reset run state
    run.status = 'pending';
    run.currentPromptIndex = 0;
    run.checkpoint = undefined;
    run.completedAt = undefined;
    run.fatalError = undefined;

    await this.saveRunsCache();
  }

  /**
   * Calculate and update aggregate score.
   */
  async updateAggregateScore(runId: string): Promise<number | undefined> {
    await this.ensureReady();
    const run = this.runsCache.get(runId);
    if (!run) {
      throw new Error(`Evaluation run not found: ${runId}`);
    }

    const evaluatedResults = run.results.filter(
      r => r.status === 'evaluated' && r.score !== undefined
    );

    if (evaluatedResults.length === 0) {
      run.aggregateScore = undefined;
    } else {
      const totalScore = evaluatedResults.reduce((sum, r) => sum + (r.score || 0), 0);
      run.aggregateScore = Math.round(totalScore / evaluatedResults.length);
    }

    await this.saveRunsCache();
    return run.aggregateScore;
  }

  /**
   * Delete an evaluation run.
   */
  async deleteEvaluationRun(runId: string): Promise<boolean> {
    await this.ensureReady();
    const existed = this.runsCache.delete(runId);
    if (existed) {
      await this.saveRunsCache();
      console.log(`✅ [PromptSetStorageService] Deleted evaluation run: ${runId}`);
    }
    return existed;
  }
}
