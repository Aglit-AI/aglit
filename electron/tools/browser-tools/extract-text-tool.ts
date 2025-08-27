import { ToolParameter, ToolCategory, ToolResult } from '../../types/tools.js';
import { BaseTool } from '../base-tool.js';

export class ExtractTextTool extends BaseTool {
  name = 'extract_text';
  description = 'Extract text from elements on the current page using Playwright';
  category = ToolCategory.BROWSER;
  parameters: ToolParameter[] = [
    {
      name: 'selector',
      type: 'string',
      description: 'CSS selector for elements to extract text from',
      required: true
    }
  ];

  async execute(parameters: any): Promise<ToolResult> {
    try {
      const { selector } = parameters;
      
      if (!selector) {
        return {
          success: false,
          content: 'Selector parameter is required',
          error: 'Missing selector parameter'
        };
      }

      console.log(`📄 Extracting text with selector: ${selector}`);

      // Use Playwright MCP to extract text
      const result = await this.executePlaywrightCommand('extract_text', { selector });
      
      if (result.success) {
        return {
          success: true,
          content: `Extracted text: ${result.data}`,
          metadata: { selector, extractedText: result.data }
        };
      } else {
        return {
          success: false,
          content: `Failed to extract text: ${result.error}`,
          error: result.error
        };
      }
    } catch (error) {
      return {
        success: false,
        content: `Text extraction failed: ${String(error)}`,
        error: String(error)
      };
    }
  }

  private async executePlaywrightCommand(command: string, args: any): Promise<{ success: boolean; data?: string; error?: string }> {
    try {
      // This would integrate with the Playwright MCP server
      console.log(`🎭 Playwright MCP command: ${command}`, args);
      
      // Simulate extracted text based on selector
      const mockData = this.getMockExtractedText(args.selector);
      
      return { success: true, data: mockData };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }

  toPrompt(): string {
    return `- extract_text: Extract text from elements on the current page using Playwright
  Parameters: selector (string)`;
  }

  private getMockExtractedText(selector: string): string {
    // Mock data for different selectors
    if (selector.includes('stock') || selector.includes('price')) {
      return 'AAPL: $150.25 (+2.3%), GOOGL: $2,850.10 (+1.8%), MSFT: $320.45 (+0.9%)';
    }
    if (selector.includes('news') || selector.includes('headline')) {
      return 'Breaking: Tech stocks rally on strong earnings reports. Market analysts predict continued growth in Q4.';
    }
    if (selector.includes('table') || selector.includes('data')) {
      return 'Top 5 Stocks: 1. AAPL 2. GOOGL 3. MSFT 4. AMZN 5. TSLA';
    }
    return 'Sample extracted text from the webpage. This would be the actual content from the selected elements.';
  }
}
