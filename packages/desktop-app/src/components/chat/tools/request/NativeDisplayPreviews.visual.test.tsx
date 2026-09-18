import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';

import {
  ToolExecutionRecord,
  createToolPresentation,
  getAllToolIds,
  getToolSchema,
} from '@aglit-ai/types';
import { describe, expect, it, jest } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { ToolDetailDialog } from '../../ToolDetailDialog';
import { resolveToolAppIcon } from '../../shared/toolPresentationModel';

jest.mock('react', () => jest.requireActual('../../../../../../../node_modules/react'));
jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      if (!values) return key;
      return `${key} ${Object.values(values).join(' ')}`;
    },
  }),
}));

jest.mock('@/components/shared/SecureMedia', () => ({
  resolveSessionAssetSrc: (candidates: Array<string | undefined>) =>
    candidates.find((candidate): candidate is string => typeof candidate === 'string') ?? null,
}));
jest.mock('highlight.js/styles/github-dark.css', () => ({}));
jest.mock('three/addons/controls/OrbitControls.js', () => ({
  OrbitControls: class OrbitControls {},
}));
jest.mock('three/addons/loaders/FBXLoader.js', () => ({
  FBXLoader: class FBXLoader {},
}));
jest.mock('three/addons/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class GLTFLoader {},
}));
jest.mock('three/addons/loaders/STLLoader.js', () => ({
  STLLoader: class STLLoader {},
}));
jest.mock('../../live-stream/ToolLiveStreamPreview', () => ({
  ToolLiveStreamPreview: () => <div data-testid="mock-tool-live-stream-preview" />,
}));

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const toOptionalString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const buildWebsiteFaviconUrl = (website: string): string => {
  return `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(website)}`;
};

const describeIconSource = (execution: ToolExecutionRecord): string => {
  const presentation = toRecord(execution.presentation);
  const presentationIcon = toOptionalString(presentation?.appIcon);
  if (presentationIcon) {
    return 'presentation.appIcon';
  }
  const resolvedToolId =
    toOptionalString(presentation?.resolvedToolId) ??
    toOptionalString(toRecord(execution.metadata)?.resolvedToolId) ??
    execution.toolName;
  const schemaIcon = toOptionalString(
    (getToolSchema(resolvedToolId) as Record<string, unknown> | undefined)?.appIcon
  );
  if (schemaIcon) {
    return 'tool-schema.appIcon';
  }
  const derivedIcon = resolveToolAppIcon(execution);
  if (derivedIcon) {
    return 'derived';
  }
  return 'none';
};

const resolveIconAudit = (
  execution: ToolExecutionRecord
): { icon: string | null; source: string; resolvedToolId: string } => {
  const presentation = toRecord(execution.presentation);
  const resolvedToolId =
    toOptionalString(presentation?.resolvedToolId) ??
    toOptionalString(toRecord(execution.metadata)?.resolvedToolId) ??
    execution.toolName;
  return {
    icon: resolveToolAppIcon(execution),
    source: describeIconSource(execution),
    resolvedToolId,
  };
};

const formatIconPreviewValue = (value: string | null): string => {
  if (!value) {
    return 'none';
  }
  if (value.startsWith('data:image/')) {
    return value.length > 120 ? `${value.slice(0, 120)}...` : value;
  }
  return value;
};

const getSchemaType = (schema: Record<string, unknown>): string | null => {
  const schemaType = schema.type;
  if (typeof schemaType === 'string') {
    return schemaType;
  }
  if (Array.isArray(schemaType)) {
    const firstString = schemaType.find((entry): entry is string => typeof entry === 'string');
    return firstString ?? null;
  }
  return null;
};

const resolveSchemaVariant = (schema: Record<string, unknown>): Record<string, unknown> => {
  const variants = [schema.oneOf, schema.anyOf, schema.allOf];
  for (const candidate of variants) {
    if (!Array.isArray(candidate) || candidate.length === 0) {
      continue;
    }
    const first = toRecord(candidate[0]);
    if (first) {
      return first;
    }
  }
  return schema;
};

const getSampleForFieldName = (fieldName: string): unknown | undefined => {
  const key = fieldName.trim().toLowerCase();
  if (!key) {
    return undefined;
  }
  if (key === 'menupath' || key === 'menu_path') {
    return ['File', 'Open'];
  }
  if (key === 'paths') {
    return [
      '/Users/allen/Projects/aglit-ai/tmp/dummy-file.txt',
      '/Users/allen/Projects/aglit-ai/tmp/dummy-file-2.txt',
    ];
  }
  if (
    key === 'file_path' ||
    key.endsWith('_file_path') ||
    key === 'source_path' ||
    key === 'target_path' ||
    key === 'output_path' ||
    key === 'input_path' ||
    key === 'path'
  ) {
    return '/Users/allen/Projects/aglit-ai/tmp/dummy-file.txt';
  }
  if (
    key === 'directory_path' ||
    key === 'folder_path' ||
    key === 'dir' ||
    key.endsWith('_directory') ||
    key.endsWith('_folder')
  ) {
    return '/Users/allen/Projects/aglit-ai/tmp';
  }
  if (key.endsWith('_url') || key === 'url' || key === 'website') {
    return 'https://example.com';
  }
  if (key === 'query' || key.endsWith('_query')) {
    return 'example query';
  }
  if (key === 'prompt' || key.endsWith('_prompt')) {
    return 'Generate a short sample output.';
  }
  if (key === 'message' || key === 'message_text') {
    return 'Hello from the visual preview sample.';
  }
  if (key === 'content' || key === 'text') {
    return 'Sample content for preview.';
  }
  if (key === 'agent_id') {
    return 'root-agent';
  }
  if (key === 'session_id') {
    return 'session-sample';
  }
  if (key === 'tool_id') {
    return 'p1_file';
  }
  if (key === 'x_aglit_tool_name' || key === 'tool_name') {
    return 'custom_web_chatgpt';
  }
  if (key === 'line_range_start') {
    return 1;
  }
  if (key === 'line_range_end') {
    return 40;
  }
  if (key === 'limit') {
    return 10;
  }
  if (key === 'offset') {
    return 0;
  }
  if (key === 'payload') {
    return {
      action: 'send_message',
      message: 'Hello from the visual preview sample.',
    };
  }
  return undefined;
};

const shouldAutofillOptionalField = (fieldName: string): boolean => {
  const key = fieldName.trim().toLowerCase();
  if (!key) {
    return false;
  }
  return (
    key.includes('path') ||
    key.includes('url') ||
    key.includes('query') ||
    key.includes('prompt') ||
    key.includes('message') ||
    key.includes('content') ||
    key.includes('text') ||
    key.includes('agent') ||
    key.includes('session') ||
    key.includes('tool')
  );
};

