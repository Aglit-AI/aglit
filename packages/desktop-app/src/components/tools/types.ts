// Shared types for tool editing interfaces
export type CustomToolType = 'code' | 'browser';

export interface ToolFormState {
  id: string | null;
  name: string;
  description: string;
  category: string;
  type: CustomToolType;
  language: string;
  security: string;
  setup: string;
  code: string;
  browserStartUrl: string;
  browserWorkflow: string;
  maxTimeout: string;
  inputSchemaText: string;
  outputSchemaText: string;
  testCasesText: string;
}

export interface ToolMetaInfo {
  createdAt?: string;
  updatedAt?: string;
  codeFilePath?: string;
  metadata?: Record<string, any>;
}

export interface AllToolShape {
  id: string;
  name: string;
  description?: string;
  category: string;
  providerId?: string;
  requiresAuth?: boolean;
  inputSchema?: any;
  outputSchema?: any;
  type?: CustomToolType;
  toolCode?: string;
  codeFilePath?: string;
  integrationInstructions?: string;
  testCases?: any[];
  metadata?: any;
  isCustom?: boolean;
}

export interface ToolListItemShape extends AllToolShape {
  isDraft?: boolean;
  integrationInstructions?: string;
  testCases?: any[];
}
