import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS } from '../constants';

/**
 * Tool for executing custom Apple Script code with security validation
 */
export class ExecuteAppleScriptTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_execute_applescript';
  }

  get name(): string {
    return 'p1_app_execute_applescript';
  }

  get displayName(): string {
    return 'Execute AppleScript';
  }

  get description(): string {
    return 'Execute custom Apple Script code with security validation and error handling';
  }

  get shortDescription(): string {
    return 'Execute custom Apple Script code';
  }

  get categories(): string[] {
    return ['Apple'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredAppleBundleId(): string | undefined {
    return undefined;
  }

  get desktopAppleBundleId(): string | undefined {
    return undefined;
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        script: {
          type: 'string',
          description:
            'The Apple Script code to execute. Note: Dangerous operations like shell scripts, file system modifications, and system control commands are restricted for security.',
        },
        returnType: {
          type: 'string',
          enum: ['string', 'json', 'boolean', 'number'],
          description: 'Expected return type for result parsing (default: string)',
          default: 'string',
        },
        timeout: {
          type: 'number',
          description: 'Execution timeout in milliseconds (default: 15000, max: 60000)',
          minimum: 1000,
          maximum: 60000,
          default: 15000,
        },
      },
      required: ['script'],
    };
  }

  validateArgs(args: any): void {
    if (!args.script || typeof args.script !== 'string') {
      throw new Error('script parameter is required and must be a string');
    }

    if (args.script.trim().length === 0) {
      throw new Error('script cannot be empty');
    }

    if (args.script.length > 10000) {
      throw new Error('script content cannot exceed 10,000 characters');
    }

    if (args.returnType && !['string', 'json', 'boolean', 'number'].includes(args.returnType)) {
      throw new Error('returnType must be one of: string, json, boolean, number');
    }

    if (
      args.timeout &&
      (typeof args.timeout !== 'number' || args.timeout < 1000 || args.timeout > 60000)
    ) {
      throw new Error('timeout must be a number between 1000 and 60000 milliseconds');
    }
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOSCompatibility();

      // Validate arguments
      this.validateArgs(args);

      const { script, returnType = 'string', timeout = EXECUTION_TIMEOUTS.GENERIC_SCRIPT } = args;

      console.log(`🍎 [ExecuteAppleScript] Executing custom Apple Script (${script.length} chars)`);

      // Execute the Apple Script
      const context: AppleScriptContext = {
        script: script.trim(),
        timeout,
        returnType,
      };

      const result = await this.executeAppleScript(context);

      if (result.success) {
        // Format output based on return type
        const formattedOutput = this.formatScriptOutput(result.output, returnType);

        return this.formatSuccessResult(
          `✅ **Apple Script executed successfully!**\n\n` +
            `**Execution time:** ${result.executionTime}ms\n` +
            `**Return type:** ${returnType}\n\n` +
            `**Result:**\n\`\`\`\n${formattedOutput}\n\`\`\``,
          {
            result: result.output,
            returnType,
            executionTime: result.executionTime,
            scriptLength: script.length,
          }
        );
      } else {
        return this.formatErrorResult(result.error || 'Apple Script execution failed', {
          scriptLength: script.length,
          returnType,
          executionTime: result.executionTime,
          error: result.error,
        });
      }
    } catch (error: any) {
      console.error('❌ [ExecuteAppleScript] Execution failed:', error);
      return this.formatErrorResult(
        error.message || 'An unexpected error occurred while executing the Apple Script'
      );
    }
  }

  /**
   * Format script output for display
   */
  private formatScriptOutput(output: string | undefined, returnType: string): string {
    if (!output) {
      return '(no output)';
    }

    // Limit output length for display
    const maxDisplayLength = 2000;
    if (output.length > maxDisplayLength) {
      return output.substring(0, maxDisplayLength) + '\n\n... (output truncated)';
    }

    // Format JSON for better readability
    if (returnType === 'json') {
      try {
        const parsed = JSON.parse(output);
        return JSON.stringify(parsed, null, 2);
      } catch {
        return output; // Return as-is if not valid JSON
      }
    }

    return output;
  }
}