const buildSampleValue = (schemaInput: unknown, depth = 0, fieldName?: string): unknown => {
  if (depth > 6) {
    return null;
  }
  const schema = toRecord(schemaInput);
  if (!schema) {
    return null;
  }
  const resolvedSchema = resolveSchemaVariant(schema);
  if (Object.prototype.hasOwnProperty.call(resolvedSchema, 'const')) {
    return resolvedSchema.const;
  }
  if (Array.isArray(resolvedSchema.enum) && resolvedSchema.enum.length > 0) {
    return resolvedSchema.enum[0];
  }
  if (Array.isArray(resolvedSchema.examples) && resolvedSchema.examples.length > 0) {
    return resolvedSchema.examples[0];
  }

  const schemaType = getSchemaType(resolvedSchema);
  if (schemaType === 'string') {
    const sampleFromFieldName = fieldName ? getSampleForFieldName(fieldName) : undefined;
    if (sampleFromFieldName !== undefined) {
      return sampleFromFieldName;
    }
    const format = resolvedSchema.format;
    if (format === 'uri' || format === 'url' || format === 'uri-reference') {
      return 'https://example.com';
    }
    if (format === 'date-time') {
      return '2026-03-14T19:00:00.000Z';
    }
    if (format === 'date') {
      return '2026-03-14';
    }
    return 'example';
  }
  if (schemaType === 'integer') {
    const minimum = resolvedSchema.minimum;
    return typeof minimum === 'number' ? Math.ceil(minimum) : 1;
  }
  if (schemaType === 'number') {
    const minimum = resolvedSchema.minimum;
    return typeof minimum === 'number' ? minimum : 1;
  }
  if (schemaType === 'boolean') {
    return false;
  }
  if (schemaType === 'array') {
    const itemSchema = resolvedSchema.items;
    const itemValue = buildSampleValue(itemSchema, depth + 1, fieldName);
    return itemValue === null ? [] : [itemValue];
  }
  if (schemaType === 'object' || resolvedSchema.properties) {
    const properties = toRecord(resolvedSchema.properties) ?? {};
    const required = Array.isArray(resolvedSchema.required)
      ? resolvedSchema.required.filter((entry): entry is string => typeof entry === 'string')
      : [];
    const output: Record<string, unknown> = {};

    for (const key of required) {
      const propertySchema = properties[key];
      const sample = buildSampleValue(propertySchema, depth + 1, key);
      if (sample !== null) {
        output[key] = sample;
      }
    }

    if (!Object.prototype.hasOwnProperty.call(output, 'action') && properties.action) {
      const actionValue = buildSampleValue(properties.action, depth + 1);
      if (typeof actionValue === 'string' && actionValue.trim().length > 0) {
        output.action = actionValue;
      }
    }
    // Fill selected optional fields so action cards look realistic.
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (Object.prototype.hasOwnProperty.call(output, key)) {
        continue;
      }
      if (!shouldAutofillOptionalField(key)) {
        continue;
      }
      const sample = buildSampleValue(propertySchema, depth + 1, key);
      if (sample !== null) {
        output[key] = sample;
      }
    }
    if (
      !Object.prototype.hasOwnProperty.call(output, 'x_aglit_ai_tool_reason') &&
      properties.x_aglit_ai_tool_reason
    ) {
      output.x_aglit_ai_tool_reason = 'Visual dialog preview';
    }
    if (
      !Object.prototype.hasOwnProperty.call(output, 'x_aglit_tool_name') &&
      properties.x_aglit_tool_name
    ) {
      output.x_aglit_tool_name = 'custom_web_chatgpt';
    }
    if (!Object.prototype.hasOwnProperty.call(output, 'payload') && properties.payload) {
      output.payload = {
        action: 'send_message',
        message: 'Show this outgoing message in the preview',
      };
    }
    return output;
  }
  return null;
};

const truncatePreviewValue = (value: unknown, depth = 0): unknown => {
  if (depth > 5) {
    return '[truncated]';
  }
  if (typeof value === 'string') {
    const MAX_TEXT_LENGTH = 400;
    return value.length > MAX_TEXT_LENGTH ? `${value.slice(0, MAX_TEXT_LENGTH)}...` : value;
  }
  if (Array.isArray(value)) {
    const MAX_ITEMS = 4;
    const items = value.slice(0, MAX_ITEMS).map(entry => truncatePreviewValue(entry, depth + 1));
    if (value.length > MAX_ITEMS) {
      items.push(`[${value.length - MAX_ITEMS} more item(s)]`);
    }
    return items;
  }
  const record = toRecord(value);
  if (!record) {
    return value;
  }
  const MAX_KEYS = 20;
  const output: Record<string, unknown> = {};
  const entries = Object.entries(record);
  for (const [key, nestedValue] of entries.slice(0, MAX_KEYS)) {
    output[key] = truncatePreviewValue(nestedValue, depth + 1);
  }
  if (entries.length > MAX_KEYS) {
    output.__truncatedKeys = entries.length - MAX_KEYS;
  }
  return output;
};

type ActionSchemaEntry = {
  action: string | null;
  schema: Record<string, unknown> | null;
  variantLabel?: string;
};

const extractActionValuesFromSchema = (schemaInput: unknown): string[] => {
  const schema = toRecord(schemaInput);
  if (!schema) {
    return [];
  }
  const actionSchema = toRecord(toRecord(schema.properties)?.action);
  if (!actionSchema) {
    return [];
  }
  const values = new Set<string>();
  const constValue = toOptionalString(actionSchema.const);
  if (constValue) {
    values.add(constValue);
  }
  if (Array.isArray(actionSchema.enum)) {
    for (const value of actionSchema.enum) {
      const normalized = toOptionalString(value);
      if (normalized) {
        values.add(normalized);
      }
    }
  }
  return Array.from(values.values());
};

