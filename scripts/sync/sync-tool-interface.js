#!/usr/bin/env node

const fs = require('fs');
const { booleanSchemaType } = require('./boolean-schema-type');
const { writeFileIfChanged } = require('./write-file-if-changed');
const path = require('path');
const yaml = require('./types-tooling.cjs').load('yaml');

const rootDir = path.resolve(__dirname, '..', '..');
const openApiPath = path.join(rootDir, 'packages/types/schema/tools-api.openapi.yaml');
const toolSchemasDir = path.join(rootDir, 'packages/types/schema/tool-schemas');
const typeOutputPath = path.join(rootDir, 'packages/types/src/generated/tool-builder-input.ts');
const toolSchemaOutputPath = path.join(rootDir, 'packages/types/src/generated/tool-schemas.ts');
const toolDisplayMetadataOutputPath = path.join(rootDir, 'packages/types/src/generated/tool-display-metadata.ts');
const referenceTargets = [
  path.join(rootDir, 'packages/runtime-ui/src/generated/tool-interface-reference.ts'),
  path.join(rootDir, 'packages/desktop-app/api/src/generated/tool-interface-reference.ts'),
];
const disabledProviderSchemaFiles = new Set([]);

// Presentation metadata only: never flatten or rewrite execution validation.
const readableActionName = action => String(action)
  .replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ')
  .replace(/\b(api|mcp|ssh|url|id|vm|js|pdf|ios)\b/gi, word =>
    word.toLowerCase() === 'ios' ? 'iOS' : word.toUpperCase())
  .replace(/^./, letter => letter.toUpperCase());
const collectActionDisplayNames = (schema, overrides = {}, toolDisplayName) => {
  const names = {};
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    const field = node.properties?.action;
    for (const action of field?.const ? [field.const] : field?.enum || []) {
      const presentation = field.x_aglit_ai_action_presentation?.[action];
      const explicit = overrides[action] || presentation?.actionLabel || presentation?.displayName;
      names[action] = typeof explicit === 'string' && explicit.trim() && explicit !== toolDisplayName
        ? explicit.trim() : readableActionName(action);
    }
    for (const key of ['oneOf', 'anyOf', 'allOf']) for (const branch of node[key] || []) visit(branch);
  };
  visit(schema);
  return names;
};

const applyActionDisplayNames = (schema, names) => {
  if (!schema || typeof schema !== 'object') return;
  const field = schema.properties?.action;
  for (const action of field?.const ? [field.const] : field?.enum || []) {
    field.x_aglit_ai_action_presentation ||= {};
    const current = field.x_aglit_ai_action_presentation[action] || {};
    field.x_aglit_ai_action_presentation[action] = {
      ...current, actionLabel: current.actionLabel || names[action],
    };
  }
  for (const key of ['oneOf', 'anyOf', 'allOf'])
    for (const branch of schema[key] || []) applyActionDisplayNames(branch, names);
};

const optional = (property, schema) => !(schema.required || []).includes(property);

const buildType = (schema, schemas) => {
  const booleanType = booleanSchemaType(schema);
  if (booleanType) return booleanType;
  if (!schema) return 'unknown';
  if (Array.isArray(schema.type) && schema.type.length > 0) {
    const variants = Array.from(
      new Set(schema.type.map(type => buildType({ ...schema, type }, schemas)))
    );
    return variants.join(' | ');
  }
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
    return `Array<${buildType(schema.items || { type: 'unknown' }, schemas)}>`;
  }
  if (schema.type === 'object') {
    if (schema.properties) {
      const lines = Object.entries(schema.properties)
        .map(([key, value]) => {
          const desc = value.description ? `  /** ${value.description.split('\n')[0]} */\n` : '';
          const suffix = optional(key, schema) ? '?' : '';
          return `${desc}  ${key}${suffix}: ${buildType(value, schemas)};`;
        })
        .join('\n');

      const recordType = schema.additionalProperties
        ? schema.additionalProperties === true
          ? 'Record<string, unknown>'
          : `Record<string, ${buildType(schema.additionalProperties, schemas)}>`
        : null;

      if (recordType) {
        return `${recordType} & {\n${lines}\n}`;
      }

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
  if (schema.type === 'null') {
    return 'null';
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

const generateOutputSchemaMarkdown = outputPatterns => {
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
  sections.push(
    formatSection('Desktop App Tool Output Schemas', outputPatterns.desktopAppToolOutput)
  );
  sections.push(formatSection('MCP Tool Output Schemas', outputPatterns.mcpToolOutput));
  sections.push(formatSection('File Tool Output Schemas', outputPatterns.fileToolOutput));
  sections.push(formatSection('Terminal Tool Output Schemas', outputPatterns.terminalToolOutput));
  sections.push(formatSection('App Tool Output Schemas', outputPatterns.appToolOutput));
  sections.push(formatSection('System Tool Output Schemas', outputPatterns.systemToolOutput));
  sections.push(
    formatSection('Code Debugger Tool Output Schemas', outputPatterns.codeDebuggerToolOutput)
  );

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
    'JsonRpcError',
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
    required: toolSchema?.required || [],
  };

  const createSchema = {
    ...baseSchema,
    required: ['name', 'description', 'categories', 'type'],
    additionalProperties: false,
  };

  const updateSchema = {
    ...baseSchema,
    required: ['id'],
    additionalProperties: false,
  };

  // Extract tool-type specific output patterns
  const outputPatterns =
    openApi['x-output-schema-patterns'] || openApi.components?.['x-output-schema-patterns'] || {};

  const typePayload =
    `${header}${typeBlocks.join('\n\n')}\n\n` +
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
  writeFileIfChanged(typeOutputPath, typePayload, 'utf-8');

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
    writeFileIfChanged(target, referencePayload, 'utf-8');
  });

  // Generate agent interface reference from agent.yaml
  const agentSchemaPath = path.join(toolSchemasDir, 'system/agent.yaml');
  if (fs.existsSync(agentSchemaPath)) {
    try {
      const agentYaml = fs.readFileSync(agentSchemaPath, 'utf-8');
      const agentSchema = yaml.parse(agentYaml);
      const outputDefs = agentSchema?.p1_agent?.outputSchema?.$defs || {};

      // Build agent reference blocks from shared types in outputSchema.$defs
      const agentSchemaNames = [
        'AgentToolContext',
        'P1AgentExamplePhrase',
        'AgentAssetDef',
        'AgentConfigDef',
      ];
      const agentReferenceBlocks = agentSchemaNames
        .filter(name => outputDefs[name])
        .map(name => buildReferenceBlock(name, outputDefs[name], outputDefs));

      const agentReferencePayload = `// Auto-generated from packages/types/schema/tool-schemas/system/agent.yaml. Do not edit manually.\nexport const AGENT_INTERFACE_REFERENCE = ${JSON.stringify(agentReferenceBlocks.join('\n\n'))};\n`;
      const agentReferenceTargets = [
        path.join(rootDir, 'packages/runtime-ui/src/generated/agent-interface-reference.ts'),
        path.join(rootDir, 'packages/desktop-app/api/src/generated/agent-interface-reference.ts'),
      ];
      agentReferenceTargets.forEach(target => {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        writeFileIfChanged(target, agentReferencePayload, 'utf-8');
      });
    } catch (err) {
      console.warn(
        '[tool-interface-sync] Failed to generate agent interface reference:',
        err.message
      );
    }
  }

  // Generate markdown documentation for output schemas
  const mdOutputPath = path.join(
    rootDir,
    'packages/runtime-ui/src/generated/output-schema-reference.ts'
  );
  const outputSchemaMarkdown = generateOutputSchemaMarkdown(outputPatterns);
  const mdPayload = `// Auto-generated from packages/types/schema/tools-api.openapi.yaml. Do not edit manually.\nexport const OUTPUT_SCHEMA_REFERENCE = ${JSON.stringify(outputSchemaMarkdown)};\n`;
  fs.mkdirSync(path.dirname(mdOutputPath), { recursive: true });
  writeFileIfChanged(mdOutputPath, mdPayload, 'utf-8');

  console.log(
    '[tool-interface-sync] Generated tool builder interface and reference from OpenAPI spec.'
  );
};

