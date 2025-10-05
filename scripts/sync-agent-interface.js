#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const schemaPath = path.join(rootDir, 'packages/types/schema/agent-config.schema.json');
const generatedTypePath = path.join(rootDir, 'packages/types/src/generated/agent-interface.ts');
const toolIdsOutputPath = path.join(rootDir, 'packages/types/src/generated/tool-ids.ts');
const providersPath = path.join(rootDir, 'packages/api/src/services/tool/tools/providers');
const referenceTargets = [
  path.join(rootDir, 'packages/desktop-app/src/generated/agent-interface-reference.ts'),
  path.join(rootDir, 'packages/api/src/generated/agent-interface-reference.ts')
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

const extractToolIds = () => {
  try {
    // Pattern 1: Individual tool classes with get id()
    const classToolIds = execSync(
      `grep -rh "get id():" ${providersPath} --include="*.ts" -A 1 | grep "return" | sed "s/.*return '//" | sed "s/';//"`,
      { encoding: 'utf-8' }
    ).trim().split('\n').filter(Boolean);

    // Pattern 2: Provider getTools() with id: 'name'
    const providerToolIds = execSync(
      `grep -rh "id: '" ${providersPath} --include="*.ts" | sed "s/.*id: '//" | sed "s/'.*//"`,
      { encoding: 'utf-8' }
    ).trim().split('\n').filter(Boolean);

    // Pattern 3: GoogleToolBase with protected readonly toolId
    const googleToolIds = execSync(
      `grep -rh "protected readonly toolId = '" ${providersPath} --include="*.ts" | sed "s/.*protected readonly toolId = '//" | sed "s/';//"`,
      { encoding: 'utf-8' }
    ).trim().split('\n').filter(Boolean);

    // Combine and deduplicate
    const allIds = [...new Set([...classToolIds, ...providerToolIds, ...googleToolIds])].sort();

    return allIds;
  } catch (error) {
    console.error('[agent-interface-sync] Failed to extract tool IDs:', error.message);
    return [];
  }
};

const generateToolIdTypes = (toolIds) => {
  const header = '// Auto-generated from tool provider implementations. Do not edit manually.\n';
  const typeDefinition = `${header}
/**
 * Strongly-typed tool identifiers extracted from actual tool implementations.
 * This ensures compile-time safety when referencing tool IDs in agent configurations.
 */
export type ToolId =
${toolIds.map(id => `  | '${id}'`).join('\n')};

/**
 * Runtime validation helper
 */
export function isValidToolId(id: string): id is ToolId {
  const validIds: Set<string> = new Set([
${toolIds.map(id => `    '${id}',`).join('\n')}
  ]);
  return validIds.has(id);
}

/**
 * Get all valid tool IDs
 */
export function getAllToolIds(): ToolId[] {
  return [
${toolIds.map(id => `    '${id}',`).join('\n')}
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

  // Also generate tool IDs
  const toolIds = extractToolIds();
  if (toolIds.length > 0) {
    generateToolIdTypes(toolIds);
  }
};

const run = () => {
  writeModule();

  if (process.argv.includes('--watch')) {
    console.log('[agent-interface-sync] Watching for schema and provider changes...');
    let timeout = null;
    const debouncedSync = () => {
      clearTimeout(timeout);
      timeout = setTimeout(writeModule, 50);
    };

    // Watch agent schema
    fs.watch(schemaPath, debouncedSync);

    // Watch provider directory for tool changes (regenerate tool IDs)
    if (fs.existsSync(providersPath)) {
      const watchProviders = (dir) => {
        fs.watch(dir, { recursive: true }, (eventType, filename) => {
          if (filename && filename.endsWith('.ts')) {
            console.log(`[agent-interface-sync] Provider changed: ${filename}`);
            debouncedSync();
          }
        });
      };
      watchProviders(providersPath);
    }
  }
};

run();
