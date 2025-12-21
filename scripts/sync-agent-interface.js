#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const yaml = require('yaml');

const rootDir = path.resolve(__dirname, '..');
const schemaPath = path.join(rootDir, 'packages/types/schema/agent-config.schema.json');
const generatedTypePath = path.join(rootDir, 'packages/types/src/generated/agent-interface.ts');
const toolIdsOutputPath = path.join(rootDir, 'packages/types/src/generated/tool-ids.ts');
const toolSchemasDir = path.join(rootDir, 'packages/types/schema/tool-schemas');
const referenceTargets = [
  path.join(rootDir, 'packages/desktop-app/src/generated/agent-interface-reference.ts'),
  path.join(rootDir, 'packages/desktop-app/api/src/generated/agent-interface-reference.ts')
];


const optional = (property, schema) => {
  const required = schema.required || [];
  return !required.includes(property);
};

const resolveRef = (ref) => ref.split('/').slice(-1)[0];

const buildType = (schema, definitions) => {
  if ('$ref' in schema) {
    return resolveRef(schema['$ref']);
  }

  if (schema.type === 'array') {
    const itemType = buildType(schema.items || { type: 'unknown' }, definitions);
    return `${itemType}[]`;
  }

  if (schema.type === 'object') {
    if (schema.additionalProperties) {
      const valueType = buildType(schema.additionalProperties, definitions);
      return `Record<string, ${valueType}>`;
    }
    if (schema.properties) {
      return 'Record<string, unknown>';
    }
    return 'Record<string, unknown>';
  }

  if (schema.type === 'number' || schema.type === 'integer') {
    return 'number';
  }

  if (schema.type === 'boolean') {
    return 'boolean';
  }

  if (schema.type === 'string' || schema.type === 'null') {
    return 'string';
  }

  return 'unknown';
};

const buildInterface = (name, schema) => {
  const lines = [];
  if (schema.description) {
    lines.push('/**');
    lines.push(` * ${schema.description}`);
    lines.push(' */');
  }
  lines.push(`export interface ${name} {`);

  const props = schema.properties || {};
  const propertyNames = Object.keys(props);

  propertyNames.forEach((property) => {
    const propertySchema = props[property];
    const description = propertySchema.description;
    if (description) {
      lines.push(`  /** ${description} */`);
    }
    const type = buildType(propertySchema, schema.definitions || {});
    const suffix = optional(property, schema) ? '?' : '';
    lines.push(`  ${property}${suffix}: ${type};`);
  });

  if (schema.additionalProperties && !schema.properties) {
    const valueType = buildType(schema.additionalProperties, schema.definitions || {});
    lines.push(`  [key: string]: ${valueType};`);
  }

  lines.push('}');
  return lines.join('\n');
};

const generateInterfaces = (schema) => {
  const definitions = schema.definitions || {};
  const output = [];

  Object.entries(definitions).forEach(([name, definition]) => {
    output.push(buildInterface(name, definition));
    output.push('');
  });

  output.push(buildInterface(schema.title || 'AgentConfigReference', schema));
  return output.join('\n');
};

/**
 * Extract tool IDs from YAML schema files.
 * This is the source of truth - only tools defined in schemas are valid.
 */
const extractToolIdsFromSchemas = () => {
  if (!fs.existsSync(toolSchemasDir)) {
    console.warn('[agent-interface-sync] Tool schemas directory not found:', toolSchemasDir);
    return [];
  }

  const schemaFiles = fs.readdirSync(toolSchemasDir).filter(f => f.endsWith('.yaml'));
  const toolIds = new Set();

  for (const file of schemaFiles) {
    const filePath = path.join(toolSchemasDir, file);
    try {
      const content = fs.readFileSync(filePath, 'utf-8');
      const parsed = yaml.parse(content);

      for (const key of Object.keys(parsed)) {
        // Skip $defs and other non-tool entries
        if (key.startsWith('$') || key.startsWith('_')) continue;
        // Only include p1_* tool IDs
        if (key.startsWith('p1_')) {
          toolIds.add(key);
        }
      }
    } catch (error) {
      console.error(`[agent-interface-sync] Failed to parse ${file}:`, error.message);
    }
  }

  return Array.from(toolIds).sort();
};

