#!/usr/bin/env node
/**
 * Generate custom web action contracts.
 *
 * For each custom_web_* tool with a spec.openapi.json, this script:
 * 1. Generates actions/generated/*.ts (one stub handler per action)
 * 2. Generates actions/generated/index.ts + actions/generated/types.ts
 * 3. Generates action-schemas.generated.json (per-action input/output schemas)
 * 4. Generates an aggregated markdown proposal for review
 *
 * Run:
 *   node --experimental-strip-types scripts/tools/generate-custom-web-action-contracts.ts
 */
const fs = require('node:fs');
const path = require('node:path');

const monorepoRoot = path.resolve(__dirname, '..', '..');
const webToolsRoot = path.join(
  monorepoRoot,
  'packages',
  'default-workspace',
  'src',
  'tools'
);
const aggregatedReportPath = path.join(
  webToolsRoot,
  'custom_web_action_schema_proposals.generated.md'
);

const readJson = (filePath: string) => JSON.parse(fs.readFileSync(filePath, 'utf8'));

const writeTextIfChanged = (filePath: string, content: string): boolean => {
  if (fs.existsSync(filePath)) {
    const previous = fs.readFileSync(filePath, 'utf8');
    if (previous === content) return false;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  return true;
};

const resolvePointer = (spec: any, pointer: string): any => {
  const trimmed = String(pointer || '').replace(/^#\//, '');
  if (!trimmed) return undefined;
  return trimmed
    .split('/')
    .map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'))
    .reduce((acc: any, key: string) => (acc && acc[key] !== undefined ? acc[key] : undefined), spec);
};

const deepClone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const toKebab = (value: string): string =>
  String(value || '')
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[_\s]+/g, '-')
    .replace(/[^a-zA-Z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();

const toPascal = (value: string): string =>
  String(value || '')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');

const getActionEnum = (inputSchema: any): string[] => {
  const enumValues = inputSchema?.properties?.action?.enum;
  if (!Array.isArray(enumValues)) return [];
  return enumValues.map((value: unknown) => String(value)).filter(Boolean);
};

const toRequiredList = (schema: any): string[] =>
  Array.isArray(schema?.required) ? schema.required.map((key: unknown) => String(key)) : [];

const MINIMAL_AI_WEB_TOOLS = new Set([
  'custom_web_chatgpt',
  'custom_web_gemini',
  'custom_web_grok',
  'custom_web_suno',
]);

const buildMinimalAiInputSchema = (action: string): any => ({
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      const: action,
      description: `Action literal for ${action}.`,
    },
    prompt: {
      type: 'string',
      description: 'Prompt text.',
    },
    fileAssetPaths: {
      type: 'array',
      items: { type: 'string' },
      description: 'Local file asset paths to upload/use.',
    },
    tabId: {
      type: 'string',
      description: 'Target browser tab ID (string).',
    },
  },
});

const buildMinimalAiOutputSchema = (): any => ({
  type: 'object',
  additionalProperties: false,
  properties: {
    response: {
      type: 'string',
      description: 'Assistant response text.',
    },
    attachments: {
      type: 'array',
      items: { type: 'string' },
      description: 'Downloaded file paths.',
    },
    error: {
      type: 'string',
      description: 'Error code/message (for example, not_logged_in).',
    },
    windowId: {
      type: 'string',
      description: 'Browser window ID.',
    },
    tabId: {
      type: 'string',
      description: 'Browser tab ID.',
    },
    appId: {
      type: 'string',
      description: 'Browser app identifier.',
    },
  },
});

const buildMinimalAiTopLevelInputSchema = (actions: string[]): any => ({
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: actions,
      description: 'Action to execute.',
    },
    prompt: {
      type: 'string',
      description: 'Prompt text.',
    },
    fileAssetPaths: {
      type: 'array',
      items: { type: 'string' },
      description: 'Local file asset paths to upload/use.',
    },
    tabId: {
      type: 'string',
      description: 'Target browser tab ID (string).',
    },
  },
});

