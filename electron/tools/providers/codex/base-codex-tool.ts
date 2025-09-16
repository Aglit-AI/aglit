import { CallToolResult } from '../../../../shared/types/api.js';
import { BaseTool, BaseToolImplementation } from '../../base-tool.interface.js';
import { ToolExecutionContext } from '../../tool-registry.js';

/**
 * Codex-specific security configuration
 */
export interface CodexSecuritySettings {
  cliFlags: string[];
  timeout: number | null;
  allowedCommands: string[];
  restrictedDirectories: string[];
  allowFileOperations: boolean;
  allowGitOperations: boolean;
  allowNetworkAccess: boolean;
}

/**
 * Codex agent configuration interface
 */
export interface CodexAgentConfig {
  id: string;
  name: string;
  description: string;
  model: string;
  securitySettings: CodexSecuritySettings;
  defaultWorkingDirectory?: string;
  maxExecutionTime?: number;
}

/**
 * Codex-specific tool interface
 */
export interface CodexTool extends BaseTool {
  /**
   * Execute the tool with agent context and security settings
   */
  execute(
    args: Record<string, any>,
    context?: ToolExecutionContext,
    agentConfig?: CodexAgentConfig
  ): Promise<CallToolResult>;

  /**
   * Validate arguments against agent security settings
   */
  validateWithSecurity(
    args: Record<string, any>,
    securitySettings: CodexSecuritySettings
  ): void;
}

/**
 * Base class for Codex tools with common functionality
 */
export abstract class BaseCodexTool extends BaseToolImplementation implements CodexTool {
  // Abstract getters that each tool must implement
  abstract get id(): string;
  abstract get name(): string;
  abstract get description(): string;

  // Category is always 'Codex' for Codex tools
  get category(): string {
    return 'Codex';
  }

  abstract execute(
    args: Record<string, any>,
    context?: ToolExecutionContext,
    agentConfig?: CodexAgentConfig
  ): Promise<CallToolResult>;

  /**
   * Default security validation - can be overridden by specific tools
   */
  validateWithSecurity(
    args: Record<string, any>,
    securitySettings: CodexSecuritySettings
  ): void {
    // Validate basic arguments first
    this.validateArgs?.(args);

    // Additional security validations
    if (args.command) {
      this.validateCommand(args.command, securitySettings);
    }

    if (args.workingDirectory) {
      this.validateDirectory(args.workingDirectory, securitySettings);
    }
  }

  /**
   * Validate command against allowed patterns
   */
  protected validateCommand(command: string, securitySettings: CodexSecuritySettings): void {
    const { allowedCommands } = securitySettings;

    if (allowedCommands.length > 0) {
      const commandParts = command.trim().split(/\s+/);
      const baseCommand = commandParts[0];

      const isAllowed = allowedCommands.some(allowed => {
        // Support wildcard patterns
        if (allowed.includes('*')) {
          const pattern = allowed.replace(/\*/g, '.*');
          return new RegExp(`^${pattern}$`).test(baseCommand);
        }
        return baseCommand === allowed || baseCommand.endsWith(`/${allowed}`);
      });

      if (!isAllowed) {
        throw new Error(`Command '${baseCommand}' is not allowed. Permitted commands: ${allowedCommands.join(', ')}`);
      }
    }
  }

  /**
   * Validate directory access
   */
  protected validateDirectory(directory: string, securitySettings: CodexSecuritySettings): void {
    const { restrictedDirectories } = securitySettings;

    // Check if directory is restricted
    for (const restricted of restrictedDirectories) {
      if (directory.startsWith(restricted)) {
        throw new Error(`Access to directory '${directory}' is restricted`);
      }
    }
  }

  /**
   * Create a standardized error result
   */
  protected createErrorResult(message: string, toolName: string): CallToolResult {
    return {
      content: [{
        type: 'text',
        text: `Error in ${toolName}: ${message}`
      }],
      isError: true,
      _meta: {
        toolName,
        error: message
      }
    };
  }

  /**
   * Create a standardized success result
   */
  protected createSuccessResult(
    output: string,
    toolName: string,
    metadata: Record<string, any> = {}
  ): CallToolResult {
    return {
      content: [{
        type: 'text',
        text: output
      }],
      isError: false,
      _meta: {
        toolName,
        success: true,
        ...metadata
      }
    };
  }
}