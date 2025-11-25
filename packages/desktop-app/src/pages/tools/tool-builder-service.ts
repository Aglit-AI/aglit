import type {
  CustomToolType,
  ToolFormErrors,
  ToolFormState,
  ToolListItem,
  ToolMetaInfo,
} from './types';

export interface CustomToolApiModel {
  id: string;
  tool: any;
  testCases: any[];
  createdAt: string;
  updatedAt: string;
  storage?: {
    sessionId?: string;
    relativePath?: string;
  };
}

const sortTools = (a: ToolListItem, b: ToolListItem) => {
  if ((a.isCustom ? 1 : 0) !== (b.isCustom ? 1 : 0)) {
    return b.isCustom ? 1 : -1;
  }
  const aName = (a.name || '').toLowerCase();
  const bName = (b.name || '').toLowerCase();
  return aName.localeCompare(bName);
};

const normalizeCategory = (value: string): string => {
  const key = value.toLowerCase();
  if (key === 'desktop') return 'Desktop';
  if (key === 'terminal') return 'Shell';
  if (key === 'browser') return 'Browser';
  if (key === 'app') return 'App';
  if (key === 'shell') return 'Shell';
  return value;
};

const defaultFormState = (
  type: CustomToolType = 'code',
  category: string = 'App'
): ToolFormState => ({
  id: null,
  name: '',
  description: '',
  category: normalizeCategory(category),
  type,
  language: type === 'code' ? 'bash' : '',
  setup: '',
  codeFilePath: type === 'code' ? 'main.sh' : 'main.actions',
  implementationContent: type === 'code' ? '#!/bin/bash\n\n' : '',
  browserStartUrl: '',
  browserWorkflow: type === 'browser' ? JSON.stringify({ version: 1, actions: [] }, null, 2) : '',
  maxTimeout: '',
  inputSchemaText: '',
  outputSchemaText: '',
  testCasesText: '',
  browserProfileId: '',
  terminalProfileId: '',
});

export interface DraftToolBundle {
  tool: ToolListItem;
  form: ToolFormState;
  meta: ToolMetaInfo;
}

const generateLocalToolId = () => {
  const random =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replace(/-/g, '')
      : Math.random().toString(16).slice(2);
  return `local_${random}`;
};

const createDraftTool = (
  type: CustomToolType = 'code',
  category: string = 'App'
): DraftToolBundle => {
  const draftId = generateLocalToolId();
  const createdAt = new Date().toISOString();
  const normalizedCategory = normalizeCategory(category);
  const form = defaultFormState(type, normalizedCategory);

  const metadata: Record<string, any> = {
    createdAt,
    updatedAt: createdAt,
    type,
    language: type === 'code' ? 'bash' : undefined,
    setup: '',
    entryPoint: type === 'code' ? 'main.sh' : 'main.actions',
  };

  const tool: ToolListItem = {
    id: draftId,
    name: 'Untitled Tool',
    description: '',
    categories: [normalizedCategory],
    type,
    integrationInstructions: '',
    testCases: [],
    metadata,
    isCustom: true,
    isDraft: true,
    body:
      type === 'code'
        ? { kind: 'code', filePath: '', language: 'bash' }
        : { kind: 'browser', workflow: '', documentation: '' },
  };

  const meta: ToolMetaInfo = {
    createdAt,
    updatedAt: createdAt,
    codeFilePath: undefined,
    metadata,
  };

  return { tool, form, meta };
};

const normalizeToolType = (type?: string | null): CustomToolType => {
  if (!type) return 'code';
  const normalized = type.toLowerCase();
  if (normalized === 'browser' || normalized === 'actions') {
    return 'browser';
  }
  return 'code';
};

