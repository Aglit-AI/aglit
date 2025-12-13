#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const yaml = require('yaml');

const rootDir = path.resolve(__dirname, '..');
const openApiPath = path.join(rootDir, 'packages/types/schema/tools-api.openapi.yaml');
const toolSchemasDir = path.join(rootDir, 'packages/types/schema/tool-schemas');
const typeOutputPath = path.join(rootDir, 'packages/types/src/generated/tool-builder-input.ts');
const toolSchemaOutputPath = path.join(rootDir, 'packages/types/src/generated/tool-schemas.ts');
const referenceTargets = [
  path.join(rootDir, 'packages/desktop-app/src/generated/tool-interface-reference.ts'),
  path.join(rootDir, 'packages/desktop-app/api/src/generated/tool-interface-reference.ts')
];

const optional = (property, schema) => !((schema.required || []).includes(property));

const buildType = (schema, schemas) => {
  if (!schema) return 'unknown';
  if (schema.$ref) {
    const name = schema.$ref.split('/').pop();
    if (schemas[name]) {
      return name;
    }
    return 'unknown';
  }
  if (schema.const) {
    return JSON.stringify(schema.const);
  }
  if (Array.isArray(schema.enum)) {
    return schema.enum.map(v => JSON.stringify(v)).join(' | ');
  }
  if (schema.type === 'array') {
    return `${buildType(schema.items || { type: 'unknown' }, schemas)}[]`;
  }
  if (schema.type === 'object') {
    if (schema.properties) {
      const lines = Object.entries(schema.properties).map(([key, value]) => {
        const desc = value.description ? `  /** ${value.description.split('\n')[0]} */\n` : '';
        const suffix = optional(key, schema) ? '?' : '';
        return `${desc}  ${key}${suffix}: ${buildType(value, schemas)};`;
      }).join('\n');
      return `{\n${lines}\n}`;
    }
    if (schema.additionalProperties) {
      return `Record<string, ${buildType(schema.additionalProperties, schemas)}>`;
    }
    return 'Record<string, unknown>';
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    return 'number';
  }
  if (schema.type === 'boolean') {
    return 'boolean';
  }
  return 'string';
};

const buildInterface = (name, schema, schemas) => {
  const lines = [];
  if (schema.description) {
    lines.push('/**');
    schema.description.split('\n').forEach(line => {
      lines.push(` * ${line}`);
    });
    lines.push(' */');
  }
  lines.push(`export interface ${name} {`);
  const props = schema.properties || {};
  Object.entries(props).forEach(([key, value]) => {
    if (value.description) {
      lines.push(`  /** ${value.description.split('\n')[0]} */`);
    }
    lines.push(`  ${key}${optional(key, schema) ? '?' : ''}: ${buildType(value, schemas)};`);
  });
  lines.push('}');
  return lines.join('\n');
};

const buildReferenceBlock = (name, schema, schemas) => {
  const lines = [];
  lines.push(`interface ${name} {`);
  const props = schema.properties || {};
  Object.entries(props).forEach(([key, value]) => {
    const desc = value.description ? `  // ${value.description.split('\n')[0]}\n` : '';
    lines.push(`${desc}  ${key}${optional(key, schema) ? '?' : ''}: ${buildType(value, schemas)};`);
  });
  lines.push('}');
  return lines.join('\n');
};

const schemaToJsonExample = (schema, indent = 0) => {
  const spaces = '  '.repeat(indent);
  if (!schema) return 'null';

  if (schema.type === 'object') {
    const props = schema.properties || {};
    const lines = Object.entries(props).map(([key, value]) => {
      const val = schemaToJsonExample(value, indent + 1);
      return `${spaces}  "${key}": ${val}`;
    });
    return `{\n${lines.join(',\n')}\n${spaces}}`;
  }
  if (schema.type === 'array') {
    const itemExample = schemaToJsonExample(schema.items || { type: 'string' }, indent + 1);
    return `[\n${spaces}  ${itemExample}\n${spaces}]`;
  }
  if (schema.type === 'integer' || schema.type === 'number') {
    return schema.example ?? schema.default ?? '0';
  }
  if (schema.type === 'boolean') {
    return schema.example ?? schema.default ?? 'true';
  }
  return `"${schema.example || schema.description?.split(' ')[0] || 'value'}"`;
};