/**
 * Convert a tool ID to a PascalCase type name
 * e.g., p1_system_list_browser_profiles -> P1SystemListBrowserProfiles
 * e.g., p1_browser-debugger_add_breakpoint -> P1BrowserDebuggerAddBreakpoint
 */
const toolIdToTypeName = toolId => {
  return toolId
    .split(/[_-]/) // Split on underscores AND hyphens
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
};

// Runtime schemas resolve references while retaining union constraints.

/**
 * Convert JSON Schema to TypeScript type string
 * Handles $ref, arrays, objects, primitives, enums, and union/intersection types
 */
// Names that are likely to be local/variant types (will be prefixed per-tool)
const { resolveToolSchemaReference } = require('./tool-schema-reference');

const isLocalDefName = name => {
  return /^(List|Get|Create|Update|Delete|Clone|Status|Launch|Close|Cancel|Search|Integrate|Add|Mark|View|Running|Windows|Capture|Record|Rollback|Test|Metrics|OAuth|Reconnect|Enable|Disable|Import|Export|Activate|Deactivate|Start|Stop|Error).*?(Input|Output)$/.test(
    name
  );
};

const isRequiredOnlyObjectConstraint = schema => {
  if (!schema || typeof schema !== 'object') return false;
  if (!Array.isArray(schema.required) || schema.required.length === 0) return false;
  return (
    schema.type === undefined &&
    (schema.properties === undefined ||
      Object.values(schema.properties).every(
        property =>
          property &&
          typeof property === 'object' &&
          Object.keys(property).every(key => key === 'const')
      )) &&
    schema.$ref === undefined &&
    schema.oneOf === undefined &&
    schema.anyOf === undefined &&
    schema.allOf === undefined
  );
};

const resolveObjectConstraintUnions = (schema, unionKey) => {
  const variants = schema?.[unionKey];
  if (!Array.isArray(variants) || variants.length === 0) return null;
  if (schema.type !== 'object' || !schema.properties) return null;
  if (!variants.every(isRequiredOnlyObjectConstraint)) return null;

  const baseRequired = Array.isArray(schema.required) ? schema.required : [];
  return variants.map(variant => {
    const mergedRequired = Array.from(new Set([...baseRequired, ...variant.required]));
    const properties = { ...schema.properties };
    for (const [key, refinement] of Object.entries(variant.properties || {})) {
      properties[key] = { ...properties[key], ...refinement };
    }
    const normalized = { ...schema, properties, [unionKey]: undefined, required: mergedRequired };
    return normalized;
  });
};