const mapCustomTool = (entry: CustomToolApiModel): ToolListItem => {
  const { tool, createdAt, updatedAt, testCases } = entry;
  const type = normalizeToolType(tool.type);
  const body = tool.body || {};
  const isCode = type === 'code' && body && (body as any).kind === 'code';
  const isBrowser = type === 'browser' && body && (body as any).kind === 'browser';

  const createdAtValue = createdAt || new Date().toISOString();
  const updatedAtValue = updatedAt || createdAtValue;

  const metadata: Record<string, any> = {
    createdAt: createdAtValue,
    updatedAt: updatedAtValue,
    type,
    originalName: tool.name,
  };

  const security =
    tool &&
    typeof tool === 'object' &&
    (tool as any).security &&
    typeof (tool as any).security === 'object'
      ? { ...(tool as any).security }
      : undefined;

  if (security?.browserProfileId) {
    metadata.browserProfileId = security.browserProfileId;
  }

  if (security?.terminalProfileId) {
    metadata.terminalProfileId = security.terminalProfileId;
  }

  if (entry.storage?.sessionId) {
    metadata.sessionId = entry.storage.sessionId;
  }

  if (entry.storage?.relativePath) {
    metadata.storagePath = entry.storage.relativePath;
  }

  let codeFilePath: string | undefined;

  if (isCode) {
    codeFilePath = (body as any).filePath || metadata.entryPoint;
    metadata.language = (body as any).language;
    metadata.maxTimeout = (body as any).maxTimeout;
    metadata.entryPoint = codeFilePath || 'main.sh';
    if (!codeFilePath) {
      codeFilePath = 'main.sh';
    }
  }

  if (isBrowser) {
    metadata.browserStartUrl = (body as any).startUrl;
    metadata.replayMode = (body as any).replayMode;
    metadata.entryPoint = metadata.entryPoint || 'main.actions';
    if (!codeFilePath) {
      codeFilePath = metadata.entryPoint;
    }
  }

  if (!codeFilePath) {
    codeFilePath = type === 'browser' ? 'main.actions' : 'main.sh';
  }

  if ((body as any).documentation) {
    metadata.setup = (body as any).documentation;
  }

  const providerId =
    typeof tool.providerId === 'string' && tool.providerId.trim().length > 0
      ? tool.providerId.trim()
      : 'local';
  const rawDisplayName = tool.displayName || tool.name || 'Untitled Tool';
  const displayName = rawDisplayName.startsWith(`${providerId}:`)
    ? rawDisplayName.slice(providerId.length + 1)
    : rawDisplayName;
  const derivedName = `${providerId}:${displayName}`;

  const normalizedCategories =
    Array.isArray(tool.categories) && tool.categories.length > 0
      ? tool.categories.map((category: string) => normalizeCategory(category))
      : ['App'];

  const normalizedCategoriesLower = normalizedCategories.map((category: string) =>
    category.toLowerCase()
  );

  const resolveProviderName = (): string => {
    if (typeof tool.providerName === 'string' && tool.providerName.trim()) {
      return tool.providerName.trim().toLowerCase();
    }
    if (isBrowser || normalizedCategoriesLower.includes('browser')) {
      return 'browser';
    }
    if (
      normalizedCategoriesLower.includes('shell') ||
      normalizedCategoriesLower.includes('terminal')
    ) {
      return 'shell';
    }
    if (
      normalizedCategoriesLower.includes('app') ||
      normalizedCategoriesLower.includes('desktop')
    ) {
      return 'app';
    }
    if (isCode) {
      return 'shell';
    }
    return 'app';
  };

  const providerType = 'local';
  const providerName = resolveProviderName();

  const listItem: ToolListItem = {
    id: entry.id,
    name: derivedName,
    displayName,
    description: tool.description,
    shortDescription: tool.description || 'Custom tool',
    categories: normalizedCategories,
    providerId,
    providerType,
    providerName,
    inputSchema: tool.inputSchema,
    outputSchema: tool.outputSchema,
    type,
    body: tool.body,
    codeFilePath,
    integrationInstructions: (body as any).documentation,
    testCases,
    metadata,
    isCustom: true,
    security,
  };

  return listItem;
};

const mapBuiltinTool = (tool: any): ToolListItem => {
  const providerType = (() => {
    if (typeof tool.providerType === 'string' && tool.providerType.length > 0) {
      return tool.providerType;
    }
    const idSegments = typeof tool.id === 'string' ? tool.id.split('_') : [];
    if (idSegments.length >= 1) {
      return idSegments[0];
    }
    return 'unknown';
  })();

  const providerName = (() => {
    if (typeof tool.providerName === 'string' && tool.providerName.length > 0) {
      return tool.providerName;
    }
    const idSegments = typeof tool.id === 'string' ? tool.id.split('_') : [];
    if (idSegments.length >= 2) {
      return idSegments[1];
    }
    if (typeof tool.providerId === 'string') {
      return tool.providerId;
    }
    return 'unknown';
  })();

  return {
    id: tool.id,
    displayName: tool.displayName || tool.name,
    name: `${tool.providerId || 'system'}:${tool.displayName || tool.name}`,
    description: tool.description,
    shortDescription: tool.shortDescription || tool.description || 'Tool description',
    categories:
      Array.isArray(tool.categories) && tool.categories.length > 0
        ? tool.categories.map((category: string) => normalizeCategory(category))
        : ['system'],
    providerId: tool.providerId,
    providerType,
    providerName,
    requiresAuth: tool.requiresAuth,
    inputSchema: tool.inputSchema,
    outputSchema: tool.outputSchema,
    type: 'code',
    isCustom: false,
    metadata: {
      ...(tool.metadata ?? {}),
      originalName: tool.name,
    },
  };
};