const generateToolIdTypes = (toolIds) => {
  const header = '// Auto-generated from packages/types/schema/tool-schemas/*.yaml. Do not edit manually.\n';
  const firstPartyTypeLines = toolIds.map(id => `  | '${id}'`).join('\n');
  const firstPartyListEntries = toolIds.map(id => `    '${id}',`).join('\n');
  const typeDefinition = `${header}
/**
 * Strongly-typed tool identifiers from YAML schemas.
 * This is the source of truth - only tools defined in schemas are valid.
 * Implementations must match these IDs or they will fail validation.
 */
export type FirstPartyToolId =
${firstPartyTypeLines};
export type CustomToolId = \`custom_\${string}\`;
export type McpToolId = \`mcp_\${string}\`;
export type ToolId = FirstPartyToolId | CustomToolId | McpToolId;

/**
 * Runtime validation helper
 */
export function isValidToolId(id: string): id is ToolId {
  const validIds: Set<string> = new Set([
${firstPartyListEntries}
  ]);
  if (validIds.has(id)) {
    return true;
  }
  if (/^custom_[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(id)) {
    return true;
  }
  if (/^mcp_[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/.test(id)) {
    return true;
  }
  return false;
}

/**
 * Get all valid tool IDs
 */
export function getAllToolIds(): ToolId[] {
  return [
${firstPartyListEntries}
  ];
}
`;

  fs.mkdirSync(path.dirname(toolIdsOutputPath), { recursive: true });
  fs.writeFileSync(toolIdsOutputPath, typeDefinition, 'utf-8');
  console.log(`[agent-interface-sync] Generated ${toolIds.length} tool IDs.`);
};

const writeModule = () => {
  if (!fs.existsSync(schemaPath)) {
    console.error('[agent-interface-sync] Schema missing:', schemaPath);
    return;
  }

  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'));
  const interfaceBlock = generateInterfaces(schema).trim();

  const header = '// Auto-generated from packages/types/schema/agent-config.schema.json. Do not edit manually.\n';
  const typePayload = `${header}${interfaceBlock}\n`;
  fs.mkdirSync(path.dirname(generatedTypePath), { recursive: true });
  fs.writeFileSync(generatedTypePath, typePayload, 'utf-8');

  const referencePayload = `export const AGENT_INTERFACE_REFERENCE = ${JSON.stringify(interfaceBlock)};\n`;
  referenceTargets.forEach(target => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, referencePayload, 'utf-8');
  });

  console.log('[agent-interface-sync] Generated agent interface from schema.');

  // Generate tool IDs from YAML schemas (source of truth)
  const toolIds = extractToolIdsFromSchemas();
  if (toolIds.length > 0) {
    generateToolIdTypes(toolIds);
  } else {
    console.warn('[agent-interface-sync] No tool IDs found in schemas.');
  }
};

const run = () => {
  writeModule();

  if (process.argv.includes('--watch')) {
    console.log('[agent-interface-sync] Watching for schema changes...');
    let timeout = null;
    const debouncedSync = () => {
      clearTimeout(timeout);
      timeout = setTimeout(writeModule, 50);
    };

    // Watch agent schema
    fs.watch(schemaPath, debouncedSync);

    // Watch tool schemas directory for changes
    if (fs.existsSync(toolSchemasDir)) {
      fs.watch(toolSchemasDir, { recursive: true }, (eventType, filename) => {
        if (filename && filename.endsWith('.yaml')) {
          console.log(`[agent-interface-sync] Tool schema changed: ${filename}`);
          debouncedSync();
        }
      });
    }
  }
};

run();
