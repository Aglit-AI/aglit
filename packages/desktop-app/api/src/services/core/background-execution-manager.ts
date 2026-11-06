/**
 * Background Execution Manager
 *
 * Provides universal background execution capabilities for all tool types,
 * extending the existing Bash background system to support browser tools,
 * system tools, and any custom tools that need async execution with
 * timeout and cancellation support.
 */

import { EventEmitter } from 'events';
import { BackgroundToolExecution, BackgroundToolOutput, ToolExecutionOptions, CallToolResult } from '@aglit-ai/types';
import * as logger from '../../utils/mcp-logger';

export interface BackgroundExecutionConfig {
  defaultTimeout: number; // Default timeout in milliseconds; 0 disables hard timeout
  maxConcurrentExecutions: number; // Max concurrent background processes
  cleanupInterval: number; // How often to cleanup completed processes (ms)
}

export class BackgroundExecutionManager extends EventEmitter {
  private executions: Map<string, BackgroundToolExecution> = new Map();
  private timeouts: Map<string, NodeJS.Timeout> = new Map();
  private cleanupTimer?: NodeJS.Timeout;
  private config: BackgroundExecutionConfig;

  constructor(config?: Partial<BackgroundExecutionConfig>) {
    super();

    this.config = {
      defaultTimeout: 60000, // 60 seconds default
      maxConcurrentExecutions: 10,
      cleanupInterval: 300000, // 5 minutes
      ...config
    };

    // Start cleanup timer
    this.startCleanupTimer();

    logger.log('🔄 [BackgroundExecutionManager] Initialized with config:', this.config);
  }

  /**
   * Start a tool execution in the background
   */
  async startBackgroundExecution(
    toolName: string,
    args: Record<string, any>,
    executeFunction: () => Promise<CallToolResult>,
    options: ToolExecutionOptions & {
      sessionId?: string;
      employeeId?: string;
    }
  ): Promise<BackgroundToolExecution> {
    // Check concurrent execution limit
    const runningCount = Array.from(this.executions.values())
      .filter(exec => exec.status === 'running').length;

    if (runningCount >= this.config.maxConcurrentExecutions) {
      throw new Error(`Maximum concurrent executions reached (${this.config.maxConcurrentExecutions})`);
    }

    const executionId = options.process_id || this.generateExecutionId(toolName);
    const timeoutMs = options.timeout_ms ?? this.config.defaultTimeout;

    const execution: BackgroundToolExecution = {
      id: executionId,
      toolName,
      arguments: args,
      status: 'running',
      startTime: new Date(),
      timeoutMs,
      output: [],
      userId: 'system', // Simplified - all executions use system user
      sessionId: options.sessionId,
      employeeId: options.employeeId
    };

    this.executions.set(executionId, execution);

    // Add timeout if specified
    if (timeoutMs > 0) {
      const timeoutHandle = setTimeout(() => {
        this.cancelExecution(executionId, 'timeout');
      }, timeoutMs);
      this.timeouts.set(executionId, timeoutHandle);
    }

    // Start execution asynchronously
    this.executeAsync(executionId, executeFunction);

    this.emit('executionStarted', execution);
    logger.log(`🔄 [BackgroundExecutionManager] Started background execution: ${executionId} (${toolName})`);

    return execution;
  }

  /**
   * Execute the tool function asynchronously and handle the result
   */
  private async executeAsync(
    executionId: string,
    executeFunction: () => Promise<CallToolResult>
  ): Promise<void> {
    const execution = this.executions.get(executionId);
    if (!execution) return;

    try {
      this.addOutput(executionId, 'progress', `Starting ${execution.toolName} execution...`);

      const result = await executeFunction();

      // Check if execution was cancelled during execution
      const currentExecution = this.executions.get(executionId);
      if (!currentExecution || currentExecution.status !== 'running') {
        return;
      }

      // Update execution with result
      currentExecution.status = 'completed';
      currentExecution.result = result;
      currentExecution.endTime = new Date();

      this.addOutput(executionId, 'result', `${execution.toolName} completed successfully`);

      // Clean up timeout
      this.clearTimeout(executionId);

      this.emit('executionCompleted', currentExecution);
      logger.log(`✅ [BackgroundExecutionManager] Execution completed: ${executionId}`);

    } catch (error) {
      const currentExecution = this.executions.get(executionId);
      if (!currentExecution) return;

      currentExecution.status = 'failed';
      currentExecution.error = error instanceof Error ? error.message : String(error);
      currentExecution.endTime = new Date();

      this.addOutput(executionId, 'error', `${execution.toolName} failed: ${currentExecution.error}`);

      // Clean up timeout
      this.clearTimeout(executionId);

      this.emit('executionFailed', currentExecution);
      console.error(`❌ [BackgroundExecutionManager] Execution failed: ${executionId}`, error);
    }
  }

