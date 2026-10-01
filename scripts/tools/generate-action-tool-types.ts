#!/usr/bin/env node
/**
 * Generate Action Tool Types
 *
 * Generates TypeScript types from OpenAPI specs across all tool packages.
 * Output is written to packages/default-workspace/src/tools/generated/action-tool-types.ts
 *
 * Run from monorepo root: node --experimental-strip-types scripts/generate-action-tool-types.ts
 */
const fs = require('node:fs');
const { booleanSchemaType } = require('../sync/boolean-schema-type');
const path = require('node:path');
const prettier = require('prettier');

const monorepoRoot = path.resolve(__dirname, '..', '..');
const packagesRoot = path.join(monorepoRoot, 'packages');
const outputPath = path.join(
  packagesRoot,
  'default-workspace',
  'src',
  'tools',
  'generated',
  'action-tool-types.ts'
);

// Tool packages to scan for specs
const toolPackagePaths = [
  path.join(packagesRoot, 'default-workspace', 'src', 'tools'),
  path.join(packagesRoot, 'default-workspace', 'src', 'tools', 'app-tools', 'tools'),
  path.join(packagesRoot, 'default-workspace', 'src', 'tools', 'device-tools', 'tools'),
];

const readJson = (filePath: string) => JSON.parse(fs.readFileSync(filePath, 'utf-8'));

const optional = (property: string, schema: any): boolean =>
  !Array.isArray(schema?.required) || !schema.required.includes(property);

const buildType = (schema: any, schemas: Record<string, any>): string => {
  const booleanType = booleanSchemaType(schema);
  if (booleanType) return booleanType;
  if (!schema) return 'unknown';
  if (schema.$ref) {
    const name = schema.$ref.split('/').pop();
    return name && schemas[name] ? name : 'unknown';
  }
  if (schema.const !== undefined) {
    return JSON.stringify(schema.const);
  }
  if (Array.isArray(schema.enum)) {
    return schema.enum.map((value: any) => JSON.stringify(value)).join(' | ') || 'string';
  }
  if (schema.allOf) {
    const parts = schema.allOf.map((entry: any) => buildType(entry, schemas));
    return parts.join(' & ') || 'unknown';
  }
  if (schema.oneOf || schema.anyOf) {
    const list = schema.oneOf || schema.anyOf || [];
    const parts = list.map((entry: any) => buildType(entry, schemas));
    return parts.join(' | ') || 'unknown';
  }
  if (schema.type === 'array') {
    return `${buildType(schema.items || { type: 'unknown' }, schemas)}[]`;
  }
  if (schema.type === 'object') {
    if (schema.properties) {
      const lines = Object.entries(schema.properties).map(([key, value]) => {
        const desc =
          value && typeof value === 'object' && value.description
            ? `  /** ${String(value.description).split('\n')[0]} */\n`
            : '';
        const suffix = optional(key, schema) ? '?' : '';
        return `${desc}  ${key}${suffix}: ${buildType(value, schemas)};`;
      });

      const recordType = schema.additionalProperties
        ? schema.additionalProperties === true
          ? 'Record<string, unknown>'
          : `Record<string, ${buildType(schema.additionalProperties, schemas)}>`
        : null;

      if (recordType) {
        return `${recordType} & {\n${lines.join('\n')}\n}`;
      }

      return `{\n${lines.join('\n')}\n}`;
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

const buildInterface = (name: string, schema: any, schemas: Record<string, any>): string => {
  const lines: string[] = [];
  if (schema.description) {
    lines.push('/**');
    String(schema.description)
      .split('\n')
      .forEach(line => lines.push(` * ${line}`));
    lines.push(' */');
  }
  lines.push(`export interface ${name} {`);
  const props = schema.properties || {};
  Object.entries(props).forEach(([key, value]) => {
    if (value && typeof value === 'object' && value.description) {
      lines.push(`  /** ${String(value.description).split('\n')[0]} */`);
    }
    lines.push(`  ${key}${optional(key, schema) ? '?' : ''}: ${buildType(value, schemas)};`);
  });
  lines.push('}');
  return lines.join('\n');
};

const buildAliasName = (toolId: string, suffix: string): string => {
  const words = toolId
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const pascal = words.map(word => word[0].toUpperCase() + word.slice(1)).join('');
  return `${pascal}${suffix}`;
};

/**
 * Find all spec.openapi.json files in tool packages
 */
const findSpecFiles = (): string[] => {
  const specFiles: string[] = [];

  for (const toolsDir of toolPackagePaths) {
    if (!fs.existsSync(toolsDir)) continue;

    const toolDirs = fs
      .readdirSync(toolsDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name);

    for (const toolDir of toolDirs) {
      const specPath = path.join(toolsDir, toolDir, 'spec.openapi.json');
      if (fs.existsSync(specPath)) {
        specFiles.push(specPath);
      }
    }
  }

  return specFiles;
};

const run = async () => {
  const specFiles = findSpecFiles();

  if (specFiles.length === 0) {
    console.warn('No action tool specs found.');
    return;
  }

  const seenSchemas = new Set<string>();
  const blocks: string[] = [
    '// Auto-generated from tool spec.openapi.json files. Do not edit manually.',
    '// Run: node --experimental-strip-types scripts/generate-action-tool-types.ts',
  ];
  const aliases: string[] = [];

  for (const specPath of specFiles) {
    const spec = readJson(specPath);
    const schemas = spec?.components?.schemas || {};
    const schemaNames = Object.keys(schemas);
    if (schemaNames.length === 0) {
      continue;
    }

    const toolId = typeof spec['x-tool-id'] === 'string' ? spec['x-tool-id'] : '';
    const inputPointer =
      typeof spec['x-tool-input-schema'] === 'string'
        ? spec['x-tool-input-schema']
        : '#/components/schemas/ToolInput';
    const outputPointer =
      typeof spec['x-tool-output-schema'] === 'string'
        ? spec['x-tool-output-schema']
        : '#/components/schemas/ToolOutput';

    const inputName = inputPointer.split('/').pop() || 'ToolInput';
    const outputName = outputPointer.split('/').pop() || 'ToolOutput';

    schemaNames.forEach(name => {
      if (seenSchemas.has(name)) {
        // Skip duplicates silently - some schemas might be shared
        return;
      }
      seenSchemas.add(name);
      blocks.push(buildInterface(name, schemas[name], schemas));
    });

    if (toolId && inputName && outputName) {
      const requestAlias = buildAliasName(toolId, 'ToolRequest');
      const responseAlias = buildAliasName(toolId, 'ToolResponse');
      aliases.push(`export type ${requestAlias} = ${inputName};`);
      aliases.push(`export type ${responseAlias} = ${outputName};`);
    }
  }

  blocks.push(...aliases);
  const output = `${blocks.join('\n\n')}\n`;

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const formatOptions = await prettier.resolveConfig(outputPath);
  const formatted = await prettier.format(output, { ...formatOptions, parser: 'typescript' });
  fs.writeFileSync(outputPath, formatted, 'utf-8');
  console.log(`Generated action tool types at ${outputPath}`);
};

module.exports = { buildType };
if (require.main === module) {
  run().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