const extractActionSchemaEntries = (toolId: string): ActionSchemaEntry[] => {
  const inputSchema = toRecord(getToolSchema(toolId)?.inputSchema);
  if (!inputSchema) {
    return [{ action: null, schema: null }];
  }

  const entries: ActionSchemaEntry[] = [];
  const rootActions = extractActionValuesFromSchema(inputSchema);
  const compositeVariants = [
    ['oneOf', inputSchema.oneOf],
    ['anyOf', inputSchema.anyOf],
    ['allOf', inputSchema.allOf],
  ] as const;

  let foundVariantActions = false;
  for (const [variantName, candidate] of compositeVariants) {
    if (!Array.isArray(candidate)) {
      continue;
    }
    candidate.forEach((entry, index) => {
      const schema = toRecord(entry);
      if (!schema) {
        return;
      }
      const actions = extractActionValuesFromSchema(schema);
      if (actions.length > 0) {
        foundVariantActions = true;
        for (const action of actions) {
          entries.push({
            action,
            schema,
            variantLabel: `${variantName}[${index}]`,
          });
        }
      }
    });
  }

  if (!foundVariantActions) {
    if (rootActions.length > 0) {
      for (const action of rootActions) {
        entries.push({
          action,
          schema: inputSchema,
          variantLabel: 'root',
        });
      }
    } else {
      entries.push({
        action: null,
        schema: inputSchema,
        variantLabel: 'root',
      });
    }
  }

  const deduped = new Map<string, ActionSchemaEntry>();
  for (const entry of entries) {
    const schemaProperties = toRecord(entry.schema?.properties);
    const toolDiscriminatorField = toRecord(schemaProperties?.tool);
    const discriminator = toOptionalString(toolDiscriminatorField?.const) ?? '';
    const key = `${entry.action ?? '__none__'}|${discriminator}`;
    if (!deduped.has(key)) {
      deduped.set(key, entry);
    }
  }
  return Array.from(deduped.values());
};

const applyTopLevelFieldSamples = (args: Record<string, unknown>): void => {
  for (const key of Object.keys(args)) {
    const override = getSampleForFieldName(key);
    if (override === undefined) {
      continue;
    }
    args[key] = override;
  }
};

const buildSampleArguments = (
  toolId: string,
  actionEntry: ActionSchemaEntry
): Record<string, unknown> => {
  const normalizedAction = actionEntry.action?.trim().toLowerCase() ?? null;
  if (toolId === 'p1_custom') {
    if (normalizedAction === 'describe') {
      return {
        action: 'describe',
        limit: 10,
        offset: 0,
        x_aglit_ai_tool_reason: 'Visual dialog preview',
      };
    }
    if (normalizedAction === 'get_schema') {
      return {
        action: 'get_schema',
        x_aglit_tool_name: 'custom_web_chatgpt',
        x_aglit_ai_tool_reason: 'Visual dialog preview',
      };
    }
    return {
      action: 'invoke',
      x_aglit_tool_name: 'custom_web_chatgpt',
      payload: {
        action: 'send_message',
        message: 'Show this outgoing message in the preview',
      },
      x_aglit_ai_tool_reason: 'Visual dialog preview',
    };
  }

  const schema = actionEntry.schema ?? toRecord(getToolSchema(toolId)?.inputSchema);
  const sample = buildSampleValue(schema, 0);
  const args = toRecord(sample) ?? {};
  if (actionEntry.action) {
    args.action = actionEntry.action;
  }
  applyTopLevelFieldSamples(args);
  if (args.action === 'execute_tools' && !Array.isArray(args.tools)) {
    args.tools = [
      {
        toolName: 'p1_browser',
        parameters: {
          action: 'navigate',
          url: 'https://example.com',
        },
      },
      {
        toolName: 'p1_file',
        parameters: {
          action: 'view',
          file_path: '/Users/allen/Projects/aglit-ai/tmp/dummy-file.txt',
        },
      },
    ];
  }
  if (!args.x_aglit_ai_tool_reason) {
    args.x_aglit_ai_tool_reason = 'Visual dialog preview';
  }
  return args;
};

const buildSampleResult = (
  toolId: string,
  actionEntry: ActionSchemaEntry
): Record<string, unknown> => {
  if (toolId === 'p1_custom') {
    const customAction = actionEntry.action?.trim().toLowerCase();
    if (customAction === 'describe') {
      return {
        action: 'describe',
        success: true,
        tools: [
          {
            id: 'custom_web_chatgpt',
            name: 'custom_web_chatgpt',
            description: 'Sample custom tool entry',
            actions: ['send_message', 'get_history', 'get_schema'],
          },
        ],
        totalCount: 1,
        limit: 10,
        offset: 0,
        hasMore: false,
      };
    }
    if (customAction === 'get_schema') {
      return {
        action: 'get_schema',
        success: true,
        x_aglit_tool_name: 'custom_web_chatgpt',
        schema: {
          type: 'object',
          properties: {
            action: { type: 'string' },
            message: { type: 'string' },
          },
        },
      };
    }
    return {
      action: 'invoke',
      success: true,
      x_aglit_tool_name: 'custom_web_chatgpt',
      result: {
        status: 'ok',
        message: 'Sample invoke result payload',
      },
    };
  }

  const schema = getToolSchema(toolId);
  const output = buildSampleValue(schema?.outputSchema ?? null);
  const outputRecord = toRecord(output);
  if (outputRecord) {
    if (actionEntry.action && !outputRecord.action) {
      outputRecord.action = actionEntry.action;
    }
    if (typeof outputRecord.success === 'boolean') {
      outputRecord.success = true;
    }
    return outputRecord;
  }
  return {
    ...(actionEntry.action ? { action: actionEntry.action } : {}),
    success: true,
    content: [
      {
        type: 'text',
        text: `Example response for ${toolId}`,
      },
    ],
  };
};

const buildExecution = (
  toolId: string,
  index: number,
  actionEntry: ActionSchemaEntry
): ToolExecutionRecord => {
  const now = new Date(`2026-03-14T19:${String(index).padStart(2, '0')}:00.000Z`);
  const args = truncatePreviewValue(buildSampleArguments(toolId, actionEntry)) as Record<
    string,
    any
  >;
  const metadata: Record<string, unknown> = {
    resolvedToolId: toolId,
    displayName:
      getToolSchema(toolId)?.displayName ??
      toolId.replace(/^p1_/, '').replace(/_/g, ' ').toUpperCase(),
  };

  if (toolId === 'p1_custom' && args.action === 'invoke') {
    const payload = toRecord(args.payload);
    const payloadAction = toOptionalString(payload?.action)?.toLowerCase() ?? 'send_message';
    metadata.previewPayload = {
      kind: 'custom_tool',
      toolName: 'custom_web_chatgpt',
      toolDisplayName: 'ChatGPT',
      action: payloadAction,
      actionLabel: payloadAction.replace(/_/g, ' '),
      previewMode: payloadAction === 'get_history' ? 'none' : 'message',
      ...(payloadAction === 'get_history'
        ? {}
        : { message: 'Hello from the visual preview sample.' }),
    };
  }

  return {
    id: `visual-${toolId}-${actionEntry.action ?? 'default'}-${index}`,
    toolName: toolId,
    displayName: metadata.displayName as string,
    presentation: createToolPresentation({
      toolName: toolId,
      resolvedToolId: toolId,
      displayName: metadata.displayName as string,
      actionLabel: typeof metadata.actionLabel === 'string' ? metadata.actionLabel : undefined,
      appIcon: typeof metadata.appIcon === 'string' ? metadata.appIcon : undefined,
      appId: typeof metadata.appId === 'string' ? metadata.appId : undefined,
    }),
    arguments: args,
    result: truncatePreviewValue(buildSampleResult(toolId, actionEntry)) as Record<string, unknown>,
    timestamp: now,
    filePath: `/tmp/visual-${toolId}-${actionEntry.action ?? 'default'}-${index}.json`,
    isError: false,
    metadata,
  };
};

