import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../base-tool';
import { AppleTool, AppleScriptContext, AppleScriptResult } from './types';
import { ERROR_MESSAGES, EXECUTION_TIMEOUTS } from './constants';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * Base class for Apple Script tools providing common functionality
 */
export abstract class BaseAppleTool extends BaseTool implements AppleTool {
  // Abstract getters that each tool must implement
  abstract get id(): string;
  abstract get description(): string;
  abstract get categories(): string[];
  abstract get inputSchema(): {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };

  // Abstract: Return the macOS app bundle ID this tool requires (e.g., "com.apple.Mail", "com.apple.Notes")
  // Return undefined if no app needs to be auto-opened
  abstract get requiredAppleBundleId(): string | undefined;

  // Abstract: Return the macOS app bundle ID for desktop streaming (e.g., "com.apple.iCal", "com.apple.mail")
  // Return undefined if this tool doesn't need desktop streaming
  abstract get desktopAppleBundleId(): string | undefined;

  /**
   * Default autoExecute setting - read tools should be true, write tools should override to false
   */
  get autoExecute(): boolean {
    return true; // Default to true for read operations
  }

  abstract execute(args: any): Promise<CallToolResult>;

  /**
   * Open an Apple application by bundle ID if it's not already running
   */
  async ensureAppIsRunning(bundleId: string): Promise<void> {
    try {
      // Check if app is already running
      const isRunning = await this.checkAppRunningByBundleId(bundleId);

      if (!isRunning) {
        console.log(`🍎 [${this.name}] Opening ${bundleId}...`);
        // Use 'open -b' command for bundle IDs
        await execAsync(`open -b "${bundleId}"`);

        // Poll for app to be running (with timeout)
        const maxAttempts = 20; // 10 seconds max
        const pollInterval = 500; // Check every 500ms

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          await new Promise(resolve => setTimeout(resolve, pollInterval));
          const isNowRunning = await this.checkAppRunningByBundleId(bundleId);

          if (isNowRunning) {
            console.log(`🍎 [${this.name}] ${bundleId} is now running (took ${(attempt + 1) * pollInterval}ms)`);
            return;
          }
        }

        console.warn(`⚠️ [${this.name}] ${bundleId} did not start within timeout period`);
      }
    } catch (error) {
      console.warn(`⚠️ [${this.name}] Could not verify/open ${bundleId}:`, error);
      // Don't throw here - let the actual script execution handle the error
    }
  }

  /**
   * Check if an application is currently running by bundle ID
   */
  private async checkAppRunningByBundleId(bundleId: string): Promise<boolean> {
    try {
      // Use active-win if available, otherwise fall back to ps command
      const { stdout } = await execAsync(`ps aux | grep -i "${bundleId}" | grep -v grep`);
      return stdout.trim().length > 0;
    } catch (error) {
      // grep returns exit code 1 if no matches found, which throws an error
      return false;
    }
  }

  /**
   * Execute an Apple Script with proper error handling and security validation
   */
  protected async executeAppleScript(context: AppleScriptContext): Promise<AppleScriptResult> {
    const startTime = Date.now();
    const timeout = context.timeout ?? EXECUTION_TIMEOUTS.GENERIC_SCRIPT;

    try {
      // Basic security validation
      this.validateScriptSecurity(context.script);

      // Auto-detect and open the target application if needed
      if (context.appBundleId) {
        await this.ensureAppIsRunning(context.appBundleId);
      }

      // Execute the script using osascript
      const command = `osascript -e ${this.escapeForShell(context.script)}`;

      const executionPromise = execAsync(command);
      const { stdout, stderr } = timeout > 0
        ? await Promise.race([
            executionPromise,
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error(ERROR_MESSAGES.TIMEOUT)), timeout)
            )
          ])
        : await executionPromise;

      const executionTime = Date.now() - startTime;

      if (stderr && stderr.trim()) {
        console.warn(`⚠️ [${this.name}] Apple Script warning:`, stderr);
      }

      // Parse result based on expected return type
      const output = this.parseScriptOutput(stdout, context.returnType);

      return {
        success: true,
        output,
        executionTime,
        exitCode: 0
      };

    } catch (error: any) {
      const executionTime = Date.now() - startTime;

      console.error(`❌ [${this.name}] Apple Script execution failed:`, error);

      // Parse Apple Script specific errors
      const errorMessage = this.parseAppleScriptError(error.message || error);

      return {
        success: false,
        error: errorMessage,
        executionTime,
        exitCode: error.code || 1
      };
    }
  }

  /**
   * Basic security validation for Apple Script content
   */
  private validateScriptSecurity(script: string): void {
    // Remove comments and normalize whitespace for analysis
    const normalizedScript = script
      .replace(/--.*$/gm, '') // Remove comments
      .replace(/\s+/g, ' ')
      .toLowerCase();

    // Check for dangerous operations (regex avoids false positives inside identifiers)
    const dangerousPatterns: Array<{ pattern: RegExp; description: string }> = [
      { pattern: /\bdo\s+shell\s+script\b/, description: 'do shell script' },
      { pattern: /rm\s+-rf/, description: 'rm -rf' },
      { pattern: /\bsudo\b/, description: 'sudo' },
      { pattern: /\bquit\s+application\b/, description: 'quit application' },
      { pattern: /\brestart\b/, description: 'restart' },
      { pattern: /\bshutdown\b/, description: 'shutdown' },
      { pattern: /\bmount\b/, description: 'mount' },
      { pattern: /\bunmount\b/, description: 'unmount' },
      { pattern: /\bchmod\b/, description: 'chmod' },
      { pattern: /\bchown\b/, description: 'chown' },
      { pattern: /\bcurl\b/, description: 'curl' },
      { pattern: /\bwget\b/, description: 'wget' },
      { pattern: /\beval\b/, description: 'eval' }
    ];

    for (const { pattern, description } of dangerousPatterns) {
      if (pattern.test(normalizedScript)) {
        throw new Error(`Security violation: Script contains restricted operation '${description}'`);
      }
    }

    // Validate basic AppleScript syntax
    if (!this.hasValidAppleScriptStructure(script)) {
      throw new Error(ERROR_MESSAGES.INVALID_SCRIPT);
    }
  }

  /**
   * Check if script has valid AppleScript structure
   */
  private hasValidAppleScriptStructure(script: string): boolean {
    // Very basic syntax check - look for tell blocks or basic commands
    const hasBasicStructure =
      script.includes('tell application') ||
      script.includes('tell process') ||
      script.includes('set ') ||
      script.includes('get ') ||
      script.includes('return ') ||
      script.includes('say ') ||
      script.includes('beep') ||
      script.includes('display dialog') ||
      script.includes('display notification');

    return hasBasicStructure;
  }

  /**
   * Escape script content for shell execution
   */
  private escapeForShell(script: string): string {
    // Replace special characters and wrap in quotes
    return `'${script.replace(/'/g, "'\"'\"'")}'`;
  }

  /**
   * Parse Apple Script output based on expected return type
   */
  private parseScriptOutput(output: string, returnType?: string): string {
    const trimmedOutput = output.trim();

    switch (returnType) {
      case 'json':
        try {
          // Validate JSON and return formatted
          JSON.parse(trimmedOutput);
          return trimmedOutput;
        } catch {
          throw new Error('Script did not return valid JSON');
        }

      case 'boolean':
        const lowerOutput = trimmedOutput.toLowerCase();
        if (lowerOutput === 'true' || lowerOutput === 'false') {
          return lowerOutput;
        }
        throw new Error('Script did not return a boolean value');

      case 'number':
        const numValue = parseFloat(trimmedOutput);
        if (!isNaN(numValue)) {
          return numValue.toString();
        }
        throw new Error('Script did not return a numeric value');

      case 'string':
      default:
        return trimmedOutput;
    }
  }

  /**
   * Parse and improve Apple Script error messages
   */
  private parseAppleScriptError(error: string): string {
    // Common AppleScript error patterns and user-friendly messages
    const errorPatterns = [
      {
        pattern: /Application isn't running/i,
        message: 'The target application is not running. Please open the application and try again.'
      },
      {
        pattern: /Can't get application/i,
        message: 'The target application could not be found or accessed.'
      },
      {
        pattern: /User canceled/i,
        message: 'Operation was canceled by the user.'
      },
      {
        pattern: /Permission denied/i,
        message: ERROR_MESSAGES.PERMISSION_DENIED
      },
      {
        pattern: /Timeout/i,
        message: ERROR_MESSAGES.TIMEOUT
      },
      {
        pattern: /Syntax error/i,
        message: ERROR_MESSAGES.INVALID_SCRIPT
      }
    ];

    for (const { pattern, message } of errorPatterns) {
      if (pattern.test(error)) {
        return message;
      }
    }

    // Return original error if no pattern matches
    return `Apple Script error: ${error}`;
  }

  /**
   * Format a successful result for tool output
   */
  protected formatSuccessResult(message: string, data?: any): CallToolResult {
    return {
      content: [{
        type: 'text',
        text: message,
        mimeType: 'text/markdown'
      }],
      isError: false,
      _meta: data ? { data } : undefined
    };
  }

  /**
   * Format an error result for tool output
   */
  protected formatErrorResult(error: string, details?: any): CallToolResult {
    return {
      content: [{
        type: 'text',
        text: `❌ **Error**: ${error}`,
        mimeType: 'text/markdown'
      }],
      isError: true,
      _meta: details ? { error: details } : undefined
    };
  }

  /**
   * Template replacement utility for Apple Scripts
   */
  protected replaceTemplateVariables(template: string, variables: Record<string, string>): string {
    let result = template;

    for (const [key, value] of Object.entries(variables)) {
      const placeholder = `{{${key}}}`;
      result = result.replace(new RegExp(placeholder, 'g'), this.escapeAppleScriptString(value));
    }

    return result;
  }

  /**
   * Escape string for use in Apple Script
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
   * Validate common argument patterns
   */
  protected validateRecipient(recipient: string): void {
    if (!recipient || typeof recipient !== 'string' || recipient.trim().length === 0) {
      throw new Error('Recipient is required and must be a non-empty string');
    }

    const trimmedRecipient = recipient.trim();

    // Check if it's a phone number (basic validation)
    const phonePattern = /^[\+]?[\d\s\-\(\)\.]{7,}$/;
    // Check if it's an email
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    // Check if it's a reasonable contact name (letters, spaces, some punctuation)
    const namePattern = /^[a-zA-Z\s\-\.\']+$/;

    if (!phonePattern.test(trimmedRecipient) &&
        !emailPattern.test(trimmedRecipient) &&
        !namePattern.test(trimmedRecipient)) {
      throw new Error(ERROR_MESSAGES.INVALID_RECIPIENT);
    }
  }

  /**
   * Check if running on macOS
   */
  protected checkMacOSCompatibility(): void {
    if (process.platform !== 'darwin') {
      throw new Error('Apple Script tools are only available on macOS');
    }
  }
}