const jsonSchemaToTs = (schema, defs = {}, indent = 0, toolId = null) => {
  const booleanType = booleanSchemaType(schema);
  if (booleanType) return booleanType;
  if (!schema) return 'unknown';

  if (Array.isArray(schema.type) && schema.type.length > 0) {
    const variants = Array.from(
      new Set(schema.type.map(type => jsonSchemaToTs({ ...schema, type }, defs, indent, toolId)))
    );
    return variants.join(' | ');
  }

  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    const normalized = resolveObjectConstraintUnions(schema, 'oneOf');
    if (normalized) {
      return normalized.map(variant => jsonSchemaToTs(variant, defs, indent, toolId)).join(' | ');
    }
    return schema.oneOf.map(variant => jsonSchemaToTs(variant, defs, indent, toolId)).join(' | ');
  }

  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    const normalized = resolveObjectConstraintUnions(schema, 'anyOf');
    if (normalized) {
      return normalized.map(variant => jsonSchemaToTs(variant, defs, indent, toolId)).join(' | ');
    }
    return schema.anyOf.map(variant => jsonSchemaToTs(variant, defs, indent, toolId)).join(' | ');
  }

  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    // allOf constrains its sibling fields; it does not replace them. Runtime-only
    // conditions (if/then/not) have no TS shape and must not erase those fields.
    const { allOf, ...base } = schema;
    const types = [base, ...allOf]
      .map(variant => jsonSchemaToTs(variant, defs, indent, toolId))
      .filter(type => type !== 'unknown');
    return types.length ? types.map(type => `(${type})`).join(' & ') : 'unknown';
  }

  // Named references stay named; property pointers keep their actual nested shape.
  if (schema.$ref) {
    const referenceName = schema.$ref.split('/').pop();
    const prefixedName =
      toolId && isLocalDefName(referenceName)
        ? `${toolIdToTypeName(toolId)}_${referenceName}`
        : undefined;
    const resolved = resolveToolSchemaReference(schema.$ref, defs, prefixedName);
    return resolved.nested ? jsonSchemaToTs(resolved.schema, defs, indent, toolId) : resolved.name;
  }

  // Handle enums
  if (Array.isArray(schema.enum)) {
    return schema.enum.map(v => JSON.stringify(v)).join(' | ');
  }

  // Handle const
  if (schema.const !== undefined) {
    return JSON.stringify(schema.const);
  }

  // Handle arrays
  if (schema.type === 'array') {
    const itemType = jsonSchemaToTs(schema.items || {}, defs, indent, toolId);
    return `Array<${itemType}>`;
  }

  // Handle objects
  if (schema.type === 'object') {
    if (schema.properties) {
      const required = schema.required || [];
      const spaces = '  '.repeat(indent + 1);
      const closingSpaces = '  '.repeat(indent);
      const props = Object.entries(schema.properties).map(([key, propSchema]) => {
        const isOptional = !required.includes(key);
        const propType = jsonSchemaToTs(propSchema, defs, indent + 1, toolId);
        const desc = propSchema.description
          ? `/** ${propSchema.description.split('\n')[0]} */\n${spaces}`
          : '';
        return `${desc}${key}${isOptional ? '?' : ''}: ${propType};`;
      });
      const objectType = `{\n${spaces}${props.join(`\n${spaces}`)}\n${closingSpaces}}`;

      if (schema.additionalProperties) {
        const recordType =
          schema.additionalProperties === true
            ? 'Record<string, unknown>'
            : `Record<string, ${jsonSchemaToTs(schema.additionalProperties, defs, indent, toolId)}>`;
        return `${recordType} & ${objectType}`;
      }

      return objectType;
    }
    if (schema.additionalProperties) {
      const valueType = jsonSchemaToTs(schema.additionalProperties, defs, indent, toolId);
      return `Record<string, ${valueType}>`;
    }
    return 'Record<string, unknown>';
  }

  // Handle primitives
  if (schema.type === 'string') return 'string';
  if (schema.type === 'number' || schema.type === 'integer') return 'number';
  if (schema.type === 'boolean') return 'boolean';
  if (schema.type === 'null') return 'null';

  // Ignore nullable in tool schemas (prefer undefined via optional properties)
  if (schema.nullable) {
    return jsonSchemaToTs({ ...schema, nullable: undefined }, defs, indent, toolId);
  }

  return 'unknown';
};

/**
 * Generate TypeScript interface from JSON Schema
 * Handles unions by generating type aliases
 * @param {string} name - Interface name
 * @param {object} schema - JSON Schema
 * @param {object} defs - All definitions
 * @param {string|null} toolId - Tool ID for resolving local refs
 */
const generateInterface = (name, schema, defs = {}, toolId = null) => {
  if (
    schema &&
    (Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf) || Array.isArray(schema.allOf))
  ) {
    return `export type ${name} = ${jsonSchemaToTs(schema, defs, 0, toolId)};`;
  }

  if (!schema || schema.type !== 'object') {
    return `export type ${name} = ${jsonSchemaToTs(schema, defs, 0, toolId)};`;
  }

  const required = schema.required || [];
  const props = schema.properties || {};
  const lines = [`export interface ${name} {`];

  for (const [key, propSchema] of Object.entries(props)) {
    const isOptional = !required.includes(key);
    const propType = jsonSchemaToTs(propSchema, defs, 1, toolId);
    if (propSchema.description) {
      lines.push(`  /** ${propSchema.description.split('\n')[0]} */`);
    }
    lines.push(`  ${key}${isOptional ? '?' : ''}: ${propType};`);
  }

  lines.push('}');
  return lines.join('\n');
};

/**
 * Generate per-tool schema types and schema map from YAML files
 */