  /**
   * Add output to a background execution
   */
  addOutput(executionId: string, type: BackgroundToolOutput['type'], content: string, data?: any): void {
    const execution = this.executions.get(executionId);
    if (!execution) return;

    const output: BackgroundToolOutput = {
      timestamp: new Date(),
      type,
      content,
      data
    };

    execution.output = execution.output || [];
    execution.output.push(output);

    this.emit('executionOutput', { executionId, output });
  }

  /**
   * Cancel a background execution
   */
  cancelExecution(executionId: string, reason: 'cancelled' | 'timeout' = 'cancelled'): boolean {
    const execution = this.executions.get(executionId);
    if (!execution || execution.status !== 'running') {
      return false;
    }

    execution.status = reason;
    execution.endTime = new Date();
    execution.error = reason === 'timeout' ? 'Execution timed out' : 'Execution cancelled';

    this.addOutput(executionId, 'error', execution.error);
    this.clearTimeout(executionId);

    this.emit('executionCancelled', execution);
    logger.log(`🛑 [BackgroundExecutionManager] Execution ${reason}: ${executionId}`);

    return true;
  }

  /**
   * Get a background execution by ID
   */
  getExecution(executionId: string): BackgroundToolExecution | undefined {
    return this.executions.get(executionId);
  }

  /**
   * Get all background executions for a user
   */
  getUserExecutions(userId: string): BackgroundToolExecution[] {
    return Array.from(this.executions.values())
      .filter(exec => exec.userId === userId);
  }

  /**
   * Get all background executions (simplified model without user filtering)
   */
  getAllExecutions(): BackgroundToolExecution[] {
    return Array.from(this.executions.values());
  }

  /**
   * Get all running background executions
   */
  getRunningExecutions(): BackgroundToolExecution[] {
    return Array.from(this.executions.values())
      .filter(exec => exec.status === 'running');
  }

  /**
   * Get output from a background execution with optional filtering
   */
  getExecutionOutput(executionId: string, filter?: string): BackgroundToolOutput[] {
    const execution = this.executions.get(executionId);
    if (!execution || !execution.output) {
      return [];
    }

    if (!filter) {
      return execution.output;
    }

    // Simple regex filter on content
    const regex = new RegExp(filter, 'i');
    return execution.output.filter(output =>
      regex.test(output.content) ||
      regex.test(output.type)
    );
  }

  /**
   * Cleanup completed and old executions
   */
  cleanup(): void {
    const now = Date.now();
    const maxAge = 3600000; // 1 hour

    for (const [id, execution] of this.executions.entries()) {
      const age = now - execution.startTime.getTime();

      // Remove old completed/failed executions
      if ((execution.status === 'completed' || execution.status === 'failed' ||
           execution.status === 'cancelled' || execution.status === 'timeout') &&
          age > maxAge) {
        this.executions.delete(id);
        this.clearTimeout(id);
        logger.log(`🧹 [BackgroundExecutionManager] Cleaned up old execution: ${id}`);
      }
    }
  }

  /**
   * Cleanup all executions for a session
   */
  cleanupConversation(sessionId: string): void {
    for (const [id, execution] of this.executions.entries()) {
      if (execution.sessionId === sessionId) {
        if (execution.status === 'running') {
          this.cancelExecution(id, 'cancelled');
        }
        this.executions.delete(id);
        this.clearTimeout(id);
        logger.log(`🧹 [BackgroundExecutionManager] Cleaned up execution for session ${sessionId}: ${id}`);
      }
    }
  }

  /**
   * Shutdown the background execution manager
   */
  shutdown(): void {
    // Cancel all running executions
    for (const [id, execution] of this.executions.entries()) {
      if (execution.status === 'running') {
        this.cancelExecution(id, 'cancelled');
      }
    }

    // Clear all timeouts
    for (const timeout of this.timeouts.values()) {
      clearTimeout(timeout);
    }
    this.timeouts.clear();

    // Stop cleanup timer
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
    }

    logger.log('🛑 [BackgroundExecutionManager] Shutdown complete');
  }

  private generateExecutionId(toolName: string): string {
    const timestamp = Date.now();
    const random = Math.random().toString(36).substr(2, 9);
    return `${toolName}_${timestamp}_${random}`;
  }

  private clearTimeout(executionId: string): void {
    const timeout = this.timeouts.get(executionId);
    if (timeout) {
      clearTimeout(timeout);
      this.timeouts.delete(executionId);
    }
  }

  private startCleanupTimer(): void {
    this.cleanupTimer = setInterval(() => {
      this.cleanup();
    }, this.config.cleanupInterval);
  }
}
