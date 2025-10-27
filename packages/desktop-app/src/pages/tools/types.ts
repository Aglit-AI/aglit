// Shared types for tool editing interfaces
export type CustomToolType = 'bash' | 'node' | 'python' | 'browser' | 'api' | 'code';

export interface ToolFormState {
  id: string | null;
  name: string;
  description: string;
  category: string;
  type: CustomToolType;
  language: string;
  setup: string;
  codeFilePath: string;
  implementationContent: string;
  browserStartUrl: string;
  browserWorkflow: string;
  maxTimeout: string;
  inputSchemaText: string;
  outputSchemaText: string;
  testCasesText: string;
  browserProfileId: string;
  terminalProfileId: string;
}

export interface ToolMetaInfo {
  createdAt?: string;
  updatedAt?: string;
  codeFilePath?: string;
  metadata?: Record<string, any>;
}

export interface ToolListItem {
  id: string;
  displayName?: string;
  name: string;
  description?: string;
  shortDescription?: string;
  categories?: string[];
  providerId?: string;
  providerType?: string;
  providerName?: string;
  requiresAuth?: boolean;
  inputSchema?: any;
  outputSchema?: any;
  type?: CustomToolType;
  codeFilePath?: string;
  integrationInstructions?: string;
  testCases?: any[];
  metadata?: any;
  body?: any;
  isCustom?: boolean;
  isDraft?: boolean;
  security?: string | Record<string, unknown>;
  isDefault?: boolean;
  tags?: string[];
  desktopAppleBundleId?: string;
}

export type ToolFormErrors = Partial<Record<keyof ToolFormState, string>>;
