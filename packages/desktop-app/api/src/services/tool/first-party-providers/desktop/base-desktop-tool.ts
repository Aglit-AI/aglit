import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../base-tool';
import { DesktopTool } from './types';
import { ERROR_MESSAGES } from './constants';
import { exec } from 'child_process';
import { promisify } from 'util';
import { DesktopService } from './desktop-service';

const execAsync = promisify(exec);

/**
 * Base class for Desktop automation tools providing common functionality
 */
export abstract class BaseDesktopTool extends BaseTool implements DesktopTool {
  // Abstract getters that each tool must implement
  abstract get id(): string;
  abstract get description(): string;
  abstract get categories(): string[];
  abstract get providerId(): string;
  abstract get inputSchema(): {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };

  /**
   * Default autoExecute setting - false for desktop tools (require user approval)
   */
  get autoExecute(): boolean {
    return false;
  }

  abstract execute(args: any): Promise<CallToolResult>;

  constructor(protected desktopService: DesktopService) {
    super();
  }

  /**
   * Execute a command with proper error handling
   */
  protected async executeCommand(command: string): Promise<{ stdout: string; stderr: string }> {
    try {
      const { stdout, stderr } = await execAsync(command);
      return { stdout, stderr };
    } catch (error: any) {
      throw new Error(error.message || 'Command execution failed');
    }
  }

  /**
   * Execute AppleScript with proper error handling
   */
  protected async executeAppleScript(script: string): Promise<string> {
    try {
      const escapedScript = this.escapeForShell(script);
      const { stdout } = await execAsync(`osascript -e ${escapedScript}`);
      return stdout.trim();
    } catch (error: any) {
      throw new Error(this.parseAppleScriptError(error.message || error));
    }
  }

  /**
   * Execute cliclick command
   */
  protected async executeCliclick(args: string): Promise<string> {
    try {
      const { stdout } = await execAsync(`cliclick ${args}`);
      return stdout.trim();
    } catch (error: any) {
      throw new Error(`cliclick error: ${error.message || error}`);
    }
  }

  /**
   * Escape script content for shell execution
   */
  protected escapeForShell(script: string): string {
    return `'${script.replace(/'/g, "'\"'\"'")}'`;
  }

  /**
   * Escape string for use in AppleScript
   */
  protected escapeAppleScriptString(value: string): string {
    return value
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\t/g, '\\t');
  }

  /**
   * Parse AppleScript error messages to user-friendly text
   */
  protected parseAppleScriptError(error: string): string {
    const errorPatterns = [
      {
        pattern: /Permission denied/i,
        message: ERROR_MESSAGES.PERMISSION_DENIED,
      },
      {
        pattern: /Application isn't running/i,
        message: 'The target application is not running',
      },
      {
        pattern: /User canceled/i,
        message: 'Operation was canceled by the user',
      },
    ];

    for (const { pattern, message } of errorPatterns) {
      if (pattern.test(error)) {
        return message;
      }
    }

    return `AppleScript error: ${error}`;
  }

  /**
   * Check if running on macOS
   */
  protected checkMacOS(): void {
    this.desktopService.checkMacOS();
  }

  /**
   * Format a successful result for tool output
   */
  protected formatSuccessResult(message: string, data?: any): CallToolResult {
    return {
      content: [
        {
          type: 'text',
          text: message,
          mimeType: 'text/markdown',
        },
      ],
      isError: false,
      _meta: data ? { data } : undefined,
    };
  }

  /**
   * Format an error result for tool output
   */
  protected formatErrorResult(error: string, details?: any): CallToolResult {
    return {
      content: [
        {
          type: 'text',
          text: `❌ **Error**: ${error}`,
          mimeType: 'text/markdown',
        },
      ],
      isError: true,
      _meta: details ? { error: details } : undefined,
    };
  }

  /**
   * Generate a timestamped filename
   */
  protected generateTimestampedFilename(prefix: string, extension: string): string {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    return `${prefix}-${timestamp}.${extension}`;
  }

  /**
   * Validate and sanitize text input
   */
  protected validateTextInput(text: string): void {
    if (typeof text !== 'string') {
      throw new Error(ERROR_MESSAGES.INVALID_TEXT);
    }

    // Check for potentially dangerous characters or patterns
    const dangerousPatterns = [
      /\x00/, // Null bytes
      /[\x01-\x08\x0B\x0C\x0E-\x1F]/, // Other control characters (excluding tab, newline, carriage return)
    ];

    for (const pattern of dangerousPatterns) {
      if (pattern.test(text)) {
        throw new Error(`${ERROR_MESSAGES.INVALID_TEXT}: Contains invalid control characters`);
      }
    }
  }

  /**
   * Process escape sequences in text
   */
  protected processEscapeSequences(text: string): string {
    return text
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t')
      .replace(/\\r/g, '\r')
      .replace(/\\\\/g, '\\');
  }
}