const buildExecuteToolsBatchExecution = (): ToolExecutionRecord => {
  return {
    id: 'visual-p1-system-execute-tools-batch',
    toolName: 'p1_system',
    displayName: 'System',
    presentation: createToolPresentation({
      toolName: 'p1_system',
      resolvedToolId: 'p1_system',
      displayName: 'System',
    }),
    arguments: {
      action: 'execute_tools',
      x_aglit_ai_tool_reason: 'Batch preview for tool pills',
      tools: [
        {
          toolName: 'p1_browser',
          parameters: {
            action: 'navigate',
            url: 'https://example.com',
            x_aglit_ai_tool_reason: 'Open sample page',
          },
        },
        {
          toolName: 'p1_file',
          parameters: {
            action: 'view',
            file_path: '/Users/allen/Projects/aglit-ai/README.md',
            line_range_start: 1,
            line_range_end: 20,
          },
        },
        {
          toolName: 'p1_terminal',
          parameters: {
            action: 'open',
            x_aglit_ai_tool_reason: 'Open terminal for batch preview',
          },
        },
      ],
    },
    result: {
      action: 'execute_tools',
      mode: 'fire_and_forget',
      toolExecutionIds: ['child-browser', 'child-file', 'child-terminal'],
      dispatchedCount: 3,
      errorCount: 0,
    },
    timestamp: new Date('2026-03-14T19:59:00.000Z'),
    filePath: '/tmp/visual-p1-system-execute-tools-batch.json',
    isError: false,
    metadata: {
      resolvedToolId: 'p1_system',
      displayName: 'System',
    },
  };
};

const ALWAYS_INCLUDE_CUSTOM_TOOL_IDS = [
  'custom_web_chatgpt',
  'custom_web_gemini',
  'custom_web_grok',
  'custom_web_suno',
] as const;
const MAX_CUSTOM_TOOLS_IN_AUDIT = 256;
const ALWAYS_INCLUDE_SCHEMA_TOOL_IDS = [
  'p1_custom',
  'p1_system',
  'p1_file',
  'p1_browser',
  'p1_terminal',
  'p1_desktop',
  'p1_photos',
] as const;
const MAX_SCHEMA_TOOLS_IN_AUDIT = 36;

const SAMPLE_IMAGE_DATA_URI =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI2NDAiIGhlaWdodD0iMzYwIiB2aWV3Qm94PSIwIDAgNjQwIDM2MCI+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJnIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMSI+PHN0b3Agb2Zmc2V0PSIwJSIgc3RvcC1jb2xvcj0iIzBhOTQ4YyIvPjxzdG9wIG9mZnNldD0iMTAwJSIgc3RvcC1jb2xvcj0iIzFkNGVkOCIvPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjxyZWN0IHdpZHRoPSI2NDAiIGhlaWdodD0iMzYwIiByeD0iMjAiIGZpbGw9InVybCgjZykiLz48dGV4dCB4PSI1MCUiIHk9IjQ4JSIgZmlsbD0iI2VmZmZmZiIgZm9udC1zaXplPSIzMiIgZm9udC1mYW1pbHk9Ii1hcHBsZS1zeXN0ZW0sU2Vnb2UgVUksc2Fucy1zZXJpZiIgdGV4dC1hbmNob3I9Im1pZGRsZSI+VmlzdWFsIFByZXZpZXcgQXNzZXQ8L3RleHQ+PC9zdmc+';

const formatCustomToolDisplayName = (customToolName: string): string => {
  const normalized = customToolName
    .replace(/^custom_web_/i, '')
    .replace(/^custom_/i, '')
    .replace(/[_-]+/g, ' ')
    .trim();
  if (!normalized) {
    return customToolName;
  }
  return normalized
    .split(/\s+/)
    .map(token =>
      token.length <= 3 ? token.toUpperCase() : token[0].toUpperCase() + token.slice(1)
    )
    .join(' ');
};

const getCustomToolAppIcon = (customToolName: string): string | null => {
  const normalized = customToolName.toLowerCase();
  if (normalized.includes('chatgpt')) {
    return buildWebsiteFaviconUrl('https://chatgpt.com');
  }
  if (normalized.includes('gemini')) {
    return buildWebsiteFaviconUrl('https://gemini.google.com');
  }
  if (normalized.includes('grok')) {
    return buildWebsiteFaviconUrl('https://grok.com');
  }
  if (normalized.includes('suno')) {
    return buildWebsiteFaviconUrl('https://suno.com');
  }
  return null;
};

const buildCustomToolPayload = (
  customToolName: string,
  mode: 'send_message' | 'get_history' | 'get_schema'
): Record<string, unknown> => {
  if (mode === 'get_history') {
    return {
      action: 'get_history',
      conversationId: 'sample-conversation-1',
    };
  }
  if (mode === 'get_schema') {
    return {
      action: 'get_schema',
    };
  }

  if (customToolName.includes('chatgpt')) {
    return {
      action: 'send_message',
      message: 'Draft message for ChatGPT with an attached reference image.',
      image_url: SAMPLE_IMAGE_DATA_URI,
    };
  }
  if (customToolName.includes('gemini')) {
    return {
      action: 'send_message',
      prompt: 'Draft prompt for Gemini with a local file attachment.',
      file_path: '/Users/allen/Projects/aglit-ai/tmp/gemini-reference.png',
    };
  }
  if (customToolName.includes('grok')) {
    return {
      action: 'send_message',
      content: 'Draft message for Grok with media attached.',
      media: {
        url: SAMPLE_IMAGE_DATA_URI,
        label: 'grok-preview-image.svg',
      },
    };
  }
  if (customToolName.includes('suno')) {
    return {
      action: 'send_message',
      text: 'Draft lyric/prompt for Suno with a reference audio file.',
      attachment: {
        url: '/Users/allen/Projects/aglit-ai/tmp/suno-reference-audio.wav',
        label: 'suno-reference-audio.wav',
      },
    };
  }

  return {
    action: 'send_message',
    message: `Sample message for ${customToolName}`,
  };
};

