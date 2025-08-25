import { ToolParameter, ToolCategory, ToolResult } from '../../types/tools.js';
import { BaseBrowserTool } from './base-browser-tool.js';
import { TOOL_DEFINITIONS } from '../tool-definitions.js';

export class BrowserEvaluateTool extends BaseBrowserTool {
  name = TOOL_DEFINITIONS.evaluate.name;
  description = TOOL_DEFINITIONS.evaluate.description;
  category = ToolCategory.BROWSER;
  parameters: ToolParameter[] = [
    {
      name: 'code',
      type: 'string',
      description: 'JavaScript code to execute',
      required: true
    }
  ];

  async execute(parameters: any, playwrightPage: any): Promise<ToolResult> {
    try {
      if (!playwrightPage) {
        return {
          success: false,
          content: 'No Playwright page available',
          error: 'Page not initialized'
        };
      }

      const { code } = parameters;
      
      // Wait for page to be ready
      try {
        await playwrightPage.waitForLoadState('domcontentloaded', { timeout: 10000 });
      } catch (error) {
        // If page is not ready, try to execute anyway
        console.log('⚠️ Page not fully loaded, attempting to execute code anyway');
      }

      // Capture console output and execute the JavaScript code
      const result = await playwrightPage.evaluate((codeToExecute: string) => {
        const stdout: string[] = [];
        const stderr: string[] = [];
        let executionResult: any = null;
        let executionError: string | null = null;

        // Override console methods to capture output
        const originalLog = console.log;
        const originalError = console.error;
        const originalWarn = console.warn;
        const originalInfo = console.info;

        console.log = (...args: any[]) => {
          stdout.push(`[LOG] ${args.map(arg => 
            typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
          ).join(' ')}`);
          originalLog.apply(console, args);
        };

        console.error = (...args: any[]) => {
          stderr.push(`[ERROR] ${args.map(arg => 
            typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
          ).join(' ')}`);
          originalError.apply(console, args);
        };

        console.warn = (...args: any[]) => {
          stdout.push(`[WARN] ${args.map(arg => 
            typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
          ).join(' ')}`);
          originalWarn.apply(console, args);
        };

        console.info = (...args: any[]) => {
          stdout.push(`[INFO] ${args.map(arg => 
            typeof arg === 'object' ? JSON.stringify(arg, null, 2) : String(arg)
          ).join(' ')}`);
          originalInfo.apply(console, args);
        };

        try {
          // Execute the code
          executionResult = eval(codeToExecute);
          
          // Handle promises if the result is a promise
          if (executionResult && typeof executionResult.then === 'function') {
            return new Promise((resolve) => {
              executionResult.then((promiseResult: any) => {
                resolve({
                  success: true,
                  result: promiseResult,
                  stdout: stdout.join('\n'),
                  stderr: stderr.join('\n'),
                  error: null
                });
              }).catch((promiseError: any) => {
                resolve({
                  success: false,
                  result: null,
                  stdout: stdout.join('\n'),
                  stderr: stderr.join('\n'),
                  error: String(promiseError)
                });
              });
            });
          }
          
          return {
            success: true,
            result: executionResult,
            stdout: stdout.join('\n'),
            stderr: stderr.join('\n'),
            error: null
          };
        } catch (error) {
          executionError = String(error);
          return {
            success: false,
            result: null,
            stdout: stdout.join('\n'),
            stderr: stderr.join('\n'),
            error: executionError
          };
        } finally {
          // Restore original console methods
          console.log = originalLog;
          console.error = originalError;
          console.warn = originalWarn;
          console.info = originalInfo;
        }
      }, code);
      
      // Wait for any potential navigation or DOM changes
      try {
        await playwrightPage.waitForLoadState('domcontentloaded', { timeout: 10000 });
      } catch (error) {
        // Ignore timeout errors after execution
      }

      // Format the response
      let content = '';
      if (result.success) {
        content = `✅ JavaScript executed successfully`;
        if (result.result !== null && result.result !== undefined) {
          content += `\n\n**Result:**\n\`\`\`javascript\n${JSON.stringify(result.result, null, 2)}\n\`\`\``;
        }
      } else {
        content = `❌ JavaScript execution failed`;
        if (result.error) {
          content += `\n\n**Error:**\n\`\`\`javascript\n${result.error}\n\`\`\``;
        }
      }

      // Add stdout and stderr if present
      if (result.stdout) {
        content += `\n\n**Console Output:**\n\`\`\`\n${result.stdout}\n\`\`\``;
      }
      
      if (result.stderr) {
        content += `\n\n**Console Errors:**\n\`\`\`\n${result.stderr}\n\`\`\``;
      }

      return {
        success: result.success,
        content: content,
        metadata: { 
          result: result.result,
          stdout: result.stdout,
          stderr: result.stderr,
          error: result.error
        }
      };
    } catch (error) {
      return {
        success: false,
        content: `JavaScript execution failed: ${String(error)}`,
        error: String(error)
      };
    }
  }
}
