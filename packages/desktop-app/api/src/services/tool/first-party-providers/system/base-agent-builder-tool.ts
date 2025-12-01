import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ProviderTool, ToolExecutionContext } from '../../tool-provider-types';
import { ToolsProviderService } from '../../tools-provider-service';
import { ChatHistoryService } from '../../../chat/chat-history-service';
import { BaseTool } from '../base-tool';

/**
 * Base class that provides common functionality for agent builder tools
 */
export abstract class BaseAgentBuilderTool extends BaseTool {
  // Abstract getters that each tool must implement (id, name, description from BaseToolImplementation)
  abstract get id(): string;
  abstract get name(): string;
  abstract get description(): string;

  /**
   * Default autoExecute setting - read tools should be true, write tools should override to false
   */
  get autoExecute(): boolean {
    return true; // Default to true for read operations
  }

  abstract get outputSchema(): ExtendedJSONSchema;

  abstract execute(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult>;

  // Dependencies available to all agent builder tools
  protected toolsProviderService?: ToolsProviderService;
  protected toolRegistry?: ToolsProviderService;
  protected agentManagementService?: any;
  protected userToolsService?: any;
  protected feedbackService?: any;
  protected sessionsService?: ChatHistoryService;

  /**
   * Initialize dependencies for this tool
   */
  public setDependencies(
    toolsProviderService?: ToolsProviderService,
    agentManagementService?: any,
    userToolsService?: any,
    feedbackService?: any,
    sessionsService?: ChatHistoryService
  ): void {
    this.toolsProviderService = toolsProviderService;
    this.toolRegistry = toolsProviderService;
    this.agentManagementService = agentManagementService;
    this.userToolsService = userToolsService;
    this.feedbackService = feedbackService;
    this.sessionsService = sessionsService;
  }

  /**
   * Helper method to convert string to PascalCase
   */
  protected toPascalCase(str: string): string {
    return str.replace(/(?:^|_)([a-z])/g, (_, char) => char.toUpperCase()).replace(/_/g, '');
  }

  /**
   * Helper method to validate tool registry is available
   */
  protected ensureToolsProviderService(): void {
    if (!this.toolsProviderService) {
      throw new Error('Tools provider service not available');
    }
  }

  protected async findTool(identifier: string): Promise<ProviderTool | undefined> {
    this.ensureToolsProviderService();

    return this.toolsProviderService!.findTool(identifier);
  }

  /**
   * Helper method to validate agent management service is available
   */
  protected ensureAgentManagementService(): void {
    if (!this.agentManagementService) {
      throw new Error('Agent management service not available');
    }
  }
}