const buildPerActionInputSchema = (toolId: string, inputSchema: any, action: string): any => {
  if (MINIMAL_AI_WEB_TOOLS.has(toolId)) {
    return buildMinimalAiInputSchema(action);
  }
  const perAction = deepClone(inputSchema || {});
  if (!perAction || typeof perAction !== 'object') {
    return {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          const: action,
        },
      },
    };
  }

  if (perAction.type !== 'object') {
    perAction.type = 'object';
  }
  if (!perAction.properties || typeof perAction.properties !== 'object') {
    perAction.properties = {};
  }

  perAction.properties.action = {
    type: 'string',
    const: action,
    description: `Action literal for ${action}.`,
  };

  const required = new Set(toRequiredList(perAction).filter(key => key !== 'action'));
  required.add('action');
  perAction.required = Array.from(required);
  return perAction;
};

const buildPerActionOutputSchema = (toolId: string, outputSchema: any, action: string): any => {
  if (MINIMAL_AI_WEB_TOOLS.has(toolId)) {
    return buildMinimalAiOutputSchema();
  }
  const perAction = deepClone(outputSchema || {});
  if (!perAction || typeof perAction !== 'object') {
    return {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          const: action,
        },
      },
    };
  }

  if (perAction.type !== 'object') {
    perAction.type = 'object';
  }
  if (!perAction.properties || typeof perAction.properties !== 'object') {
    perAction.properties = {};
  }

  perAction.properties.action = {
    type: 'string',
    const: action,
    description: `Action literal for ${action}.`,
  };

  const required = new Set(toRequiredList(perAction));
  if (required.size > 0) {
    required.add('action');
    perAction.required = Array.from(required);
  }
  return perAction;
};

const renderGeneratedActionTypes = () => `export type GeneratedActionContext = {
  toolId: string;
  action: string;
  input: Record<string, unknown>;
};

export type GeneratedActionResult = Record<string, unknown>;

export type GeneratedActionHandler = (
  context: GeneratedActionContext
) => Promise<GeneratedActionResult>;
`;

const renderGeneratedActionStub = (toolId: string, action: string, handlerName: string) => `import type { GeneratedActionContext, GeneratedActionResult } from './types';

export const ${handlerName} = async (
  context: GeneratedActionContext
): Promise<GeneratedActionResult> => {
  void context;
  return {
    success: false,
    needsUserAction: true,
    reason: 'not_implemented',
    error: '${toolId}:${action} is not implemented yet.',
  };
};
`;

const renderGeneratedActionIndex = (
  actions: Array<{ action: string; fileBase: string; handlerName: string }>
) => {
  const importLines = actions.map(
    entry => `import { ${entry.handlerName} } from './${entry.fileBase}';`
  );
  const mappingLines = actions.map(entry => `  ${JSON.stringify(entry.action)}: ${entry.handlerName},`);
  const actionList = actions.map(entry => JSON.stringify(entry.action)).join(', ');

  return `import type { GeneratedActionHandler } from './types';
${importLines.join('\n')}

export const GENERATED_ACTION_IDS = [${actionList}] as const;

export const GENERATED_ACTION_HANDLERS: Record<string, GeneratedActionHandler> = {
${mappingLines.join('\n')}
};
`;
};

const listCustomWebToolDirs = (): string[] => {
  if (!fs.existsSync(webToolsRoot)) return [];
  return fs
    .readdirSync(webToolsRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith('custom_web_'))
    .map(entry => path.join(webToolsRoot, entry.name))
    .sort((a, b) => a.localeCompare(b));
};

