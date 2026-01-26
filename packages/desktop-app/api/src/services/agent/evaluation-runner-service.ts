import * as path from 'path';
import * as fs from 'fs';
import { singleton, inject, delay } from 'tsyringe';
import {
  ConversationLogEntry,
  EvaluationRun,
  EvaluationRunMode,
  Provider,
  SystemFinalizeArguments,
} from '@aglit-ai/types';
import { PromptSetStorageService } from './prompt-set-storage-service';
import { AgentManagementService } from './agent-management-service';
import { SessionManager } from '../core/session-manager';
import { wasSessionFinalized } from '../chat/chat-orchestrator-service';
import { SessionTodoService } from '../chat/session-todo-service';
import { LiveStreamControllerService } from '../live-stream/live-stream-controller-service';
import { ToolsProviderService } from '../tool/tools-provider-service';

/**
 * Service for running evaluations with graceful failure recovery.
 * Executes prompts using p1_chat tool with agent mode enabled.
 */
@singleton()
export class EvaluationRunnerService {
  constructor(
    @inject(PromptSetStorageService) private storageService: PromptSetStorageService,
    @inject(AgentManagementService) private agentService: AgentManagementService,
    @inject(SessionManager) private sessionManager: SessionManager,
    @inject(SessionTodoService) private sessionTodoService: SessionTodoService,
    @inject(LiveStreamControllerService) private liveStreamService: LiveStreamControllerService,
    @inject(delay(() => ToolsProviderService)) private toolsProvider: ToolsProviderService
  ) {}