const buildCustomToolPreviewFromPayload = (
  customToolName: string,
  payload: Record<string, unknown>
): Record<string, unknown> => {
  const action = toOptionalString(payload.action)?.toLowerCase() ?? 'send_message';
  if (action === 'get_history') {
    return {
      kind: 'custom_tool',
      toolName: customToolName,
      toolDisplayName: formatCustomToolDisplayName(customToolName),
      action,
      actionLabel: action.replace(/_/g, ' '),
      previewMode: 'none',
    };
  }

  const messageCandidates: unknown[] = [
    payload.message,
    payload.messageText,
    payload.prompt,
    payload.text,
    payload.content,
    payload.query,
  ];
  let previewText: string | null = null;
  for (const candidate of messageCandidates) {
    const value = toOptionalString(candidate);
    if (value) {
      previewText = value;
      break;
    }
  }

  const assetCandidates: unknown[] = [
    payload.attachment,
    payload.attachments,
    payload.image,
    payload.images,
    payload.imageUrl,
    payload.image_url,
    payload.imagePath,
    payload.image_path,
    payload.file,
    payload.files,
    payload.filePath,
    payload.file_path,
    payload.media,
    payload.url,
  ];

  const resolveAsset = (value: unknown): Record<string, unknown> | null => {
    const direct = toOptionalString(value);
    if (direct) {
      return {
        kind: /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif|tiff?)($|[?#])/i.test(direct)
          ? 'image'
          : 'file',
        url: direct,
      };
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        const nested = resolveAsset(entry);
        if (nested) {
          return nested;
        }
      }
      return null;
    }
    const record = toRecord(value);
    if (!record) {
      return null;
    }
    const url =
      toOptionalString(record.url) ??
      toOptionalString(record.uri) ??
      toOptionalString(record.src) ??
      toOptionalString(record.path) ??
      toOptionalString(record.filePath) ??
      toOptionalString(record.file_path) ??
      toOptionalString(record.imagePath) ??
      toOptionalString(record.image_path);
    if (!url) {
      return null;
    }
    return {
      kind: /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif|tiff?)($|[?#])/i.test(url)
        ? 'image'
        : 'file',
      url,
      ...(toOptionalString(record.label) ? { label: toOptionalString(record.label) } : {}),
    };
  };

  let previewAsset: Record<string, unknown> | null = null;
  for (const candidate of assetCandidates) {
    previewAsset = resolveAsset(candidate);
    if (previewAsset) {
      break;
    }
  }

  return {
    kind: 'custom_tool',
    toolName: customToolName,
    toolDisplayName: formatCustomToolDisplayName(customToolName),
    action,
    actionLabel: action.replace(/_/g, ' '),
    previewMode: previewText || previewAsset ? 'message' : 'parameters',
    ...(previewText ? { text: previewText, markdown: previewText, message: previewText } : {}),
    ...(previewAsset ? { asset: previewAsset, attachments: [previewAsset] } : {}),
  };
};

const getRepoCustomToolIds = (): string[] => {
  const toolRoots = Array.from(
    new Set([
      path.resolve(process.cwd(), 'packages/default-workspace/src/tools'),
      path.resolve(process.cwd(), 'packages/default-workspace/src/tools/app-tools/tools'),
      path.resolve(process.cwd(), 'packages/default-workspace/src/tools/device-tools/tools'),
    ])
  );
  const customToolIds = new Set<string>();
  for (const rootDir of toolRoots) {
    if (!fs.existsSync(rootDir)) {
      continue;
    }
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(rootDir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.startsWith('custom_')) {
        continue;
      }
      const fullPath = path.join(rootDir, entry);
      let stats: fs.Stats | null = null;
      try {
        stats = fs.statSync(fullPath);
      } catch {
        stats = null;
      }
      if (!stats?.isDirectory()) {
        continue;
      }
      customToolIds.add(entry);
    }
  }
  for (const toolId of ALWAYS_INCLUDE_CUSTOM_TOOL_IDS) {
    customToolIds.add(toolId);
  }
  const prioritized = Array.from(customToolIds.values()).sort((a, b) => a.localeCompare(b));
  prioritized.sort((a, b) => {
    const ai = ALWAYS_INCLUDE_CUSTOM_TOOL_IDS.indexOf(
      a as (typeof ALWAYS_INCLUDE_CUSTOM_TOOL_IDS)[number]
    );
    const bi = ALWAYS_INCLUDE_CUSTOM_TOOL_IDS.indexOf(
      b as (typeof ALWAYS_INCLUDE_CUSTOM_TOOL_IDS)[number]
    );
    if (ai !== -1 && bi !== -1) return ai - bi;
    if (ai !== -1) return -1;
    if (bi !== -1) return 1;
    return a.localeCompare(b);
  });
  if (prioritized.length <= MAX_CUSTOM_TOOLS_IN_AUDIT) {
    return prioritized;
  }
  const pinned = prioritized.filter(toolId =>
    ALWAYS_INCLUDE_CUSTOM_TOOL_IDS.includes(
      toolId as (typeof ALWAYS_INCLUDE_CUSTOM_TOOL_IDS)[number]
    )
  );
  const remaining = prioritized.filter(
    toolId =>
      !ALWAYS_INCLUDE_CUSTOM_TOOL_IDS.includes(
        toolId as (typeof ALWAYS_INCLUDE_CUSTOM_TOOL_IDS)[number]
      )
  );
  return [...pinned, ...remaining].slice(0, MAX_CUSTOM_TOOLS_IN_AUDIT);
};

const getSchemaToolIdsForAudit = (): string[] => {
  const all = getAllToolIds()
    .slice()
    .sort((a, b) => a.localeCompare(b));
  const available = new Set<string>(all);
  const pinned = ALWAYS_INCLUDE_SCHEMA_TOOL_IDS.filter(toolId => available.has(toolId));
  const remaining = all.filter(toolId => !ALWAYS_INCLUDE_SCHEMA_TOOL_IDS.includes(toolId as any));
  return [...pinned, ...remaining].slice(0, MAX_SCHEMA_TOOLS_IN_AUDIT);
};