const generateOutputSchemaMarkdown = (outputPatterns) => {
  const sections = [];

  const formatSection = (title, pattern) => {
    if (!pattern || !pattern.examples) return '';

    const lines = [`## ${title}\n`];
    if (pattern.description) {
      lines.push(pattern.description.trim() + '\n');
    }

    for (const example of pattern.examples) {
      lines.push(`### ${example.name}\n`);
      lines.push('```json');
      lines.push(JSON.stringify(example.schema, null, 2));
      lines.push('```\n');
      lines.push('**Example output:**\n');
      lines.push('```json');
      lines.push(schemaToJsonExample(example.schema));
      lines.push('```\n');
    }

    return lines.join('\n');
  };

  sections.push(formatSection('Shell Tool Output Schemas', outputPatterns.shellToolOutput));
  sections.push(formatSection('Browser Tool Output Schemas', outputPatterns.browserToolOutput));
  sections.push(formatSection('Desktop App Tool Output Schemas', outputPatterns.desktopAppToolOutput));
  sections.push(formatSection('MCP Tool Output Schemas', outputPatterns.mcpToolOutput));
  sections.push(formatSection('File Tool Output Schemas', outputPatterns.fileToolOutput));
  sections.push(formatSection('Terminal Tool Output Schemas', outputPatterns.terminalToolOutput));
  sections.push(formatSection('App Tool Output Schemas', outputPatterns.appToolOutput));
  sections.push(formatSection('System Tool Output Schemas', outputPatterns.systemToolOutput));
  sections.push(formatSection('Code Debugger Tool Output Schemas', outputPatterns.codeDebuggerToolOutput));

  return sections.filter(Boolean).join('\n---\n\n');
};

