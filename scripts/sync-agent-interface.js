#!/usr/bin/env node

const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const schemaPath = path.join(rootDir, 'packages/types/schema/agent-config.schema.json');
const generatedTypePath = path.join(rootDir, 'packages/types/src/generated/agent-interface.ts');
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
};

const run = () => {
  writeModule();

  if (process.argv.includes('--watch')) {
    console.log('[agent-interface-sync] Watching for changes...');
    let timeout = null;
    const debouncedSync = () => {
      clearTimeout(timeout);
      timeout = setTimeout(writeModule, 50);
    };

    fs.watch(schemaPath, debouncedSync);
  }
};

run();
