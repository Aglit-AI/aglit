import { CallToolResult } from '@aglit-ai/types';
import { BaseTool } from '../base-tool';
import { FreeCADTool } from './types';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * Base class for FreeCAD tools providing common functionality
 */
export abstract class BaseFreeCADTool extends BaseTool implements FreeCADTool {
  // Abstract getters that each tool must implement
  abstract get id(): string;
  abstract get description(): string;
  abstract get categories(): string[];
  abstract get inputSchema(): {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };

  // Provider ID for FreeCAD tools
  get providerId(): string {
    return 'freecad';
  }

  // FreeCAD bundle ID for macOS (may vary based on installation method)
  // Common values: org.freecadweb.FreeCAD, org.freecad.FreeCAD
  abstract get requiredAppBundleId(): string | undefined;

  // Bundle ID for desktop streaming - enables visual feedback
  abstract get desktopAppBundleId(): string | undefined;

  /**
   * Default autoExecute setting - read tools should be true, write tools should override to false
   */
  get autoExecute(): boolean {
    return true; // Default to true for read operations
  }

  abstract execute(args: any): Promise<CallToolResult>;

  /**
   * Get the FreeCAD command-line executable path
   * Checks common installation locations
   */
  protected async getFreeCADCommand(): Promise<string> {
    const commonPaths = [
      '/Applications/FreeCAD.app/Contents/MacOS/FreeCAD',
      '/Applications/FreeCAD.app/Contents/bin/freecad',
      '/usr/local/bin/freecadcmd',
      '/opt/homebrew/bin/freecadcmd',
      'freecadcmd' // System PATH
    ];

    for (const path of commonPaths) {
      try {
        await execAsync(`command -v ${path}`);
        console.log(`✅ [${this.name}] Found FreeCAD at: ${path}`);
        return path;
      } catch {
        // Try next path
      }
    }

    // Default to freecadcmd and let it fail with a better error message
    return 'freecadcmd';
  }

  /**
   * Execute a Python script using FreeCAD's Python interpreter
   * Can be executed via CLI or through the GUI console
   */
  protected async executePythonScript(
    script: string,
    options: {
      timeout?: number;
      useGUI?: boolean;
      scriptPath?: string;
    } = {}
  ): Promise<{ success: boolean; output: string; error?: string }> {
    const timeout = options.timeout ?? 30000; // 30 second default
    const startTime = Date.now();

    console.log(`🐍 [${this.name}] Executing FreeCAD Python script:`, {
      scriptLength: script.length,
      timeout,
      useGUI: options.useGUI,
      timestamp: new Date().toISOString(),
    });

    try {
      const freecadCmd = await this.getFreeCADCommand();

      // Open FreeCAD app if GUI mode is requested
      if (options.useGUI && this.requiredAppBundleId) {
        await this.ensureAppIsRunning(this.requiredAppBundleId);
      }

      // Execute via command line (headless mode by default)
      const command = options.useGUI
        ? `osascript -e 'tell application "FreeCAD" to activate' && sleep 1`
        : `${freecadCmd} -c "${this.escapePythonScript(script)}"`;

      console.log(`⚙️ [${this.name}] Executing command: ${command.substring(0, 100)}...`);

      const executionPromise = execAsync(command, {
        timeout,
        maxBuffer: 10 * 1024 * 1024 // 10MB buffer for large outputs
      });

      const { stdout, stderr } = await executionPromise;
      const executionTime = Date.now() - startTime;

      console.log(`⏱️ [${this.name}] Script execution completed in ${executionTime}ms`);

      if (stderr && stderr.trim()) {
        console.warn(`⚠️ [${this.name}] FreeCAD stderr:`, stderr);
      }

      return {
        success: true,
        output: stdout.trim(),
      };

    } catch (error: any) {
      const executionTime = Date.now() - startTime;

      console.error(`❌ [${this.name}] FreeCAD Python execution failed:`, {
        error: error.message || error,
        errorCode: error.code,
        executionTime,
        timeout,
        timestamp: new Date().toISOString(),
      });

      return {
        success: false,
        output: '',
        error: this.parseFreeCADError(error.message || error),
      };
    }
  }

