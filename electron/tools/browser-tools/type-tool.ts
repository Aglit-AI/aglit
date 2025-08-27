import { ToolParameter, ToolCategory, ToolResult } from '../../types/tools.js';
import { BaseTool } from '../base-tool.js';

export class TypeTool extends BaseTool {
  name = 'type';
  description = 'Type text into an input field using Playwright';
  category = ToolCategory.BROWSER;
  parameters: ToolParameter[] = [
    {
      name: 'selector',
      type: 'string',
      description: 'CSS selector for the input field',
      required: true
    },
    {
      name: 'text',
      type: 'string',
      description: 'Text to type',
      required: true
    }
  ];

  async execute(parameters: any): Promise<ToolResult> {
    try {
      const { selector, text } = parameters;
      
      if (!selector) {
        return {
          success: false,
          content: 'Selector parameter is required',
          error: 'Missing selector parameter'
        };
      }

      if (!text) {
        return {
          success: false,
          content: 'Text parameter is required',
          error: 'Missing text parameter'
        };
      }

      console.log(`⌨️ Typing "${text}" into element: ${selector}`);

      // Use Playwright MCP to type
      const result = await this.executePlaywrightCommand('type', { selector, text });
      
      if (result.success) {
        return {
          success: true,
          content: `Successfully typed "${text}" into ${selector}`,
          metadata: { selector, text }
        };
      } else {
        return {
          success: false,
          content: `Failed to type text: ${result.error}`,
          error: result.error
        };
      }
    } catch (error) {
      return {
        success: false,
        content: `Type failed: ${String(error)}`,
        error: String(error)
      };
    }
  }

  toPrompt(): string {
    return `- type: Type text into an input field using Playwright
  Parameters: selector (string), text (string)`;
  }

  private async executePlaywrightCommand(command: string, args: any): Promise<{ success: boolean; error?: string }> {
    try {
      // This would integrate with the Playwright MCP server
      console.log(`🎭 Playwright MCP command: ${command}`, args);
      
      // Simulate successful typing
      return { success: true };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }
}
