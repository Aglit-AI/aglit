import { CallToolResult, ToolExecutionOptions } from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';
import { BackgroundExecutionManager } from '../../../core/background-execution-manager';
import { BrowserService } from '../../../core/browser/browser-automation-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';

// Import debugger tool classes from browser/tools
import { DebuggerAddBreakpointTool } from '../browser/tools/debugger-add-breakpoint';
import { DebuggerEvaluateTool } from '../browser/tools/debugger-evaluate';
import { DebuggerGetCallStackTool } from '../browser/tools/debugger-get-call-stack';
import { DebuggerGetScriptSourceTool } from '../browser/tools/debugger-get-script-source';
import { DebuggerGetScopeVariablesTool } from '../browser/tools/debugger-get-scope-variables';
import { DebuggerListBreakpointsTool } from '../browser/tools/debugger-list-breakpoints';
import { DebuggerListScriptsTool } from '../browser/tools/debugger-list-scripts';
import { DebuggerPauseOnExceptionsTool } from '../browser/tools/debugger-pause-on-exceptions';
import { DebuggerRemoveBreakpointTool } from '../browser/tools/debugger-remove-breakpoint';
import { DebuggerRestartFrameTool } from '../browser/tools/debugger-restart-frame';
import { DebuggerResumeTool } from '../browser/tools/debugger-resume';
import { DebuggerSetVariableTool } from '../browser/tools/debugger-set-variable';
import { DebuggerStepIntoTool } from '../browser/tools/debugger-step-into';
import { DebuggerStepOutTool } from '../browser/tools/debugger-step-out';
import { DebuggerStepOverTool } from '../browser/tools/debugger-step-over';
import { NavigateWithDebuggerTool } from '../browser/tools/navigate-with-debugger';

/**
 * Browser Debug Provider
 * Provides Chrome DevTools Protocol debugging tools for browser sessions.
 * Separated from the main browser provider to reduce tool overhead for agents that don't need debugging.
 */
@singleton()
export class BrowserDebugProvider {
  name = 'browser-debug';
  requiresAuth = false;
  private backgroundManager: BackgroundExecutionManager;
  private tools: Map<string, any> = new Map();

  constructor(@inject('BrowserService') private browserService: BrowserService) {
    this.backgroundManager = new BackgroundExecutionManager({
      defaultTimeout: BrowserService.TOOL_TIMEOUT_MS,
      maxConcurrentExecutions: 5,
      cleanupInterval: 300000, // 5 minutes
    });

    // Register all browser debugger tools
    this.registerTools([
      NavigateWithDebuggerTool,
      DebuggerListScriptsTool,
      DebuggerGetScriptSourceTool,
      DebuggerAddBreakpointTool,
      DebuggerRemoveBreakpointTool,
      DebuggerListBreakpointsTool,
      DebuggerPauseOnExceptionsTool,
      DebuggerResumeTool,
      DebuggerStepOverTool,
      DebuggerStepIntoTool,
      DebuggerStepOutTool,
      DebuggerRestartFrameTool,
      DebuggerGetCallStackTool,
      DebuggerGetScopeVariablesTool,
      DebuggerEvaluateTool,
      DebuggerSetVariableTool,
    ]);

    console.log(
      `🔧 [BrowserDebugProvider] Initialized with ${this.tools.size} browser debugging tools`
    );
  }

  /**
   * Register browser debugger tools dynamically from tool classes
   */
  private registerTools(toolClasses: any[]) {
    for (const ToolClass of toolClasses) {
      try {
        if (!ToolClass) {
          throw new Error('Tool class is undefined');
        }

        // Create tool instance with dependency injection
        const tool = container.resolve(ToolClass);

        // Validate that tool implements the required interface
        if (
          !(tool as any).name ||
          !(tool as any).description ||
          !(tool as any).inputSchema ||
          typeof (tool as any).execute !== 'function'
        ) {
          throw new Error(
            `Tool ${ToolClass.name} does not implement required interface properly. Missing: ${[
              !(tool as any).name && 'name',
              !(tool as any).description && 'description',
              !(tool as any).inputSchema && 'inputSchema',
              typeof (tool as any).execute !== 'function' && 'execute method',
            ]
              .filter(Boolean)
              .join(', ')}`
          );
        }

        this.tools.set((tool as any).id, tool);
      } catch (error) {
        console.error(
          `❌ [BrowserDebugProvider] Failed to register tool ${ToolClass.name}:`,
          error
        );
        throw error; // Fail fast - don't allow improperly implemented tools
      }
    }
  }

