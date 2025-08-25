export interface Tool {
  name: string;
  description: string;
  parameters: ToolParameter[];
  category: ToolCategory;
  toPrompt(): string;
  execute(parameters: any, playwrightPage?: any): Promise<ToolResult>;
}

export interface ToolParameter {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  description: string;
  required: boolean;
  default?: any;
}

export interface ToolResult {
  success: boolean;
  content: string;
  error?: string;
  metadata?: any;
}

export enum ToolCategory {
  BROWSER = 'browser',

  WEB_SCRAPING = 'web_scraping',
  JAVASCRIPT = 'javascript',
  FILESYSTEM = 'filesystem'
}

export interface ToolRegistry {
  registerTool(tool: Tool): void;
  getTool(name: string): Tool | undefined;
  getAllTools(): Tool[];
  getToolsByCategory(category: ToolCategory): Tool[];
  toPrompt(): string;
}

export interface ToolService {
  initialize(): Promise<void>;
  cleanup(): Promise<void>;
  getTools(): Tool[];
}
