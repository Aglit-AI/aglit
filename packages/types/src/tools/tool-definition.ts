export type ToolType = 'code' | 'browser';

export interface CodeToolBody {
  kind: 'code';
  filePath: string;
  code?: string;
  language?: string;
  maxTimeout?: number;
  documentation?: string;
  testCases?: any[];
}

export interface BrowserToolBody {
  kind: 'browser';
  workflow: string;
  startUrl?: string;
  replayMode?: string;
  documentation?: string;
  testCases?: any[];
}

export type ToolBody = CodeToolBody | BrowserToolBody;

export interface ToolInterface {
  id: string;
  name: string;
  description?: string;
  category: string;
  security?: string;
  inputSchema?: any;
  outputSchema?: any;
  type: ToolType;
  body: ToolBody;
}
