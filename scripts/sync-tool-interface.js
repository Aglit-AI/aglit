#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const schemaPath = path.join(rootDir, 'packages/types/schema/tool-config.schema.json');
const additionalSchemaSources = [
  {
    name: 'BROWSER_TOOL_CONFIG_SCHEMA',
    path: path.join(rootDir, 'packages/types/schema/browser-tool-config.schema.json'),
  },
  {
    name: 'APP_TOOL_CONFIG_SCHEMA',
    path: path.join(rootDir, 'packages/types/schema/app-tool-config.schema.json'),
  },
  {
    name: 'SHELL_TOOL_CONFIG_SCHEMA',
    path: path.join(rootDir, 'packages/types/schema/shell-tool-config.schema.json'),
  },
  {
    name: 'MCP_TOOL_CONFIG_SCHEMA',
    path: path.join(rootDir, 'packages/types/schema/mcp-tool-config.schema.json'),
  },
];
const typeOutputPath = path.join(rootDir, 'packages/types/src/generated/tool-builder-input.ts');
const referenceTargets = [
  path.join(rootDir, 'packages/desktop-app/src/generated/tool-interface-reference.ts'),
  path.join(rootDir, 'packages/desktop-app/api/src/generated/tool-interface-reference.ts')
];

const optional = (property, schema) => !((schema.required || []).includes(property));
const resolveRef = ref => ref.split('/').slice(-1)[0];

const buildType = (schema, definitions) => {
  if (!schema) return 'unknown';
  if (schema.$ref) {
    const name = resolveRef(schema.$ref);
    if (definitions[name]) {
      return name;
    }
    return 'unknown';
  }
  if (Array.isArray(schema.enum)) {
    return schema.enum.map(v => JSON.stringify(v)).join(' | ');
  }
  if (schema.type === 'array') {
    return `${buildType(schema.items || { type: 'unknown' }, definitions)}[]`;
  }
  if (schema.type === 'object') {
    if (schema.properties) {
      const lines = Object.entries(schema.properties).map(([key, value]) => {
        const desc = value.description ? `  /** ${value.description} */\n` : '';
        const suffix = optional(key, schema) ? '?' : '';
        return `${desc}  ${key}${suffix}: ${buildType(value, definitions)};`;
      }).join('\n');
      return `{
${lines}
}`;
    }
    if (schema.additionalProperties) {
      return `Record<string, ${buildType(schema.additionalProperties, definitions)}>`;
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

const buildInterface = (name, schema, definitions) => {
  const lines = [];
  if (schema.description) {
    lines.push('/**');
    lines.push(` * ${schema.description}`);
    lines.push(' */');
  }
  lines.push(`export interface ${name} {`);
  const props = schema.properties || {};
  Object.entries(props).forEach(([key, value]) => {
    if (value.description) {
      lines.push(`  /** ${value.description} */`);
    }
    lines.push(`  ${key}${optional(key, schema) ? '?' : ''}: ${buildType(value, definitions)};`);
  });
  lines.push('}');
  return lines.join('\n');
};

const buildReferenceBlock = (name, schema, definitions) => {
  const lines = [];
  lines.push(`interface ${name} {`);
  const props = schema.properties || {};
  Object.entries(props).forEach(([key, value]) => {
    const desc = value.description ? `  // ${value.description}\n` : '';
    lines.push(`${desc}  ${key}${optional(key, schema) ? '?' : ''}: ${buildType(value, definitions)};`);
  });
  lines.push('}');
  return lines.join('\n');
};

const generateOutputs = () => {
  if (!fs.existsSync(schemaPath)) {
    console.error('[tool-interface-sync] Schema missing:', schemaPath);
    return;
  }
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'));
  const additionalSchemas = additionalSchemaSources
    .filter(source => fs.existsSync(source.path))
    .map(source => ({
      name: source.name,
      schema: JSON.parse(fs.readFileSync(source.path, 'utf-8')),
    }));
  const definitions = schema.definitions || {};

  const header = '// Auto-generated from packages/types/schema/tool-config.schema.json. Do not edit manually.\n';

  const typeBlocks = Object.entries(definitions).map(([name, definition]) =>
    buildInterface(name, definition, definitions)
  );
  typeBlocks.push(buildInterface(schema.title || 'ToolBuilderRequest', schema, definitions));

  const baseSchema = JSON.parse(JSON.stringify(schema));
  const createSchema = JSON.parse(JSON.stringify(schema));
  createSchema.required = ['name', 'description', 'categories', 'inputSchema', 'outputSchema', 'type'];
  createSchema.additionalProperties = false;
  if (createSchema.properties) {
    delete createSchema.properties.toolId;
    if (createSchema.properties.type) {
      createSchema.properties.type.enum = ['script', 'actions'];
    }
  }

  const updateSchema = JSON.parse(JSON.stringify(schema));
  updateSchema.required = ['toolId', 'name', 'description', 'inputSchema', 'outputSchema'];
  updateSchema.additionalProperties = false;
  if (updateSchema.properties && updateSchema.properties.type) {
    updateSchema.properties.type.enum = ['script', 'actions'];
  }

  const typePayload = `${header}${typeBlocks.join('\n\n')}\n\n` +
    `export const TOOL_BUILDER_INPUT_SCHEMA = ${JSON.stringify(baseSchema, null, 2)} as const;\n` +
    `export const CREATE_TOOL_INPUT_SCHEMA = ${JSON.stringify(createSchema, null, 2)} as const;\n` +
    `export const UPDATE_TOOL_INPUT_SCHEMA = ${JSON.stringify(updateSchema, null, 2)} as const;\n` +
    additionalSchemas
      .map(
        source => `export const ${source.name} = ${JSON.stringify(source.schema, null, 2)} as const;`
      )
      .join('\n') +
    (additionalSchemas.length > 0 ? '\n' : '');
  fs.mkdirSync(path.dirname(typeOutputPath), { recursive: true });
  fs.writeFileSync(typeOutputPath, typePayload, 'utf-8');

  const referenceBlocks = Object.entries(definitions).map(([name, definition]) =>
    buildReferenceBlock(name, definition, definitions)
  );
  referenceBlocks.push(buildReferenceBlock(schema.title || 'ToolBuilderRequest', schema, definitions));
  const referencePayload = `export const TOOL_INTERFACE_REFERENCE = ${JSON.stringify(referenceBlocks.join('\n\n'))};\n`;
  referenceTargets.forEach(target => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, referencePayload, 'utf-8');
  });

  console.log('[tool-interface-sync] Generated tool builder interface and reference.');
};

const run = () => {
  generateOutputs();
  if (process.argv.includes('--watch')) {
    console.log('[tool-interface-sync] Watching for changes...');
    let timeout = null;
    const debounced = () => {
      clearTimeout(timeout);
      timeout = setTimeout(generateOutputs, 50);
    };
    fs.watch(schemaPath, debounced);
  }
};

run();