const toolToFormState = (tool: ToolListItem): { form: ToolFormState; meta: ToolMetaInfo } => {
  const body: any = tool.body || {};
  const form: ToolFormState = {
    id: tool.isDraft ? null : tool.id,
    name: tool.displayName || tool.name || '',
    description: tool.description || '',
    category: normalizeCategory(tool.categories?.[0] || 'App'),
    type: normalizeToolType(tool.type),
    language: body.language || (tool.type === 'code' ? 'bash' : ''),
    setup: (body.documentation as string) || '',
    codeFilePath:
      (body.filePath as string) ||
      tool.codeFilePath ||
      (tool.type === 'browser' ? 'main.actions' : 'main.sh'),
    implementationContent: tool.type === 'code' ? '#!/bin/bash\n\n' : '',
    browserStartUrl: body.startUrl || '',
    browserWorkflow: body.workflow || '',
    maxTimeout:
      typeof body.maxTimeout === 'number' && !Number.isNaN(body.maxTimeout)
        ? String(body.maxTimeout)
        : '',
    inputSchemaText: tool.inputSchema ? JSON.stringify(tool.inputSchema, null, 2) : '',
    outputSchemaText: tool.outputSchema ? JSON.stringify(tool.outputSchema, null, 2) : '',
    testCasesText:
      tool.testCases && tool.testCases.length > 0 ? JSON.stringify(tool.testCases, null, 2) : '',
    browserProfileId:
      typeof (tool.security as any)?.browserProfileId === 'string'
        ? (tool.security as any).browserProfileId
        : '',
    terminalProfileId:
      typeof (tool.security as any)?.terminalProfileId === 'string'
        ? (tool.security as any).terminalProfileId
        : '',
  };

  const meta: ToolMetaInfo = {
    createdAt: tool.metadata?.createdAt,
    updatedAt: tool.metadata?.updatedAt,
    codeFilePath: tool.codeFilePath,
    metadata: tool.metadata,
  };

  return { form, meta };
};

export interface ValidationResult {
  errors: ToolFormErrors;
  inputSchema?: any;
  outputSchema?: any;
  testCases?: any[];
  maxTimeout?: number;
}

const validateFormState = (form: ToolFormState): ValidationResult => {
  const errors: ToolFormErrors = {};

  if (!form.name.trim()) errors.name = 'Name is required';
  if (!form.description.trim()) errors.description = 'Description is required';
  if (!form.category.trim()) errors.category = 'Category is required';
  if (!form.setup.trim()) errors.setup = 'Setup instructions are required';

  if (form.type === 'code') {
    if (!form.codeFilePath.trim()) {
      errors.codeFilePath = 'Enter the relative file path inside the tool directory';
    }
    if (!form.implementationContent.trim()) {
      errors.implementationContent = 'Provide the shell script contents';
    }
  }

  if (form.type === 'browser' && !form.browserWorkflow.trim()) {
    errors.browserWorkflow = 'Describe the browser workflow for this tool';
  }

  const trimmedTimeout = form.maxTimeout.trim();
  let maxTimeout: number | undefined;
  if (trimmedTimeout) {
    const parsedTimeout = Number(trimmedTimeout);
    if (Number.isNaN(parsedTimeout)) {
      errors.maxTimeout = 'Max timeout must be a number';
    } else {
      maxTimeout = parsedTimeout;
    }
  }

  let inputSchema: any | undefined;
  if (form.inputSchemaText.trim()) {
    try {
      inputSchema = JSON.parse(form.inputSchemaText);
    } catch (error) {
      errors.inputSchemaText = 'Input schema must be valid JSON';
    }
  }

  let outputSchema: any | undefined;
  if (form.outputSchemaText.trim()) {
    try {
      outputSchema = JSON.parse(form.outputSchemaText);
    } catch (error) {
      errors.outputSchemaText = 'Output schema must be valid JSON';
    }
  }

  let testCases: any[] | undefined;
  if (form.testCasesText.trim()) {
    try {
      const parsed = JSON.parse(form.testCasesText);
      if (!Array.isArray(parsed)) {
        errors.testCasesText = 'Test cases must be provided as an array';
      } else {
        testCases = parsed;
      }
    } catch (error) {
      errors.testCasesText = 'Test cases must be valid JSON';
    }
  }

  return { errors, inputSchema, outputSchema, testCases, maxTimeout };
};

const extractTestPayload = (form: ToolFormState) => {
  if (!form.testCasesText.trim()) return {};
  try {
    const parsed = JSON.parse(form.testCasesText);
    if (Array.isArray(parsed) && parsed.length > 0) {
      const firstCase = parsed[0];
      if (firstCase && typeof firstCase === 'object' && firstCase.input) {
        return firstCase.input;
      }
    }
  } catch (error) {
    // ignore; validation handles this case
  }
  return {};
};

export const ToolBuilderService = {
  sortTools,
  defaultFormState,
  createDraftTool,
  mapCustomTool,
  mapBuiltinTool,
  toolToFormState,
  validateFormState,
  extractTestPayload,
};
