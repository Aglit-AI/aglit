import { ToolBody, ToolType } from '@aglit-ai/types';

// Shared types for tool editing interfaces
export type CustomToolType = ToolType;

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

export interface ToolListItem {
  id: string;
  name: string;
  description?: string;
  category: string;
  security?: string;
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
  isDraft?: boolean;
  body?: ToolBody;
}

export type ToolFormErrors = Partial<Record<keyof ToolFormState, string>>;