  /**
   * Execute an evaluation run.
   * Creates a new run or resumes an existing one based on options.
   * Supports concurrent execution with configurable concurrency level.
   */
  async runEvaluation(options: {
    agentId: string;
    promptSetVersionId: string;
    runMode?: EvaluationRunMode;
    existingRunId?: string;
    provider?: string;
    waitSecondsBetweenPrompts?: number;
    concurrency?: number;
    timeoutPerPromptMs?: number;
    onProgress?: (run: EvaluationRun, currentPrompt: number) => void;
  }): Promise<EvaluationRun> {
    const {
      agentId,
      promptSetVersionId,
      runMode = 'all',
      existingRunId,
      provider = 'claude',
      waitSecondsBetweenPrompts = 30,
      concurrency = 1,
      timeoutPerPromptMs = 300000, // 5 minutes default
      onProgress,
    } = options;

    // Get or create the run
    let run: EvaluationRun;
    if (existingRunId) {
      const existing = await this.storageService.getEvaluationRun(existingRunId);
      if (!existing) {
        throw new Error(`Evaluation run not found: ${existingRunId}`);
      }
      run = existing;

      // Reset prompts based on run mode
      if (runMode !== 'all') {
        await this.storageService.resetPromptsForRerun(run.id, runMode);
        run = (await this.storageService.getEvaluationRun(run.id))!;
      }
    } else {
      // Get agent version
      const agent = await this.agentService.getAgent(agentId);
      if (!agent) {
        throw new Error(`Agent not found: ${agentId}`);
      }

      run = await this.storageService.createEvaluationRun({
        agentId,
        agentVersion: agent.version,
        promptSetVersionId,
        provider,
      });
    }

    // Mark run as running
    run = await this.storageService.updateEvaluationRun(run.id, {
      status: 'running',
      startedAt: run.startedAt || new Date().toISOString(),
    });

    // Get prompts to run based on mode
    const promptsToRun = this.storageService.getPromptsToRun(run, runMode);

    if (promptsToRun.length === 0) {
      // No prompts to run - mark as completed
      run = await this.storageService.updateEvaluationRun(run.id, {
        status: 'completed',
        completedAt: new Date().toISOString(),
      });
      await this.storageService.updateAggregateScore(run.id);
      return run;
    }

    const effectiveConcurrency = Math.max(1, Math.min(concurrency, 10)); // Cap at 10 max
    console.log(
      `🔄 [EvaluationRunner] Starting evaluation run ${run.id} with ${promptsToRun.length} prompts (mode: ${runMode}, concurrency: ${effectiveConcurrency})`
    );

    // Execute prompts in batches with concurrency
    let completedCount = 0;
    for (let batchStart = 0; batchStart < promptsToRun.length; batchStart += effectiveConcurrency) {
      const batch = promptsToRun.slice(batchStart, batchStart + effectiveConcurrency);

      // Execute batch in parallel
      await Promise.all(
        batch.map(async (promptResult, batchIndex) => {
          const globalIndex = batchStart + batchIndex;
          const promptIndex = run.results.findIndex(r => r.promptId === promptResult.promptId);

          try {
            // Mark prompt as in progress
            await this.storageService.updatePromptResult(run.id, promptResult.promptId, {
              status: 'in_progress',
              startedAt: new Date().toISOString(),
            });

            // Execute the prompt
            const result = await this.executePrompt({
              agentId: run.agentId,
              promptText: promptResult.promptText,
              provider: run.provider as Provider,
              timeoutMs: timeoutPerPromptMs,
            });

            // Update with result
            await this.storageService.updatePromptResult(run.id, promptResult.promptId, {
              status: 'evaluated',
              sessionId: result.sessionId,
              score: result.score,
              completedAt: new Date().toISOString(),
              durationMs: result.durationMs,
              metadata: result.metadata,
              proofAssetUrl: result.proofAssetUrl,
              proofStreamId: result.proofStreamId,
            });

            console.log(
              `✅ [EvaluationRunner] Prompt ${globalIndex + 1}/${promptsToRun.length} completed (score: ${result.score ?? 'N/A'})`
            );
          } catch (error) {
            // Mark prompt as errored
            const errorMessage = error instanceof Error ? error.message : String(error);
            await this.storageService.updatePromptResult(run.id, promptResult.promptId, {
              status: 'errored',
              errorMessage,
              completedAt: new Date().toISOString(),
            });

            console.error(
              `❌ [EvaluationRunner] Prompt ${globalIndex + 1}/${promptsToRun.length} errored: ${errorMessage}`
            );
          }

          // Save checkpoint after each prompt
          await this.storageService.saveCheckpoint(run.id, promptIndex);
        })
      );

      // Update progress after batch completes
      completedCount += batch.length;
      run = (await this.storageService.getEvaluationRun(run.id))!;
      onProgress?.(run, completedCount);

      // Wait between batches (except for the last batch)
      if (
        batchStart + effectiveConcurrency < promptsToRun.length &&
        waitSecondsBetweenPrompts > 0
      ) {
        await this.sleep(waitSecondsBetweenPrompts * 1000);
      }
    }

    // Finalize the run
    run = await this.storageService.updateEvaluationRun(run.id, {
      status: run.erroredCount > 0 && run.evaluatedCount === 0 ? 'failed' : 'completed',
      completedAt: new Date().toISOString(),
    });

    await this.storageService.updateAggregateScore(run.id);
    run = (await this.storageService.getEvaluationRun(run.id))!;

    console.log(
      `🏁 [EvaluationRunner] Run ${run.id} completed: ${run.evaluatedCount} evaluated, ${run.erroredCount} errored, score: ${run.aggregateScore ?? 'N/A'}`
    );

    return run;
  }

  /**
   * Resume an evaluation run from its last checkpoint.
   */
  async resumeEvaluation(
    runId: string,
    onProgress?: (run: EvaluationRun, currentPrompt: number) => void
  ): Promise<EvaluationRun> {
    const run = await this.storageService.getEvaluationRun(runId);
    if (!run) {
      throw new Error(`Evaluation run not found: ${runId}`);
    }

    if (run.status === 'completed' || run.status === 'cancelled') {
      throw new Error(`Cannot resume run with status: ${run.status}`);
    }

    // Resume will only run not_evaluated and errored prompts
    return this.runEvaluation({
      agentId: run.agentId,
      promptSetVersionId: run.promptSetVersionId,
      runMode: 'unevaluated_only',
      existingRunId: runId,
      provider: run.provider,
      onProgress,
    });
  }