  /**
   * Open FreeCAD application by bundle ID if it's not already running
   */
  async ensureAppIsRunning(bundleId: string): Promise<void> {
    try {
      console.log(`🔍 [${this.name}] Checking if ${bundleId} is running...`);

      const isRunning = await this.checkAppRunningByBundleId(bundleId);
      console.log(`📊 [${this.name}] App running status: ${isRunning ? 'RUNNING' : 'NOT RUNNING'}`);

      if (!isRunning) {
        console.log(`🚀 [${this.name}] Opening ${bundleId}...`);

        try {
          const { stderr } = await execAsync(`open -b "${bundleId}"`);

          if (stderr && stderr.trim()) {
            const stderrLower = stderr.toLowerCase();
            if (stderrLower.includes('unable to find application') ||
                stderrLower.includes('does not exist') ||
                stderrLower.includes('no such file')) {
              throw new Error(`FreeCAD is not installed or could not be found. Please install FreeCAD from https://www.freecad.org/downloads.php`);
            }
            console.warn(`⚠️ [${this.name}] Warning from 'open' command:`, stderr);
          }
        } catch (openError: any) {
          const errorMsg = openError.message || String(openError);
          if (errorMsg.toLowerCase().includes('unable to find application') ||
              errorMsg.toLowerCase().includes('does not exist')) {
            throw new Error(`FreeCAD is not installed. Please install from https://www.freecad.org/downloads.php`);
          }
          throw openError;
        }

        // Poll for app to be running
        const maxAttempts = 20;
        const pollInterval = 500;

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          await new Promise(resolve => setTimeout(resolve, pollInterval));
          const isNowRunning = await this.checkAppRunningByBundleId(bundleId);

          if (isNowRunning) {
            console.log(`✅ [${this.name}] ${bundleId} is now running`);
            return;
          }
        }

        console.warn(`⚠️ [${this.name}] ${bundleId} did not start within timeout`);
      } else {
        console.log(`✅ [${this.name}] ${bundleId} is already running`);
      }
    } catch (error) {
      console.error(`❌ [${this.name}] Error while ensuring app is running:`, error);
      if (error instanceof Error && error.message.includes('not installed')) {
        throw error;
      }
    }
  }

  /**
   * Check if FreeCAD is currently running
   */
  private async checkAppRunningByBundleId(bundleId: string): Promise<boolean> {
    try {
      const { stdout } = await execAsync(`ps aux | grep -i "${bundleId}" | grep -v grep`);
      return stdout.trim().length > 0;
    } catch (error) {
      return false;
    }
  }

  /**
   * Escape Python script for shell execution
   */
  private escapePythonScript(script: string): string {
    return script
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\$/g, '\\$')
      .replace(/`/g, '\\`');
  }

  /**
   * Parse FreeCAD-specific error messages
   */
  private parseFreeCADError(error: string): string {
    const errorPatterns = [
      {
        pattern: /not installed|could not be found/i,
        message: 'FreeCAD is not installed. Please install from https://www.freecad.org/downloads.php'
      },
      {
        pattern: /Application isn't running/i,
        message: 'FreeCAD is not running. Please open FreeCAD and try again.'
      },
      {
        pattern: /Permission denied/i,
        message: 'Permission denied. Please grant FreeCAD the necessary permissions.'
      },
      {
        pattern: /Timeout|timed out/i,
        message: 'FreeCAD operation timed out. The operation may be too complex or FreeCAD may be unresponsive.'
      },
      {
        pattern: /No such file/i,
        message: 'File not found. Please check the file path and try again.'
      },
      {
        pattern: /ImportError|ModuleNotFoundError/i,
        message: 'FreeCAD module not found. Please ensure FreeCAD is properly installed.'
      }
    ];

    for (const { pattern, message } of errorPatterns) {
      if (pattern.test(error)) {
        return message;
      }
    }

    return `FreeCAD error: ${error}`;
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
   * Check if running on macOS
   */
  protected checkMacOSCompatibility(): void {
    if (process.platform !== 'darwin') {
      throw new Error('FreeCAD tools are currently optimized for macOS. For other platforms, use terminal tools directly.');
    }
  }

  /**
   * Validate file path exists
   */
  protected async validateFilePath(filePath: string): Promise<void> {
    try {
      await execAsync(`test -f "${filePath}"`);
    } catch {
      throw new Error(`File not found: ${filePath}`);
    }
  }
}