const buildCustomToolExecution = (
  customToolName: string,
  mode: 'send_message' | 'get_history' | 'get_schema',
  index: number
): ToolExecutionRecord => {
  const timestamp = new Date(`2026-03-14T20:${String(index % 60).padStart(2, '0')}:00.000Z`);
  if (mode === 'get_schema') {
    const customAppIcon = getCustomToolAppIcon(customToolName);
    const customDisplayName = formatCustomToolDisplayName(customToolName);
    return {
      id: `visual-${customToolName}-get_schema-${index}`,
      toolName: 'p1_custom',
      displayName: 'Custom',
      presentation: createToolPresentation({
        toolName: customToolName,
        resolvedToolId: customToolName,
        displayName: customDisplayName,
        appIcon: customAppIcon,
      }),
      arguments: {
        action: 'get_schema',
        x_aglit_tool_name: customToolName,
        x_aglit_ai_tool_reason: 'Visual dialog preview',
      },
      result: {
        action: 'get_schema',
        success: true,
        x_aglit_tool_name: customToolName,
        schema: {
          type: 'object',
          properties: {
            action: { type: 'string' },
            message: { type: 'string' },
          },
        },
      },
      timestamp,
      filePath: `/tmp/visual-${customToolName}-get_schema-${index}.json`,
      isError: false,
      metadata: {
        resolvedToolId: customToolName,
        displayName: customDisplayName,
        ...(customAppIcon ? { appIcon: customAppIcon } : {}),
      },
    };
  }

  const payload = buildCustomToolPayload(customToolName, mode);
  const customAppIcon = getCustomToolAppIcon(customToolName);
  const customDisplayName = formatCustomToolDisplayName(customToolName);

  return {
    id: `visual-${customToolName}-${mode}-${index}`,
    toolName: 'p1_custom',
    displayName: 'Custom',
    presentation: createToolPresentation({
      toolName: customToolName,
      resolvedToolId: customToolName,
      displayName: customDisplayName,
      appIcon: customAppIcon,
    }),
    arguments: {
      action: 'invoke',
      x_aglit_tool_name: customToolName,
      payload,
      x_aglit_ai_tool_reason: 'Visual dialog preview',
    },
    result: {
      action: 'invoke',
      success: true,
      x_aglit_tool_name: customToolName,
      result: {
        status: 'ok',
        message: `Sample ${mode} result`,
      },
    },
    timestamp,
    filePath: `/tmp/visual-${customToolName}-${mode}-${index}.json`,
    isError: false,
    metadata: {
      resolvedToolId: customToolName,
      displayName: customDisplayName,
      ...(customAppIcon ? { appIcon: customAppIcon } : {}),
      previewPayload: buildCustomToolPreviewFromPayload(customToolName, payload),
    },
  };
};

const loadDesktopAppDistCssFiles = (): string[] => {
  const distCandidates = [
    path.resolve(process.cwd(), 'packages/desktop-app/dist'),
    path.resolve(process.cwd(), 'packages/desktop-app/dist-dev'),
    path.resolve(process.cwd(), 'dist'),
    path.resolve(process.cwd(), 'dist-dev'),
  ];

  for (const distDir of distCandidates) {
    const distIndexPath = path.join(distDir, 'index.html');
    if (!fs.existsSync(distIndexPath)) {
      continue;
    }
    const indexHtml = fs.readFileSync(distIndexPath, 'utf-8');
    const cssMatches = Array.from(indexHtml.matchAll(/href=["']\.\/(assets\/[^"']+\.css)["']/g));
    if (cssMatches.length === 0) {
      continue;
    }
    const cssFiles: string[] = [];
    for (const match of cssMatches) {
      const relativeCssPath = match[1];
      const cssPath = path.join(distDir, relativeCssPath);
      if (!fs.existsSync(cssPath)) {
        continue;
      }
      cssFiles.push(cssPath);
    }
    if (cssFiles.length > 0) {
      return cssFiles;
    }
  }
  return [];
};

