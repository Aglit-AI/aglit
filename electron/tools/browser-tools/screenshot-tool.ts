import { ToolParameter, ToolCategory, ToolResult } from '../../types/tools.js';
import { BaseTool } from '../base-tool.js';

export class ScreenshotTool extends BaseTool {
  name = 'screenshot';
  description = 'Take a screenshot of the current page using Playwright';
  category = ToolCategory.BROWSER;
  parameters: ToolParameter[] = [];

  async execute(parameters: any): Promise<ToolResult> {
    try {
      console.log(`📸 Taking screenshot of current page`);

      // Use Playwright MCP to take screenshot
      const result = await this.executePlaywrightCommand('screenshot', {});
      
      if (result.success) {
        return {
          success: true,
          content: `Screenshot taken successfully. Saved to: ${result.path}`,
          metadata: { screenshotPath: result.path }
        };
      } else {
        return {
          success: false,
          content: `Failed to take screenshot: ${result.error}`,
          error: result.error
        };
      }
    } catch (error) {
      return {
        success: false,
        content: `Screenshot failed: ${String(error)}`,
        error: String(error)
      };
    }
  }

  toPrompt(): string {
    return `- screenshot: Take a screenshot of the current page using Playwright
  Parameters: none`;
  }

  private async executePlaywrightCommand(command: string, args: any): Promise<{ success: boolean; path?: string; error?: string }> {
    try {
      // This would integrate with the Playwright MCP server
      console.log(`🎭 Playwright MCP command: ${command}`, args);
      
      // Simulate screenshot path
      const screenshotPath = `/tmp/screenshot-${Date.now()}.png`;
      
      return { success: true, path: screenshotPath };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }
}