  async callTool(
    toolName: string,
    args: any,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      // Extract execution options from args
      const executionOptions: ToolExecutionOptions = {
        run_in_background: args.run_in_background,
        timeout_ms: args.timeout_ms,
        process_id: args.process_id,
      };

      // Remove execution options from tool args
      const toolArgs = { ...args };
      delete toolArgs.run_in_background;
      delete toolArgs.timeout_ms;
      delete toolArgs.process_id;

      // Resolve tool class
      const tool = this.tools.get(toolName);
      if (!tool) {
        throw new Error(`Unknown browser debug tool: ${toolName}`);
      }

      // Validate that agent ID is provided
      if (!context?.agentId) {
        throw new Error(`Browser debug tools require an agent ID. Please provide an agent context.`);
      }

      // Validate arguments using tool's validation method
      tool.validateArgs?.(toolArgs);

      // Add agent context and session ID to args
      const toolArgsWithContext = {
        ...toolArgs,
        agentId: context.agentId,
        sessionId: context.sessionId,
        windowId: args.windowId,
      };

      const executionContext: ToolExecutionContext = {
        ...context,
        windowId: args.windowId,
      };

      // Check if should run in background
      if (executionOptions.run_in_background) {
        if (!args.windowId) {
          throw new Error('Browser debug tools running in background require a windowId');
        }

        const executeFunction = async () => {
          return await (tool as any).execute(toolArgsWithContext, executionContext);
        };

        const execution = await this.backgroundManager.startBackgroundExecution(
          toolName,
          toolArgs,
          executeFunction,
          {
            ...executionOptions,
            sessionId: context?.sessionId,
            agentId: context.agentId,
            timeout_ms: executionOptions.timeout_ms || 15000,
          }
        );

        return {
          content: [
            {
              type: 'text',
              text: `🔄 ${tool.name} started in background\n\nExecution ID: ${execution.id}\nStatus: ${execution.status}`,
            },
          ],
          isError: false,
          _meta: {
            windowId: args.windowId,
            backgroundExecution: execution,
            executionId: execution.id,
          },
        };
      }

      // Synchronous execution
      const result = await (tool as any).execute(toolArgsWithContext, executionContext);
      return result;
    } catch (error) {
      console.error(`❌ [BrowserDebugProvider] Error in ${toolName}:`, error);
      return {
        content: [
          {
            type: 'text',
            text: `Error executing ${toolName}: ${error instanceof Error ? error.message : error}`,
          },
        ],
        isError: true,
      };
    }
  }

  getAvailableTools() {
    return Array.from(this.tools.values()).map(tool => ({
      name: tool.id,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));
  }

  async cleanup(): Promise<void> {
    this.backgroundManager.shutdown();
  }

  async cleanupConversation(sessionId: string) {
    this.backgroundManager.cleanupConversation(sessionId);
  }

  getBackgroundManager(): BackgroundExecutionManager {
    return this.backgroundManager;
  }

  // ToolProvider interface implementation
  getTools(): ProviderTool[] {
    return Array.from(this.tools.values()).map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);
      return {
        id: tool.id,
        name: tool.name,
        displayName: tool.displayName,
        description: tool.description,
        shortDescription:
          tool.description.length > 100
            ? `${tool.description.substring(0, 97)}...`
            : tool.description,
        categories: tool.categories || ['Browser', 'Debug'],
        providerId: providerType,
        providerType,
        providerName,
        requiresAuth: this.requiresAuth,
        autoExecute: tool.autoExecute,
        inputSchema: tool.inputSchema as any,
      };
    });
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    return await this.callTool(toolName, args, context);
  }
}