describe('Native request preview visual gallery', () => {
  it('renders the existing native request preview components', async () => {
    const outputDir = path.resolve(process.cwd(), 'test-results/jest');
    const screenshotPath = path.join(outputDir, 'native-request-previews.png');
    const htmlPath = path.join(outputDir, 'native-request-previews.html');
    const runnerPath = path.join(outputDir, 'native-request-previews.runner.cjs');
    const toolPageIndexPrefix = 'native-request-previews.tool-';
    await fs.promises.mkdir(outputDir, { recursive: true });
    let executionIndex = 0;
    const schemaToolIds = getSchemaToolIdsForAudit();
    const customToolIds = getRepoCustomToolIds();
    const executionsByTool = new Map<
      string,
      Array<{ key: string; title: string; execution: ToolExecutionRecord }>
    >();
    for (const toolId of schemaToolIds) {
      const entries = extractActionSchemaEntries(toolId).map(actionEntry => {
        executionIndex += 1;
        const execution = buildExecution(toolId, executionIndex, actionEntry);
        const actionLabel =
          toOptionalString((execution.arguments as Record<string, unknown>)?.action) ?? 'default';
        return {
          key: `${toolId}-${actionLabel}-${executionIndex}`,
          title: `${toolId} / ${actionLabel}`,
          execution,
        };
      });
      executionsByTool.set(toolId, entries);
    }
    for (const customToolId of customToolIds) {
      const entries: Array<{ key: string; title: string; execution: ToolExecutionRecord }> = [];
      executionIndex += 1;
      const sendExecution = buildCustomToolExecution(customToolId, 'send_message', executionIndex);
      entries.push({
        key: `${customToolId}-send_message-${executionIndex}`,
        title: `${customToolId} / send_message`,
        execution: sendExecution,
      });
      executionIndex += 1;
      const historyExecution = buildCustomToolExecution(
        customToolId,
        'get_history',
        executionIndex
      );
      entries.push({
        key: `${customToolId}-get_history-${executionIndex}`,
        title: `${customToolId} / get_history`,
        execution: historyExecution,
      });
      executionIndex += 1;
      const schemaExecution = buildCustomToolExecution(customToolId, 'get_schema', executionIndex);
      entries.push({
        key: `${customToolId}-get_schema-${executionIndex}`,
        title: `${customToolId} / get_schema`,
        execution: schemaExecution,
      });
      executionsByTool.set(customToolId, entries);
    }
    const orderedToolIds = [...schemaToolIds, ...customToolIds].filter(
      toolId => (executionsByTool.get(toolId)?.length ?? 0) > 0
    );
    const desktopAppCssLinks = loadDesktopAppDistCssFiles()
      .map(cssPath => `<link rel="stylesheet" href="${pathToFileURL(cssPath).toString()}" />`)
      .join('\n');

    const renderToolMarkup = async (
      toolId: string,
      entries: Array<{ key: string; title: string; execution: ToolExecutionRecord }>
    ): Promise<string> => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      await act(async () => {
        root.render(
          <div className="page">
            <h1>Verbatim ToolDetailDialog Audit</h1>
            <h2 className="pageToolHeader">
              {toolId} ({entries.length})
            </h2>
            <div className="dialogGallery">
              {toolId === 'p1_system' && (
                <section className="dialogCard" key="p1-system-execute-tools-batch">
                  <h2>p1_system / execute_tools (batch pill preview)</h2>
                  {(() => {
                    const iconAudit = resolveIconAudit(buildExecuteToolsBatchExecution());
                    return (
                      <div className="iconAudit">
                        <div className="iconAuditHeader">Resolved Icon</div>
                        <div className="iconAuditBody">
                          {iconAudit.icon ? (
                            <img
                              className="iconAuditImage"
                              src={iconAudit.icon}
                              alt="resolved tool icon"
                            />
                          ) : (
                            <div className="iconAuditMissing">No app icon</div>
                          )}
                          <div className="iconAuditMeta">
                            <div>resolvedToolId: {iconAudit.resolvedToolId}</div>
                            <div>source: {iconAudit.source}</div>
                            <div className="iconAuditValue" title={iconAudit.icon ?? ''}>
                              {formatIconPreviewValue(iconAudit.icon)}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                  <div className="dialogRow">
                    <div className="dialogColumn toolDialogStatic" data-view="request">
                      <h3>Request Tab</h3>
                      <ToolDetailDialog
                        execution={buildExecuteToolsBatchExecution()}
                        onClose={() => undefined}
                        initialTab="request"
                        forceFormattedTabsReady
                        renderInline
                      />
                    </div>
                    <div className="dialogColumn toolDialogStatic" data-view="response">
                      <h3>Response Tab</h3>
                      <ToolDetailDialog
                        execution={buildExecuteToolsBatchExecution()}
                        onClose={() => undefined}
                        initialTab="response"
                        forceFormattedTabsReady
                        renderInline
                      />
                    </div>
                  </div>
                </section>
              )}
              {entries.map(item => (
                <section className="dialogCard" key={item.key}>
                  <h2>{item.title}</h2>
                  {(() => {
                    const iconAudit = resolveIconAudit(item.execution);
                    return (
                      <div className="iconAudit">
                        <div className="iconAuditHeader">Resolved Icon</div>
                        <div className="iconAuditBody">
                          {iconAudit.icon ? (
                            <img
                              className="iconAuditImage"
                              src={iconAudit.icon}
                              alt="resolved tool icon"
                            />
                          ) : (
                            <div className="iconAuditMissing">No app icon</div>
                          )}
                          <div className="iconAuditMeta">
                            <div>resolvedToolId: {iconAudit.resolvedToolId}</div>
                            <div>source: {iconAudit.source}</div>
                            <div className="iconAuditValue" title={iconAudit.icon ?? ''}>
                              {formatIconPreviewValue(iconAudit.icon)}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                  <div className="dialogRow">
                    <div className="dialogColumn toolDialogStatic" data-view="request">
                      <h3>Request Tab</h3>
                      <ToolDetailDialog
                        execution={item.execution}
                        onClose={() => undefined}
                        initialTab="request"
                        forceFormattedTabsReady
                        renderInline
                      />
                    </div>
                    <div className="dialogColumn toolDialogStatic" data-view="response">
                      <h3>Response Tab</h3>
                      <ToolDetailDialog
                        execution={item.execution}
                        onClose={() => undefined}
                        initialTab="response"
                        forceFormattedTabsReady
                        renderInline
                      />
                    </div>
                  </div>
                </section>
              ))}
            </div>
          </div>
        );
      });
      await act(async () => {});
      const markup = host.innerHTML;
      root.unmount();
      host.remove();
      return markup;
    };

    const toolPageStyle = `
      body {
        margin: 0;
        padding: 24px;
        background: #0f172a;
        color: #e2e8f0;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        overflow: auto !important;
      }
      html {
        overflow: auto !important;
      }
      .page {
        display: flex;
        flex-direction: column;
        gap: 16px;
      }
      h1 {
        margin: 8px 0 0;
        font-size: 16px;
        font-weight: 700;
        color: #38bdf8;
      }
      .pageToolHeader {
        margin: 0;
        font-size: 13px;
        color: #bae6fd;
      }
      h2 {
        margin: 0 0 10px;
        font-size: 12px;
        font-weight: 600;
        color: #7dd3fc;
      }
      .dialogGallery {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 12px;
        align-items: start;
      }
      .dialogCard {
        border: 1px solid rgba(148, 163, 184, 0.35);
        border-radius: 12px;
        padding: 12px;
        background: rgba(2, 6, 23, 0.78);
        min-width: 0;
        overflow: hidden;
      }
      .iconAudit {
        margin: 2px 0 10px;
        border: 1px solid rgba(71, 85, 105, 0.6);
        border-radius: 10px;
        padding: 8px;
        background: rgba(15, 23, 42, 0.9);
      }
      .iconAuditHeader {
        font-size: 10px;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: #93c5fd;
        margin-bottom: 6px;
      }
      .iconAuditBody {
        display: grid;
        grid-template-columns: 36px minmax(0, 1fr);
        align-items: center;
        gap: 8px;
      }
      .iconAuditImage {
        width: 32px;
        height: 32px;
        object-fit: contain;
        border-radius: 8px;
        background: rgba(2, 6, 23, 0.8);
        border: 1px solid rgba(148, 163, 184, 0.35);
      }
      .iconAuditMissing {
        width: 32px;
        height: 32px;
        border-radius: 8px;
        border: 1px dashed rgba(148, 163, 184, 0.45);
        color: #94a3b8;
        font-size: 8px;
        display: flex;
        align-items: center;
        justify-content: center;
        text-align: center;
        padding: 2px;
      }
      .iconAuditMeta {
        font-size: 10px;
        color: #cbd5e1;
        line-height: 1.35;
      }
      .iconAuditValue {
        margin-top: 2px;
        color: #93c5fd;
        font-family: SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .dialogColumn {
        margin-top: 8px;
        border: 1px solid rgba(71, 85, 105, 0.6);
        border-radius: 8px;
        padding: 8px;
        background: rgba(15, 23, 42, 0.92);
        min-width: 0;
        overflow: hidden;
      }
      .dialogRow {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px;
        align-items: start;
      }
      .dialogColumn h3 {
        margin: 0 0 8px;
        font-size: 11px;
        font-weight: 600;
        color: #cbd5e1;
      }
      .toolDialogStatic > .fixed {
        position: static !important;
        inset: auto !important;
        z-index: auto !important;
      }
      .toolDialogStatic > .fixed > button[aria-label] {
        display: none !important;
      }
      .toolDialogStatic > .fixed .relative.flex.h-full {
        height: auto !important;
        padding: 0 !important;
        display: block !important;
      }
      .toolDialogStatic > .fixed .pointer-events-none {
        pointer-events: auto !important;
      }
      .toolDialogStatic > .fixed .pointer-events-auto {
        width: 100% !important;
      }
      .toolDialogStatic > .fixed .pointer-events-auto > div {
        width: 100% !important;
        max-width: 100% !important;
      }
      @media (max-width: 1320px) {
        .dialogGallery {
          grid-template-columns: 1fr;
        }
        .dialogRow {
          grid-template-columns: 1fr;
        }
      }
      pre {
        margin: 0;
      }
      code {
        font-family: SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
      }
    `;

    const toolPages: Array<{ toolId: string; actionCount: number; pageFileName: string }> = [];
    for (const toolId of orderedToolIds) {
      const entries = executionsByTool.get(toolId) ?? [];
      const pageMarkup = await renderToolMarkup(toolId, entries);
      const toolSlug = toolId.replace(/[^a-z0-9_-]/gi, '-').toLowerCase();
      const pageFileName = `${toolPageIndexPrefix}${toolSlug}.html`;
      toolPages.push({ toolId, actionCount: entries.length, pageFileName });
      const toolPageHtml = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    ${desktopAppCssLinks}
    <style>
      ${toolPageStyle}
    </style>
  </head>
  <body>
    ${pageMarkup}
  </body>
</html>`;
      await fs.promises.writeFile(path.join(outputDir, pageFileName), toolPageHtml, 'utf-8');
    }

    const indexHtml = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    ${desktopAppCssLinks}
    <style>
      html,
      body {
        margin: 0;
        padding: 20px;
        background: #0f172a;
        color: #e2e8f0;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        overflow: auto !important;
        height: auto !important;
        min-height: 100%;
      }
      h1 {
        margin: 0 0 12px;
        font-size: 16px;
        color: #38bdf8;
      }
      .toolbar {
        display: flex;
        gap: 8px;
        flex-wrap: wrap;
        margin-bottom: 12px;
      }
      .toolTabButton {
        display: inline-flex;
        align-items: center;
        text-decoration: none;
        border: 1px solid rgba(100, 116, 139, 0.7);
        background: rgba(15, 23, 42, 0.8);
        color: #cbd5e1;
        border-radius: 999px;
        font-size: 11px;
        line-height: 1;
        padding: 8px 12px;
        cursor: pointer;
      }
      .toolTabButton:hover {
        border-color: rgba(56, 189, 248, 0.9);
        background: rgba(14, 116, 144, 0.38);
        color: #e0f2fe;
      }
      .card {
        border: 1px solid rgba(148, 163, 184, 0.35);
        border-radius: 12px;
        background: rgba(2, 6, 23, 0.78);
        padding: 12px;
      }
      .note {
        font-size: 12px;
        color: #93c5fd;
        margin-bottom: 10px;
      }
      .toolLinkList {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
        gap: 8px;
      }
      .toolLinkItem {
        border: 1px solid rgba(148, 163, 184, 0.35);
        border-radius: 10px;
        background: rgba(15, 23, 42, 0.82);
        padding: 10px;
        text-decoration: none;
        color: #dbeafe;
      }
      .toolLinkItem:hover {
        border-color: rgba(56, 189, 248, 0.8);
        background: rgba(14, 116, 144, 0.24);
      }
      .toolLinkTitle {
        font-size: 12px;
        font-weight: 600;
      }
      .toolLinkMeta {
        font-size: 11px;
        color: #93c5fd;
        margin-top: 4px;
      }
    </style>
  </head>
  <body>
    <h1>Verbatim ToolDetailDialog Audit (All Tools + Custom Tools)</h1>
    <div class="toolbar" aria-label="Tool audit tabs">
      ${toolPages
        .map(
          entry =>
            `<a class="toolTabButton" href="./${entry.pageFileName}">${entry.toolId} (${entry.actionCount})</a>`
        )
        .join('\n')}
    </div>
    <div class="card">
      <div class="note">Open any tool page above. Each page is full-height and scrollable with verbatim ToolDetailDialog request/response cards.</div>
      <div class="toolLinkList">
        ${toolPages
          .map(
            entry =>
              `<a class="toolLinkItem" href="./${entry.pageFileName}">
                <div class="toolLinkTitle">${entry.toolId}</div>
                <div class="toolLinkMeta">${entry.actionCount} action preview(s)</div>
              </a>`
          )
          .join('\n')}
      </div>
    </div>
  </body>
</html>`;
    await fs.promises.writeFile(htmlPath, indexHtml, 'utf-8');

    const runner = `const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const htmlPath = process.argv[2];
const screenshotPath = process.argv[3];

(async () => {
  const executablePath = chromium.executablePath();
  if (!executablePath || !fs.existsSync(executablePath)) {
    process.exit(0);
    return;
  }
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1640, height: 1800 } });
    await page.goto(pathToFileURL(htmlPath).toString(), { waitUntil: 'load' });
    await page.waitForTimeout(600);
    await page.screenshot({ path: screenshotPath, fullPage: false });
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});`;
    await fs.promises.writeFile(runnerPath, runner, 'utf-8');

    const child = spawnSync(process.execPath, [runnerPath, htmlPath, screenshotPath], {
      cwd: process.cwd(),
      encoding: 'utf-8',
    });
    if (child.status !== 0) {
      // In restricted environments (e.g. sandboxed CI), Chromium launch may be blocked.
      // Keep the regenerated HTML audit artifact and skip screenshot assertions in that case.
      // eslint-disable-next-line no-console
      console.warn(
        `Visual runner skipped (code ${child.status}). HTML artifact written.\nstdout:\n${child.stdout}\nstderr:\n${child.stderr}`
      );
      return;
    }

    if (!fs.existsSync(screenshotPath)) {
      return;
    }
    const stats = await fs.promises.stat(screenshotPath);
    expect(stats.size).toBeGreaterThan(0);
  }, 180000);
});
