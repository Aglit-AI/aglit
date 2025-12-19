#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const rootDir = path.resolve(__dirname, '..');
const schemaPath = path.join(rootDir, 'packages/types/schema/agent-config.schema.json');
const generatedTypePath = path.join(rootDir, 'packages/types/src/generated/agent-interface.ts');
const toolIdsOutputPath = path.join(rootDir, 'packages/types/src/generated/tool-ids.ts');
const providersRoot = path.join(rootDir, 'packages/desktop-app/api/src/services/tool');
const providerDirectories = [
  path.join(providersRoot, 'first-party-providers'),
  path.join(providersRoot, 'third-party-providers'),
  path.join(providersRoot, 'tools'),
].filter((dir) => fs.existsSync(dir));
const referenceTargets = [
  path.join(rootDir, 'packages/desktop-app/src/generated/agent-interface-reference.ts'),
  path.join(rootDir, 'packages/desktop-app/api/src/generated/agent-interface-reference.ts')
];

// Temporary manual tool IDs that should be migrated to actual provider implementations.
// These are included here to unblock builds when new agents reference tools that are in flight.
const manualToolIds = new Set([
  'p1_app_export_calendars'
]);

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

const collectTsFiles = (dir) => {
  const files = [];
  if (!fs.existsSync(dir)) {
    return files;
  }

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.forEach((entry) => {
    const resolvedPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsFiles(resolvedPath));
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.d.ts') &&
      !entry.name.endsWith('.test.ts')
    ) {
      files.push(resolvedPath);
    }
  });

  return files;
};

const extractToolIdsFromContent = (content) => {
  const patterns = [
    /get\s+id\(\)\s*(?::\s*string)?\s*{[^}]*?return\s+['"`]([^'"`]+)['"`]/g,
    /\bid\b\s*:\s*['"`]([^'"`]+)['"`]/g,
    /\btoolId\b\s*=\s*['"`]([^'"`]+)['"`]/g,
    /\bcase\s+['"`]((?:p1|custom|mcp)_[^'"`]+)['"`]\s*:/g,
  ];

  const matches = [];
  patterns.forEach((pattern) => {
    let match;
    while ((match = pattern.exec(content)) !== null) {
      const id = match[1];
      // Filter out template literals and dynamic IDs
      if (id && !id.includes('${') && !id.includes('`')) {
        matches.push(id);
      }
    }
  });

  return matches;
};

const extractToolIds = () => {
  const searchDirs = providerDirectories.length > 0 ? providerDirectories : [providersRoot];
  const toolIds = new Set();

  searchDirs.forEach((dir) => {
    collectTsFiles(dir).forEach((filePath) => {
      try {
        const content = fs.readFileSync(filePath, 'utf-8');
        extractToolIdsFromContent(content).forEach((id) => {
          if (id) {
            toolIds.add(id);
          }
        });
      } catch (error) {
        console.error(`[agent-interface-sync] Failed to read ${filePath}:`, error.message);
      }
    });
  });

  manualToolIds.forEach(id => toolIds.add(id));

  return Array.from(toolIds).sort();
};

const generateToolIdTypes = (toolIds) => {
  const header = '// Auto-generated from tool provider implementations. Do not edit manually.\n';
  const firstPartyTypeLines = toolIds.map(id => `  | '${id}'`).join('\n');
  const firstPartyListEntries = toolIds.map(id => `    '${id}',`).join('\n');
  const typeDefinition = `${header}
/**
 * Strongly-typed tool identifiers extracted from actual tool implementations.
 * This ensures compile-time safety when referencing tool IDs in agent configurations.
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

  // Also generate tool IDs
  const toolIds = extractToolIds();
  if (toolIds.length > 0) {
    generateToolIdTypes(toolIds);
  } else {
    console.warn('[agent-interface-sync] No tool IDs found during generation.');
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
    const watchDirs = providerDirectories.length > 0 ? providerDirectories : [providersRoot];
    watchDirs.forEach((dir) => {
      if (!fs.existsSync(dir)) {
        return;
      }
      fs.watch(dir, { recursive: true }, (eventType, filename) => {
        if (filename && filename.endsWith('.ts') && !filename.endsWith('.test.ts')) {
          console.log(`[agent-interface-sync] Provider changed: ${filename}`);
          debouncedSync();
        }
      });
    });
  }
};

run();