const generateToolSchemas = () => {
  if (!fs.existsSync(toolSchemasDir)) {
    console.log(
      '[tool-interface-sync] Tool schemas directory not found, skipping:',
      toolSchemasDir
    );
    return;
  }

  const collectSchemaFiles = dir => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...collectSchemaFiles(fullPath));
      } else if (entry.isFile() && entry.name.endsWith('.yaml')) {
        const relative = path.relative(toolSchemasDir, fullPath).replace(/\\/g, '/');
        // system/agent.yaml is a reference schema used for agent docs generation.
        // The runnable p1_agent tool schema lives at agent/p1_agent.yaml.
        if (relative === 'system/agent.yaml' || disabledProviderSchemaFiles.has(relative)) {
          continue;
        }
        files.push(fullPath);
      }
    }
    return files;
  };

  const schemaFiles = collectSchemaFiles(toolSchemasDir);
  if (schemaFiles.length === 0) {
    console.log('[tool-interface-sync] No tool schema YAML files found');
    return;
  }

  const allTools = {};
  const runtimeTools = {};
  const providerSchemas = {};
  const allDefs = {}; // Collect all $defs from all files

  /**
   * Recursively resolves $ref references in a schema.
   * Gemini's function calling API doesn't support $ref, so we must inline them.
   * @param {object} schema - The schema to resolve
   * @param {object} defs - The definitions map (may contain prefixed names)
   * @param {Set} visited - Visited refs to detect circular references
   * @param {string|null} toolId - Optional tool ID for trying prefixed def names
   */
  const resolveRefs = (schema, defs, visited = new Set(), toolId = null) => {
    if (!schema || typeof schema !== 'object') return schema;

    // Resolve the full pointer. Unknown definitions are a build error, never an open object.
    if (schema.$ref) {
      const referenceName = schema.$ref.split('/').pop();
      const prefixedName =
        toolId && isLocalDefName(referenceName)
          ? `${toolIdToTypeName(toolId)}_${referenceName}`
          : undefined;
      const reference = resolveToolSchemaReference(schema.$ref, defs, prefixedName);
      if (visited.has(reference.key)) {
        return { type: 'object', description: `(circular reference to ${reference.key})` };
      }
      visited.add(reference.key);
      const resolved = resolveRefs(reference.schema, defs, visited, toolId);
      visited.delete(reference.key);
      const { $ref, ...rest } = schema;
      return { ...resolved, ...rest };
    }

    // Handle arrays
    if (Array.isArray(schema)) {
      return schema.map(item => resolveRefs(item, defs, visited, toolId));
    }

    // Handle objects recursively
    const result = {};
    for (const [key, value] of Object.entries(schema)) {
      if (key === '$defs') continue; // Skip definitions section
      result[key] = resolveRefs(value, defs, visited, toolId);
    }
    return result;
  };

  const mergeDefs = (target, source, toolId = null) => {
    if (!source || typeof source !== 'object') return;
    for (const [name, schema] of Object.entries(source)) {
      // If this is a local/variant type and we have a tool context, prefix it
      const effectiveName =
        toolId && isLocalDefName(name) ? `${toolIdToTypeName(toolId)}_${name}` : name;

      if (!target[effectiveName]) {
        target[effectiveName] = schema;
        continue;
      }
      const existing = JSON.stringify(target[effectiveName]);
      const incoming = JSON.stringify(schema);
      if (existing !== incoming) {
        // Keep the first definition to avoid breaking existing references.
        continue;
      }
    }
  };

  const collectDefsFromSchema = (schema, target, toolId = null, visited = new Set()) => {
    if (!schema || typeof schema !== 'object') return;
    if (visited.has(schema)) return;
    visited.add(schema);

    if (schema.$defs && typeof schema.$defs === 'object') {
      mergeDefs(target, schema.$defs, toolId);
    }

    if (Array.isArray(schema)) {
      schema.forEach(item => collectDefsFromSchema(item, target, toolId, visited));
      return;
    }

    for (const value of Object.values(schema)) {
      collectDefsFromSchema(value, target, toolId, visited);
    }
  };

  const exactSchemaForRuntime = (schema, defs, toolId = null) => {
    const resolved = resolveRefs(schema, defs, new Set(), toolId);
    const branches = resolved.oneOf || resolved.anyOf;
    // MCP requires an object at the root; preserve every branch constraint.
    return !resolved.type &&
      Array.isArray(branches) &&
      branches.every(branch => branch.type === 'object')
      ? { type: 'object', ...resolved }
      : resolved;
  };

  // First pass: collect all definitions (top-level and inline)
  // Local variant types (like CreateInput, ListOutput) get prefixed with tool name
  const schemaDocuments = new Map();
  const collectExternalComponents = require('./tool-schema-components').createComponentCollector(
    allDefs
  );
  for (const filePath of schemaFiles) {
    const content = fs.readFileSync(filePath, 'utf-8');
    const parsed = yaml.parse(content);

    // Skip empty or comment-only files
    if (!parsed || typeof parsed !== 'object') continue;

    schemaDocuments.set(filePath, parsed);

    // Collect top-level $defs (shared types, no tool prefix)
    if (parsed.$defs) {
      mergeDefs(allDefs, parsed.$defs, null);
    }

    for (const [toolId, toolDef] of Object.entries(parsed)) {
      if (!toolDef || typeof toolDef !== 'object') continue;
      if (toolId === '$defs') continue;
      // Collect per-tool $defs with tool prefix for local types
      if (toolDef.inputSchema) {
        collectDefsFromSchema(toolDef.inputSchema, allDefs, toolId);
      }
      if (toolDef.outputSchema) {
        collectDefsFromSchema(toolDef.outputSchema, allDefs, toolId);
      }
    }
  }

  // Resolve imports after every local definition is known, so name collisions fail closed.
  for (const [filePath, parsed] of schemaDocuments) collectExternalComponents(parsed, filePath);

  // Second pass: collect all tools
  for (const filePath of schemaFiles) {
    const content = fs.readFileSync(filePath, 'utf-8');
    const parsed = yaml.parse(content);

    // Skip empty or comment-only files
    if (!parsed || typeof parsed !== 'object') continue;

    const relativePath = path.relative(toolSchemasDir, filePath);
    const pathParts = relativePath.split(path.sep);
    const fileBaseName = path.basename(relativePath, '.yaml');
    const providerName =
      pathParts.length > 1
        ? fileBaseName.startsWith('p1_')
          ? fileBaseName
          : pathParts[0]
        : fileBaseName;

    // Do not reset provider groups when a provider has multiple schema files
    // (e.g. modular per-action defs in nested folders).
    for (const [toolId, toolDef] of Object.entries(parsed)) {
      if (!toolDef || typeof toolDef !== 'object') continue;
      if (toolId === '$defs') continue; // Skip definitions

      const inputSchema = toolDef.inputSchema || null;
      const outputSchema = toolDef.outputSchema || null;
      const runtimeInputSchema = inputSchema
        ? exactSchemaForRuntime(inputSchema, allDefs, toolId)
        : null;
      const runtimeOutputSchema = outputSchema
        ? exactSchemaForRuntime(outputSchema, allDefs, toolId)
        : null;
      const actionInputSchemas = {};
      const actionMapping = inputSchema?.discriminator?.mapping;
      if (actionMapping && typeof actionMapping === 'object') {
        for (const [action, reference] of Object.entries(actionMapping)) {
          if (typeof reference !== 'string') continue;
          const definitionName = reference.split('/').at(-1);
          const definition = definitionName ? allDefs[definitionName] : null;
          if (!definition) continue;
          // Execution validation must retain required-target alternatives and
          // literal constraints. Provider-facing flattening is presentation only.
          actionInputSchemas[action] = resolveRefs(
            definition,
            allDefs,
            new Set(),
            `${toolId}.${action}`
          );
        }
      }

      const actionDisplayNames = collectActionDisplayNames(runtimeInputSchema,
        toolDef.x_aglit_ai_action_display_names, toolDef.displayName);
      // Discriminator aliases can name an action whose schema shares another literal.
      for (const action of Object.keys(actionInputSchemas))
        actionDisplayNames[action] ||= toolDef.x_aglit_ai_action_display_names?.[action] || readableActionName(action);
      applyActionDisplayNames(runtimeInputSchema, actionDisplayNames);
      for (const schema of Object.values(actionInputSchemas))
        applyActionDisplayNames(schema, actionDisplayNames);

      allTools[toolId] = {
        displayName: toolDef.displayName || toolId,
        description: toolDef.description || undefined,
        categories: toolDef.categories || undefined,
        inputSchema,
        outputSchema,
        provider: providerName,
        isReadOnly: toolDef.x_aglit_ai_autoexecute ?? undefined,
        isRemoteMCPOnly: toolDef.isRemoteMCPOnly || false,
        isRetired: toolDef.x_aglit_ai_retired === true,
        replacementToolId: toolDef.x_aglit_ai_replacement_tool || undefined,
      };

      runtimeTools[toolId] = {
        displayName: toolDef.displayName || toolId,
        description: toolDef.description || undefined,
        categories: toolDef.categories || undefined,
        inputSchema: runtimeInputSchema,
        actionInputSchemas:
          Object.keys(actionInputSchemas).length > 0 ? actionInputSchemas : undefined,
        actionDisplayNames,
        outputSchema: runtimeOutputSchema,
        provider: providerName,
        isReadOnly: toolDef.x_aglit_ai_autoexecute ?? undefined,
        isRemoteMCPOnly: toolDef.isRemoteMCPOnly || false,
        isRetired: toolDef.x_aglit_ai_retired === true,
        replacementToolId: toolDef.x_aglit_ai_replacement_tool || undefined,
      };

      if (!providerSchemas[providerName]) {
        providerSchemas[providerName] = {};
      }
      providerSchemas[providerName][toolId] = allTools[toolId];
    }
  }

  // Generate TypeScript interfaces for shared definitions
  const defInterfaces = [];
  for (const [defName, defSchema] of Object.entries(allDefs)) {
    defInterfaces.push(generateInterface(defName, defSchema, allDefs));
  }

  // Back-compat aliases for historical variant names like P1Agent_ListInput.
  // New modular schemas may define variant names without the underscore
  // separator (e.g. P1AgentListInput); keep both names exported.
  const defAliasTypes = [];
  const allDefNames = new Set(Object.keys(allDefs));
  for (const toolId of Object.keys(allTools)) {
    const base = toolIdToTypeName(toolId);
    for (const defName of allDefNames) {
      if (!defName.startsWith(base)) continue;
      if (!/(Input|Output)$/.test(defName)) continue;
      if (defName.startsWith(`${base}_`)) continue;
      const suffix = defName.slice(base.length);
      if (!suffix) continue;
      const alias = `${base}_${suffix}`;
      if (allDefNames.has(alias)) continue;
      defAliasTypes.push(`export type ${alias} = ${defName};`);
    }
  }

  // Generate TypeScript interfaces for each tool's input/output
  const toolInterfaces = [];
  const toolMapEntries = [];

  for (const [toolId, toolDef] of Object.entries(allTools)) {
    const baseName = toolIdToTypeName(toolId);
    const inputName = `${baseName}Input`;
    const outputName = `${baseName}Output`;

    // Generate input interface (use schema with oneOf for proper TypeScript unions)
    // Pass toolId to resolve local $refs (like CreateInput) with proper prefix
    if (toolDef.inputSchema) {
      toolInterfaces.push(generateInterface(inputName, toolDef.inputSchema, allDefs, toolId));
    } else {
      toolInterfaces.push(`export type ${inputName} = Record<string, never>;`);
    }

    // Generate output interface
    if (toolDef.outputSchema) {
      toolInterfaces.push(generateInterface(outputName, toolDef.outputSchema, allDefs, toolId));
    } else {
      toolInterfaces.push(`export type ${outputName} = unknown;`);
    }

    // Add to tool map
    toolMapEntries.push(`  '${toolId}': { input: ${inputName}; output: ${outputName} };`);
  }

  // Generate the complete file
  const lines = [
    '// Auto-generated from packages/types/schema/tool-schemas/*.yaml. Do not edit manually.',
    '',
    '// =============================================================================',
    '// Shared Type Definitions',
    '// =============================================================================',
    '',
    ...defInterfaces,
    ...(defAliasTypes.length > 0 ? ['', ...defAliasTypes] : []),
    '',
    '// =============================================================================',
    '// Tool Input/Output Types',
    '// =============================================================================',
    '',
    ...toolInterfaces,
    '',
    '// =============================================================================',
    '// Tool Type Map (for type-safe executeTool)',
    '// =============================================================================',
    '',
    '/**',
    ' * Maps tool IDs to their strongly-typed input and output types.',
    ' * Use with executeTool for full type inference based on tool name.',
    ' *',
    ' * @example',
    ' * ```typescript',
    ' * // Type-safe tool execution',
    ' * const result = await executeTool<ToolTypeMap, "p1_system_list_browser_profiles">({',
    ' *   toolName: "p1_system_list_browser_profiles",',
    ' *   reason: "List profiles"',
    ' * });',
    ' * // result.data is typed as P1SystemListBrowserProfilesOutput',
    ' * ```',
    ' */',
    'export interface ToolTypeMap {',
    ...toolMapEntries,
    '}',
    '',
    '/** All tool IDs that have type definitions (with schemas) */',
    'export type TypedToolId = keyof ToolTypeMap;',
    '',
    '/** Get the input type for a tool by ID */',
    'export type ToolInput<T extends TypedToolId> = ToolTypeMap[T]["input"];',
    '',
    '/** Get the output type for a tool by ID */',
    'export type ToolOutput<T extends TypedToolId> = ToolTypeMap[T]["output"];',
    '',
    '/** Tool arguments for JSON-RPC tool execution, derived from the generated tool input map. */',
    'export type TypedToolExecutionArguments<',
    '  T extends TypedToolId,',
    '  Args extends ToolInput<T>',
    '> = Args & Record<string, unknown> & {',
    '  /** Concise user-visible reason for executing this tool. */',
    '  x_aglit_ai_tool_reason: string;',
    '  /** Optional scoped approval image supplied to the execution request. */',
    '  x_aglit_ai_tool_approval_image?: string;',
    '};',
    '',
    '/** JSON-RPC tools/call request with generated tool-name-to-argument typing. */',
    'export type TypedToolExecutionRequest<',
    '  T extends TypedToolId,',
    '  Args extends ToolInput<T> = ToolInput<T>',
    '> = {',
    '  jsonrpc: "2.0";',
    '  id: string;',
    '  method: "tools/call";',
    '  params: {',
    '    name: T;',
    '    arguments: TypedToolExecutionArguments<T, Args>;',
    '  };',
    '  context?: {',
    '    sessionId?: string;',
    '    employeeId?: string;',
    '    userHidden?: boolean;',
    '  };',
    '  _meta?: Record<string, unknown>;',
    '  profiles?: {',
    '    browser?: string;',
    '    terminal?: string;',
    '    desktopApp?: string;',
    '  };',
    '};',
    '',
    '/**',
    ' * Infer the output type for a discriminated tool based on the action.',
    ' * For tools where input `action` matches output `action`:',
    ' * - If you pass { action: "list" }, the output is narrowed to the variant where action="list"',
    ' *',
    ' * @example',
    ' * ```typescript',
    ' * // Automatically typed result based on action',
    ' * const result = await executeTool("p1_agent", { action: "list" });',
    ' * if (result.success) {',
    ' *   result.data.agents // ✓ typed, no manual narrowing needed',
    ' * }',
    ' * ```',
    ' */',
    'export type InferToolOutput<',
    '  T extends TypedToolId,',
    '  Args extends ToolInput<T>',
    '> = Args extends { action: infer A }',
    '  ? A extends string',
    '    ? Extract<ToolOutput<T>, { action: A }> extends never',
    '      ? ToolOutput<T>',
    '      : Extract<ToolOutput<T>, { action: A }>',
    '    : ToolOutput<T>',
    '  : ToolOutput<T>;',
    '',
    '// =============================================================================',
    '// Runtime Schema Definitions',
    '// =============================================================================',
    '',
    'export interface ToolSchemaDefinition {',
    '  displayName: string;',
    '  description?: string;',
    '  categories?: string[];',
    '  isReadOnly?: boolean | string[];',
    '  /** Exact resolved input schema for MCP, preserving action unions and constraints. */',
    '  inputSchema: Record<string, any> | null;',
    '  /** Exact generated input schema for each discriminated action. */',
    '  actionInputSchemas?: Record<string, Record<string, any>>;',
    '  /** Human-readable names for every declared action, independent of the tool reason. */',
    '  actionDisplayNames?: Record<string, string>;',
    '  outputSchema: Record<string, any> | null;',
    '  provider: string;',
    '  /** If true, this tool is only available via remote MCP and should not be included in local agent toolIds */',
    '  isRemoteMCPOnly: boolean;',
    '  /** Retired tool contract retained for historical records; never executable or discoverable. */',
    '  isRetired: boolean;',
    '  replacementToolId?: string;',
    '}',
    '',
    '/**',
    ' * Schema map for all first-party tools, organized by tool ID.',
    ' * Use getToolSchema(toolId) to look up schemas at runtime.',
    ' */',
    `export const TOOL_SCHEMAS: Record<string, ToolSchemaDefinition> = ${JSON.stringify(runtimeTools, null, 2)};`,
    '',
    '/**',
    ' * Schema map organized by provider.',
    ' */',
    'export const TOOL_SCHEMAS_BY_PROVIDER: Record<string, Record<string, ToolSchemaDefinition>> = /* @__PURE__ */ (() => ({',
    ...Object.entries(providerSchemas).map(
      ([provider, tools]) =>
        `  ${JSON.stringify(provider)}: { ${Object.keys(tools)
          .map(toolId => `${JSON.stringify(toolId)}: TOOL_SCHEMAS[${JSON.stringify(toolId)}]`)
          .join(', ')} },`
    ),
    '}))();',
    '',
    '/**',
    ' * Get the schema definition for a tool by ID.',
    ' */',
    'export const getToolSchema = (toolId: string): ToolSchemaDefinition | undefined => {',
    '  return TOOL_SCHEMAS[toolId];',
    '};',
    '',
    '/** Get a human-readable action name without replacing its audited tool reason. */',
    'export const getToolActionDisplayName = (toolId: string, action: string): string | undefined => {',
    '  return TOOL_SCHEMAS[toolId]?.actionDisplayNames?.[action];',
    '};',
    '',
    '/** Get the exact generated input schema for one tool action. */',
    'export const getToolActionInputSchema = (toolId: string, action: string): Record<string, any> | undefined => {',
    '  return TOOL_SCHEMAS[toolId]?.actionInputSchemas?.[action];',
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
    `export const TOOL_IDS_WITH_SCHEMAS: TypedToolId[] = ${JSON.stringify(Object.keys(allTools))} as TypedToolId[];`,
    '',
    '/**',
    ' * List of all providers with schemas.',
    ' */',
    `export const PROVIDERS_WITH_SCHEMAS: string[] = ${JSON.stringify(Object.keys(providerSchemas))};`,
    '',
  ];

  fs.mkdirSync(path.dirname(toolSchemaOutputPath), { recursive: true });
  writeFileIfChanged(toolSchemaOutputPath, lines.join('\n'), 'utf-8');

  // The chat renderer needs labels and preview hints without loading the entire
  // input/output schema catalogue on its startup path.
  const displayMetadata = Object.fromEntries(Object.entries(runtimeTools).map(([id, tool]) => {
    const branches = Array.isArray(tool.inputSchema?.oneOf) ? tool.inputSchema.oneOf : [];
    const getBranchActions = branch => {
      const selector = branch?.properties?.action;
      if (typeof selector?.const === 'string') return [selector.const];
      return Array.isArray(selector?.enum) ? selector.enum : [];
    };
    const actions = new Set([
      ...Object.keys(tool.actionDisplayNames ?? {}),
      ...Object.keys(tool.actionInputSchemas ?? {}),
      ...branches.flatMap(getBranchActions),
    ]);
    const actionMetadata = Object.create(null);
    for (const action of actions) {
      const indexed = tool.actionInputSchemas?.[action];
      const fallback = branches.find(branch => getBranchActions(branch).includes(action));
      const actionHint = indexed?.properties?.action?.x_aglit_ai_action_presentation?.[action];
      const previewHint = (indexed ?? fallback)?.properties?.action?.x_aglit_ai_action_presentation?.[action];
      const metadata = {
        catalogName: tool.actionDisplayNames?.[action],
        actionLabel: actionHint?.actionLabel,
        displayName: actionHint?.displayName,
        previewTitle: previewHint?.displayName,
        previewKind: previewHint?.previewKind,
      };
      if (Object.values(metadata).some(value => value !== undefined)) actionMetadata[action] = metadata;
    }
    const selector = tool.inputSchema?.properties?.action ?? tool.inputSchema?.properties?.operation;
    const operations = Array.isArray(selector?.enum) ? selector.enum
      .filter(name => typeof name === 'string')
      .map(name => {
        const description = selector.x_enum_presentation?.[name];
        return { name, label: name.replace(/_/g, ' '), description: typeof description === 'string' ? description.trim() : undefined };
      }) : [];
    return [id, { displayName: tool.displayName, appIcon: tool.appIcon, actions: actionMetadata, operations }];
  }));
  const displayMetadataSource = [
    '// Generated by scripts/sync/sync-tool-interface.js. Do not edit.',
    'interface ActionDisplayMetadata {',
    '  catalogName?: string;',
    '  actionLabel?: string;',
    '  displayName?: string;',
    '  previewTitle?: string;',
    '  previewKind?: string;',
    '}',
    'interface ToolDisplayMetadata {',
    '  displayName: string;',
    '  appIcon?: string;',
    '  actions: Record<string, ActionDisplayMetadata>;',
    '  operations: Array<{ name: string; label: string; description?: string }>;',
    '}',
    `const displayMetadata: Record<string, ToolDisplayMetadata> = ${JSON.stringify(displayMetadata, null, 2)};`,
    'export function getToolDisplayMetadata(toolId: string): ToolDisplayMetadata | undefined {',
    '  return Object.prototype.hasOwnProperty.call(displayMetadata, toolId) ? displayMetadata[toolId] : undefined;',
    '}',
    'export function getToolActionDisplayMetadata(toolId: string, action: string): ActionDisplayMetadata | undefined {',
    '  const actions = getToolDisplayMetadata(toolId)?.actions;',
    '  return actions && Object.prototype.hasOwnProperty.call(actions, action) ? actions[action] : undefined;',
    '}',
    '',
  ].join('\n');
  writeFileIfChanged(toolDisplayMetadataOutputPath, displayMetadataSource, 'utf-8');


  console.log(
    `[tool-interface-sync] Generated tool schemas for ${Object.keys(allTools).length} tools from ${schemaFiles.length} provider files.`
  );

  // Return allTools for use by generateToolClient
  return allTools;
};