  /**
   * Cancel a running evaluation.
   */
  async cancelEvaluation(runId: string): Promise<EvaluationRun> {
    const run = await this.storageService.getEvaluationRun(runId);
    if (!run) {
      throw new Error(`Evaluation run not found: ${runId}`);
    }

    if (run.status !== 'running' && run.status !== 'paused') {
      throw new Error(`Cannot cancel run with status: ${run.status}`);
    }

    return this.storageService.updateEvaluationRun(runId, {
      status: 'cancelled',
      completedAt: new Date().toISOString(),
    });
  }

  /**
   * Execute a single prompt and return the result.
   * Uses p1_chat tool with enable_agent_mode for proper session setup with auto-approval.
   */
  private async executePrompt(options: {
    agentId: string;
    promptText: string;
    provider: Provider;
    timeoutMs?: number;
  }): Promise<{
    sessionId: string;
    score?: number;
    durationMs: number;
    metadata?: Record<string, unknown>;
    proofAssetUrl?: string;
    proofStreamId?: string;
  }> {
    const { agentId, promptText, provider, timeoutMs = 300000 } = options;
    const startTime = Date.now();

    // Use p1_chat tool to create session with agent mode (auto-approve tools)
    console.log(`📝 [EvaluationRunner] Creating chat session via p1_chat for agent ${agentId}`);

    const executionId = `eval-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    const chatResult = await this.toolsProvider.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        message: promptText,
        agent_id: agentId,
        provider,
        enable_agent_mode: true,
      },
      { id: executionId, agentId }
    );

    if (chatResult.isError) {
      const content = chatResult.content as Array<{ type: string; text?: string }> | undefined;
      const firstContent = content?.[0];
      const errorText = firstContent?.text || 'Unknown error';
      throw new Error(`Failed to create chat: ${errorText}`);
    }

    // Extract sessionId from _meta
    const meta = (chatResult as Record<string, unknown>)._meta as
      | Record<string, unknown>
      | undefined;
    const sessionId = meta?.sessionId as string | undefined;
    if (!sessionId) {
      throw new Error('p1_chat did not return a sessionId');
    }

    console.log(`📝 [EvaluationRunner] Created session ${sessionId} for prompt evaluation`);

    // Get session path for finalization checks
    const sessionPath = this.sessionManager.getSessionPath(agentId, sessionId);

    // Wait for session to complete (poll for finalization)
    const pollInterval = 2000; // 2 seconds
    const maxAttempts = Math.ceil(timeoutMs / pollInterval);
    let finalized = false;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await this.sleep(pollInterval);

      if (wasSessionFinalized(sessionId)) {
        finalized = true;
        break;
      }

      // Also check if the session directory has finalization marker
      const finalizedMarkerPath = path.join(sessionPath, '.finalized');
      if (fs.existsSync(finalizedMarkerPath)) {
        finalized = true;
        break;
      }
    }

    const durationMs = Date.now() - startTime;

    if (!finalized) {
      throw new Error(`Session timed out after ${timeoutMs}ms without finalization`);
    }

    // Extract score and proof from the completed session
    const { score, proofAssetUrl, proofStreamId } = await this.extractSessionResults(
      agentId,
      sessionId,
      sessionPath
    );

    return {
      sessionId,
      score,
      durationMs,
      metadata: {
        agentId,
        provider,
        executedAt: new Date().toISOString(),
        promptText: promptText.substring(0, 200), // Truncate for metadata
      },
      proofAssetUrl,
      proofStreamId,
    };
  }

  /**
   * Extract score and proof from a completed session.
   */
  private async extractSessionResults(
    agentId: string,
    sessionId: string,
    sessionPath: string
  ): Promise<{
    score?: number;
    proofAssetUrl?: string;
    proofStreamId?: string;
  }> {
    let score: number | undefined;
    let proofAssetUrl: string | undefined;
    let proofStreamId: string | undefined;

    try {
      // Read finalization data from session
      const conversationPath = path.join(sessionPath, 'conversation.jsonl');
      if (fs.existsSync(conversationPath)) {
        const content = fs.readFileSync(conversationPath, 'utf-8');
        const lines = content.trim().split('\n').filter(Boolean);

        // Find the finalization entry - check multiple formats:
        // 1. p1_system with action: "finalize" in arguments
        // 2. p1_system_core with finalize action
        // 3. Tool name containing "finalize"
        for (let i = lines.length - 1; i >= 0; i--) {
          try {
            const entry: ConversationLogEntry = JSON.parse(lines[i]);
            if (entry.role !== 'tool') continue;

            // Get tool name from either snake_case or camelCase field
            const toolName = entry.tool_name ?? entry.toolName;

            // Check for p1_system with action: "finalize" in arguments
            if (toolName === 'p1_system') {
              const args = entry.arguments as Partial<SystemFinalizeArguments> | undefined;
              if (
                (args?.action === 'finalize' || args?.action === 'respond_to_user') &&
                typeof args.overallScore === 'number'
              ) {
                score = args.overallScore;
                console.log(`[EvaluationRunner] Extracted score ${score} from p1_system finalize`);
                break;
              }
            }

            // Check for toolName containing "finalize"
            if (toolName?.includes('finalize')) {
              const result =
                typeof entry.content === 'string'
                  ? (JSON.parse(entry.content) as {
                      result?: { overallScore?: number };
                      overallScore?: number;
                    })
                  : (entry.content as
                      | { result?: { overallScore?: number }; overallScore?: number }
                      | undefined);
              if (typeof result?.result?.overallScore === 'number') {
                score = result.result.overallScore;
              } else if (typeof result?.overallScore === 'number') {
                score = result.overallScore;
              }
              if (score !== undefined) {
                console.log(`[EvaluationRunner] Extracted score ${score} from finalize tool`);
                break;
              }
            }

            // Check for p1_system_core with finalize action
            if (toolName === 'p1_system_core') {
              const result =
                typeof entry.content === 'string'
                  ? (JSON.parse(entry.content) as {
                      result?: { structuredContent?: { overallScore?: number } };
                    })
                  : (entry.content as
                      | { result?: { structuredContent?: { overallScore?: number } } }
                      | undefined);
              if (typeof result?.result?.structuredContent?.overallScore === 'number') {
                score = result.result.structuredContent.overallScore;
                console.log(`[EvaluationRunner] Extracted score ${score} from p1_system_core`);
                break;
              }
            }
          } catch {
            continue;
          }
        }
      }

      // Extract proof from todos
      const todos = await this.sessionTodoService.list(agentId, sessionId);
      const completedTodoWithProof = todos.find(t => t.status === 'completed' && t.proof?.streamId);

      if (completedTodoWithProof?.proof?.streamId) {
        proofStreamId = completedTodoWithProof.proof.streamId;

        // Try to get the proof image URL
        try {
          const { frame } = await this.liveStreamService.getLatestVisualFrameForIdentity({
            agentId,
            sessionId,
            streamId: proofStreamId,
          });

          if (frame?.path) {
            // Convert to session-assets URL format
            proofAssetUrl = `/session-assets/${agentId}/${sessionId}/${path.basename(frame.path)}`;
          }
        } catch (error) {
          console.warn(`[EvaluationRunner] Failed to get proof frame: ${error}`);
        }
      }
    } catch (error) {
      console.warn(`[EvaluationRunner] Failed to extract session results: ${error}`);
    }

    return { score, proofAssetUrl, proofStreamId };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
