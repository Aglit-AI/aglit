import { Tool, ToolParameter, ToolCategory, ToolResult } from '../types/tools.js';

export abstract class BaseTool implements Tool {
  abstract name: string;
  abstract description: string;
  abstract category: ToolCategory;
  abstract parameters: ToolParameter[];
  abstract toPrompt(): string;
  abstract execute(parameters: any, playwrightPage?: any): Promise<ToolResult>;
}