/**
 * Convert tool ID to a friendly method name
 * e.g., p1_system_list_browser_profiles -> listBrowserProfiles
 * e.g., p1_browser_navigate -> navigate
 * e.g., p1_file -> file (consolidated tools use provider name)
 * e.g., p1_browser_profile -> browserProfile (keep both parts for disambiguation)
 */
const toolIdToMethodName = toolId => {
  // Consolidated open automation tools retain clear convenience method names.
  if (toolId === 'p1_computer_use') return 'computer';
  if (toolId === 'p1_browser_use') return 'browser';

  // Match p1_<provider>_<rest> or just p1_<provider>
  const match = toolId.match(/^p1_([a-z]+)(?:_(.+))?$/);
  if (!match) return toolId;

  const [, provider, rest] = match;

  // If no sub-name (consolidated tool), use provider name as method name
  if (!rest) return provider;

  // For profile tools, keep both provider and 'profile' to avoid collisions
  // e.g., p1_browser_profile -> browserProfile, p1_terminal_profile -> terminalProfile
  if (rest === 'profile') {
    return provider + 'Profile';
  }

  // Convert snake_case to camelCase
  return rest
    .split('_')
    .map((part, i) => (i === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join('');
};

/**
 * Generate the frontend tool client with typed tool invocation functions
 */
const generateToolClient = allTools => {
  if (!allTools || Object.keys(allTools).length === 0) {
    console.log('[tool-interface-sync] No tools to generate client for');
    return;
  }

  const toolClientOutputPath = path.join(
    rootDir,
    'packages/runtime-ui/src/generated/tool-client.ts'
  );

  // Group tools by provider for organized exports
  const toolsByProvider = {};
  for (const [toolId, toolDef] of Object.entries(allTools)) {
    const provider = toolDef.provider || 'unknown';
    if (!toolsByProvider[provider]) {
      toolsByProvider[provider] = [];
    }
    toolsByProvider[provider].push({ id: toolId, def: toolDef });
  }

  // Generate import statements for all input/output types
  // Only import input types for tools that actually have inputs
  const typeImports = Object.entries(allTools).flatMap(([toolId, toolDef]) => {
    const baseName = toolIdToTypeName(toolId);
    const hasInput =
      !!toolDef.inputSchema &&
      (Object.keys(toolDef.inputSchema.properties || {}).length > 0 ||
        Array.isArray(toolDef.inputSchema.oneOf) ||
        Array.isArray(toolDef.inputSchema.anyOf) ||
        Array.isArray(toolDef.inputSchema.allOf));
    const imports = [`${baseName}Output`];
    if (hasInput) {
      imports.unshift(`${baseName}Input`);
    }
    return imports;
  });

  // Generate tool function entries
  const toolEntries = [];
  for (const [toolId, toolDef] of Object.entries(allTools)) {
    const baseName = toolIdToTypeName(toolId);
    const inputType = `${baseName}Input`;
    const outputType = `${baseName}Output`;
    const hasInput =
      !!toolDef.inputSchema &&
      (Object.keys(toolDef.inputSchema.properties || {}).length > 0 ||
        Array.isArray(toolDef.inputSchema.oneOf) ||
        Array.isArray(toolDef.inputSchema.anyOf) ||
        Array.isArray(toolDef.inputSchema.allOf));

    // Function signature: (args?, x_aglit_ai_tool_reason, options?)
    const params = hasInput
      ? `args: ${inputType}, x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions`
      : `x_aglit_ai_tool_reason: string, options?: ToolExecutionMetaOptions`;

    toolEntries.push(`  /**
   * ${toolDef.displayName || toolId}
   * @param ${hasInput ? 'args - Tool arguments\n   * @param ' : ''}x_aglit_ai_tool_reason - Required reason for this tool execution
   * @param options - Additional execution options (employeeId, sessionId, etc.)
   */
  ${toolId}: (${params}): Promise<ToolExecutionResult<${outputType}>> =>
    executeTool({
      toolName: '${toolId}',
      ${hasInput ? 'args,' : ''}
      x_aglit_ai_tool_reason,
      ...options,
    }),`);
  }

  // Generate provider-specific exports with friendly method names
  const providerExports = [];
  const generatedProviderExportNames = new Set();
  for (const [provider, tools] of Object.entries(toolsByProvider)) {
    const providerVarName = provider.replace(/-/g, '');
    const entries = tools.map(({ id, def }) => {
      const methodName = toolIdToMethodName(id);
      return `  /** ${def.displayName || id} */
  ${methodName}: tools.${id},`;
    });

    providerExports.push(`/**
 * ${provider} tools with friendly method names
 */
export const ${providerVarName}Tools = {
${entries.join('\n')}
};`);
    generatedProviderExportNames.add(`${providerVarName}Tools`);

    // Back-compat alias: p1_systemTools -> systemTools, p1_chatTools -> chatTools, etc.
    if (providerVarName.startsWith('p1_')) {
      const aliasBase = providerVarName.slice(3);
      const aliasName = `${aliasBase}Tools`;
      if (aliasBase && !generatedProviderExportNames.has(aliasName)) {
        providerExports.push(`export const ${aliasName} = ${providerVarName}Tools;`);
        generatedProviderExportNames.add(aliasName);
      }
    }
  }

  const lines = [
    '/* eslint-disable max-lines */',
    '// =============================================================================',
    '// AUTO-GENERATED FILE - Do not edit manually',
    '// =============================================================================',
    '// Generated from: packages/types/schema/tool-schemas/*.yaml',
    '// Regenerate with: node scripts/sync/sync-tool-interface.js',
    '// =============================================================================',
    '',
    'import type {',
    ...typeImports.map(t => `  ${t},`),
    "} from '@aglit-ai/types';",
    '',
    "import { executeTool, type ToolExecutionResult, type ToolExecutionMetaOptions } from '../hooks/useToolsAPI';",
    '',
    '// =============================================================================',
    '// All Tools (by tool ID)',
    '// =============================================================================',
    '',
    '/**',
    ' * Auto-generated tool client with strongly-typed tool invocations.',
    ' *',
    ' * @example',
    ' * ```typescript',
    ' * const result = await tools.p1_system_list_browser_profiles();',
    ' * if (result.success && result.data) {',
    ' *   console.log(result.data.profiles);',
    ' * }',
    ' * ```',
    ' */',
    'export const tools = {',
    ...toolEntries,
    '};',
    '',
    '// =============================================================================',
    '// Provider-Specific Exports (with friendly method names)',
    '// =============================================================================',
    '',
    ...providerExports,
    '',
    '// Re-export types for convenience',
    "export type { ToolExecutionResult, ToolExecutionMetaOptions } from '../hooks/useToolsAPI';",
    '',
    'export default tools;',
    '',
  ];

  fs.mkdirSync(path.dirname(toolClientOutputPath), { recursive: true });
  writeFileIfChanged(toolClientOutputPath, lines.join('\n'), 'utf-8');

  console.log(
    `[tool-interface-sync] Generated tool client with ${Object.keys(allTools).length} tools at ${toolClientOutputPath}`
  );
};

const run = () => {
  if (process.argv.includes('--schemas-only')) {
    generateToolSchemas();
    return;
  }
  generateOutputs();
  const allTools = generateToolSchemas();
  generateToolClient(allTools);
  if (process.argv.includes('--watch')) {
    console.log('[tool-interface-sync] Watching for changes...');
    let timeout = null;
    const debounced = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => {
        generateOutputs();
        const tools = generateToolSchemas();
        generateToolClient(tools);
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