const generateOutputs = () => {
  if (!fs.existsSync(openApiPath)) {
    console.error('[tool-interface-sync] OpenAPI spec missing:', openApiPath);
    return;
  }

  const openApiContent = fs.readFileSync(openApiPath, 'utf-8');
  const openApi = yaml.parse(openApiContent);
  const schemas = openApi.components?.schemas || {};

  const header = `// Auto-generated from packages/types/schema/tools-api.openapi.yaml. Do not edit manually.
import type { ToolInputSchema, ToolOutputSchema } from '../tools/tools';
`;

  // Build interfaces for key schemas
  // Note: ToolInputSchema and ToolOutputSchema are excluded because they already exist
  // in packages/types/src/tools/tools.ts with slightly different definitions
  const keySchemas = [
    'ToolSummary',
    'ToolRecord',
    'CreateToolRequest',
    'UpdateToolRequest',
    'ParameterSchema',
    'ToolBody',
    'ToolSecurity',
    'ToolTestCase',
    'ToolExecutionRequest',
    'ToolExecutionResponse',
    'JsonRpcError'
  ];

  const typeBlocks = keySchemas
    .filter(name => schemas[name])
    .map(name => buildInterface(name, schemas[name], schemas));

  // Build ToolBuilderRequest from CreateToolRequest.tool for backwards compatibility
  const createToolSchema = schemas.CreateToolRequest;
  const toolSchema = createToolSchema?.properties?.tool;
  if (toolSchema) {
    typeBlocks.push(buildInterface('ToolBuilderRequest', toolSchema, schemas));
  }

  // Export schemas as const objects for runtime use
  const baseSchema = {
    $schema: 'http://json-schema.org/draft-07/schema#',
    title: 'ToolBuilderRequest',
    description: 'Inputs accepted by the Create Tool and Update Tool operations.',
    type: 'object',
    properties: toolSchema?.properties || {},
    required: toolSchema?.required || []
  };

  const createSchema = {
    ...baseSchema,
    required: ['name', 'description', 'categories', 'type'],
    additionalProperties: false
  };

  const updateSchema = {
    ...baseSchema,
    required: ['id'],
    additionalProperties: false
  };

  // Extract tool-type specific output patterns
  const outputPatterns = openApi['x-output-schema-patterns'] ||
    openApi.components?.['x-output-schema-patterns'] || {};

  const typePayload = `${header}${typeBlocks.join('\n\n')}\n\n` +
    `export const TOOL_BUILDER_INPUT_SCHEMA = ${JSON.stringify(baseSchema, null, 2)} as const;\n\n` +
    `export const CREATE_TOOL_INPUT_SCHEMA = ${JSON.stringify(createSchema, null, 2)} as const;\n\n` +
    `export const UPDATE_TOOL_INPUT_SCHEMA = ${JSON.stringify(updateSchema, null, 2)} as const;\n\n` +
    `export const SHELL_TOOL_OUTPUT_PATTERNS = ${JSON.stringify(outputPatterns.shellToolOutput || {}, null, 2)} as const;\n\n` +
    `export const BROWSER_TOOL_OUTPUT_PATTERNS = ${JSON.stringify(outputPatterns.browserToolOutput || {}, null, 2)} as const;\n\n` +
    `export const DESKTOP_APP_TOOL_OUTPUT_PATTERNS = ${JSON.stringify(outputPatterns.desktopAppToolOutput || {}, null, 2)} as const;\n\n` +
    `export const MCP_TOOL_OUTPUT_PATTERNS = ${JSON.stringify(outputPatterns.mcpToolOutput || {}, null, 2)} as const;\n\n` +
    `export const FILE_TOOL_OUTPUT_PATTERNS = ${JSON.stringify(outputPatterns.fileToolOutput || {}, null, 2)} as const;\n\n` +
    `export const TERMINAL_TOOL_OUTPUT_PATTERNS = ${JSON.stringify(outputPatterns.terminalToolOutput || {}, null, 2)} as const;\n\n` +
    `export const APP_TOOL_OUTPUT_PATTERNS = ${JSON.stringify(outputPatterns.appToolOutput || {}, null, 2)} as const;\n\n` +
    `export const SYSTEM_TOOL_OUTPUT_PATTERNS = ${JSON.stringify(outputPatterns.systemToolOutput || {}, null, 2)} as const;\n\n` +
    `export const CODE_DEBUGGER_TOOL_OUTPUT_PATTERNS = ${JSON.stringify(outputPatterns.codeDebuggerToolOutput || {}, null, 2)} as const;\n`;

  fs.mkdirSync(path.dirname(typeOutputPath), { recursive: true });
  fs.writeFileSync(typeOutputPath, typePayload, 'utf-8');

  // Generate reference blocks for UI display
  const referenceBlocks = keySchemas
    .filter(name => schemas[name])
    .map(name => buildReferenceBlock(name, schemas[name], schemas));

  if (toolSchema) {
    referenceBlocks.push(buildReferenceBlock('ToolBuilderRequest', toolSchema, schemas));
  }

  const referencePayload = `// Auto-generated from packages/types/schema/tools-api.openapi.yaml. Do not edit manually.\nexport const TOOL_INTERFACE_REFERENCE = ${JSON.stringify(referenceBlocks.join('\n\n'))};\n`;
  referenceTargets.forEach(target => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, referencePayload, 'utf-8');
  });

  // Generate markdown documentation for output schemas
  const mdOutputPath = path.join(rootDir, 'packages/desktop-app/src/generated/output-schema-reference.ts');
  const outputSchemaMarkdown = generateOutputSchemaMarkdown(outputPatterns);
  const mdPayload = `// Auto-generated from packages/types/schema/tools-api.openapi.yaml. Do not edit manually.\nexport const OUTPUT_SCHEMA_REFERENCE = ${JSON.stringify(outputSchemaMarkdown)};\n`;
  fs.mkdirSync(path.dirname(mdOutputPath), { recursive: true });
  fs.writeFileSync(mdOutputPath, mdPayload, 'utf-8');

  console.log('[tool-interface-sync] Generated tool builder interface and reference from OpenAPI spec.');
};

/**
 * Generate per-tool schema types and schema map from YAML files
 */