const run = () => {
  const toolDirs = listCustomWebToolDirs();
  let filesWritten = 0;
  const reportLines: string[] = [
    '# Custom Web Action Schema Proposals',
    '',
    'Auto-generated. Do not edit manually.',
    '',
    `Generated at: ${new Date().toISOString()}`,
    '',
  ];

  for (const toolDir of toolDirs) {
    const specPath = path.join(toolDir, 'spec.openapi.json');
    if (!fs.existsSync(specPath)) continue;

    const spec = readJson(specPath);
    if (spec?.['x-aglit-action-contract-source'] === 'google-discovery') {
      reportLines.push(`## ${path.basename(toolDir)}`);
      reportLines.push('');
      reportLines.push('- skipped: managed by google discovery contract generator');
      reportLines.push('');
      continue;
    }
    const toolId = path.basename(toolDir);
    const inputPointer =
      typeof spec['x-tool-input-schema'] === 'string'
        ? spec['x-tool-input-schema']
        : '#/components/schemas/ToolInput';
    const outputPointer =
      typeof spec['x-tool-output-schema'] === 'string'
        ? spec['x-tool-output-schema']
        : '#/components/schemas/ToolOutput';
    const inputSchema = resolvePointer(spec, inputPointer);
    const outputSchema = resolvePointer(spec, outputPointer);
    const actions = getActionEnum(inputSchema);
    if (actions.length === 0) continue;

    const generatedActionsDir = path.join(toolDir, 'actions', 'generated');
    fs.mkdirSync(generatedActionsDir, { recursive: true });

    const typesPath = path.join(generatedActionsDir, 'types.ts');
    if (writeTextIfChanged(typesPath, renderGeneratedActionTypes())) {
      filesWritten += 1;
    }

    const generatedEntries: Array<{ action: string; fileBase: string; handlerName: string }> = [];
    const perActionSchemas: Record<string, any> = {};
    const inputSchemasByAction: Record<string, any> = {};
    const outputSchemasByAction: Record<string, any> = {};

    for (const action of actions) {
      const fileBase = toKebab(action);
      const handlerName = `run${toPascal(action)}Action`;
      generatedEntries.push({ action, fileBase, handlerName });

      const actionPath = path.join(generatedActionsDir, `${fileBase}.ts`);
      const actionSource = renderGeneratedActionStub(toolId, action, handlerName);
      if (writeTextIfChanged(actionPath, actionSource)) {
        filesWritten += 1;
      }

      const inputForAction = buildPerActionInputSchema(toolId, inputSchema, action);
      const outputForAction = buildPerActionOutputSchema(toolId, outputSchema, action);
      inputSchemasByAction[action] = inputForAction;
      outputSchemasByAction[action] = outputForAction;
      perActionSchemas[action] = {
        inputSchema: inputForAction,
        outputSchema: outputForAction,
        // Backwards-compatible aliases.
        input: inputForAction,
        output: outputForAction,
      };
    }

    const generatedIndexPath = path.join(generatedActionsDir, 'index.ts');
    if (writeTextIfChanged(generatedIndexPath, renderGeneratedActionIndex(generatedEntries))) {
      filesWritten += 1;
    }

    const actionSchemaPath = path.join(toolDir, 'action-schemas.generated.json');
    const actionSchemaContent = JSON.stringify(
      {
        toolId,
        generatedAt: new Date().toISOString(),
        sourceSpec: 'spec.openapi.json',
        inputSchemaPointer: inputPointer,
        outputSchemaPointer: outputPointer,
        inputSchema: MINIMAL_AI_WEB_TOOLS.has(toolId)
          ? buildMinimalAiTopLevelInputSchema(actions)
          : inputSchema,
        outputSchema: MINIMAL_AI_WEB_TOOLS.has(toolId) ? buildMinimalAiOutputSchema() : outputSchema,
        inputSchemasByAction,
        outputSchemasByAction,
        actions: perActionSchemas,
        mcpFlattened: MINIMAL_AI_WEB_TOOLS.has(toolId),
      },
      null,
      2
    );
    if (writeTextIfChanged(actionSchemaPath, `${actionSchemaContent}\n`)) {
      filesWritten += 1;
    }

    reportLines.push(`## ${toolId}`);
    reportLines.push('');
    reportLines.push(`Actions: ${actions.length}`);
    reportLines.push('');
    for (const action of actions) {
      const inputRequired = toRequiredList(perActionSchemas[action].inputSchema);
      const outputRequired = toRequiredList(perActionSchemas[action].outputSchema);
      reportLines.push(`- \`${action}\``);
      reportLines.push(
        `  input.required: ${inputRequired.length > 0 ? inputRequired.join(', ') : '(none)'}`
      );
      reportLines.push(
        `  output.required: ${outputRequired.length > 0 ? outputRequired.join(', ') : '(none)'}`
      );
    }
    reportLines.push('');
  }

  if (writeTextIfChanged(aggregatedReportPath, `${reportLines.join('\n')}\n`)) {
    filesWritten += 1;
  }

  console.log(
    `Generated custom web action contracts for ${toolDirs.length} tool directories. Files written: ${filesWritten}`
  );
};

run();