const generateToolSchemas = () => {
  if (!fs.existsSync(toolSchemasDir)) {
    console.log('[tool-interface-sync] Tool schemas directory not found, skipping:', toolSchemasDir);
    return;
  }

  const schemaFiles = fs.readdirSync(toolSchemasDir).filter(f => f.endsWith('.yaml'));
  if (schemaFiles.length === 0) {
    console.log('[tool-interface-sync] No tool schema YAML files found');
    return;
  }

  const allTools = {};
  const providerSchemas = {};

  for (const file of schemaFiles) {
    const filePath = path.join(toolSchemasDir, file);
    const content = fs.readFileSync(filePath, 'utf-8');
    const parsed = yaml.parse(content);
    const providerName = file.replace('.yaml', '');
    providerSchemas[providerName] = {};

    for (const [toolId, toolDef] of Object.entries(parsed)) {
      if (!toolDef || typeof toolDef !== 'object') continue;

      allTools[toolId] = {
        displayName: toolDef.displayName || toolId,
        inputSchema: toolDef.inputSchema || null,
        outputSchema: toolDef.outputSchema || null,
        provider: providerName
      };
      providerSchemas[providerName][toolId] = allTools[toolId];
    }
  }

  // Generate TypeScript for input/output schemas
  const lines = [
    '// Auto-generated from packages/types/schema/tool-schemas/*.yaml. Do not edit manually.',
    '',
    'export interface ToolSchemaDefinition {',
    '  displayName: string;',
    '  inputSchema: Record<string, any> | null;',
    '  outputSchema: Record<string, any> | null;',
    '  provider: string;',
    '}',
    '',
    '/**',
    ' * Schema map for all first-party tools, organized by tool ID.',
    ' * Use getToolSchema(toolId) to look up schemas at runtime.',
    ' */',
    `export const TOOL_SCHEMAS: Record<string, ToolSchemaDefinition> = ${JSON.stringify(allTools, null, 2)};`,
    '',
    '/**',
    ' * Schema map organized by provider.',
    ' */',
    `export const TOOL_SCHEMAS_BY_PROVIDER: Record<string, Record<string, ToolSchemaDefinition>> = ${JSON.stringify(providerSchemas, null, 2)};`,
    '',
    '/**',
    ' * Get the schema definition for a tool by ID.',
    ' */',
    'export const getToolSchema = (toolId: string): ToolSchemaDefinition | undefined => {',
    '  return TOOL_SCHEMAS[toolId];',
    '};',
    '',
    '/**',
    ' * Get all tool schemas for a provider.',
    ' */',
    'export const getToolSchemasByProvider = (provider: string): Record<string, ToolSchemaDefinition> | undefined => {',
    '  return TOOL_SCHEMAS_BY_PROVIDER[provider];',
    '};',
    '',
    '/**',
    ' * List of all tool IDs with schemas.',
    ' */',
    `export const TOOL_IDS_WITH_SCHEMAS: string[] = ${JSON.stringify(Object.keys(allTools))};`,
    '',
    '/**',
    ' * List of all providers with schemas.',
    ' */',
    `export const PROVIDERS_WITH_SCHEMAS: string[] = ${JSON.stringify(Object.keys(providerSchemas))};`,
    ''
  ];

  fs.mkdirSync(path.dirname(toolSchemaOutputPath), { recursive: true });
  fs.writeFileSync(toolSchemaOutputPath, lines.join('\n'), 'utf-8');

  console.log(`[tool-interface-sync] Generated tool schemas for ${Object.keys(allTools).length} tools from ${schemaFiles.length} provider files.`);
};

const run = () => {
  generateOutputs();
  generateToolSchemas();
  if (process.argv.includes('--watch')) {
    console.log('[tool-interface-sync] Watching for changes...');
    let timeout = null;
    const debounced = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => {
        generateOutputs();
        generateToolSchemas();
      }, 50);
    };
    fs.watch(openApiPath, debounced);
    // Also watch the tool-schemas directory
    if (fs.existsSync(toolSchemasDir)) {
      fs.watch(toolSchemasDir, debounced);
    }
  }
};

run();
