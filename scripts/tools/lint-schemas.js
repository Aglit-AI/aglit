#!/usr/bin/env node

/**
 * Schema Linter - Ensures strong typing in OpenAPI and tool schemas
 *
 * Checks for:
 * - `type: object` without properties defined (weak typing)
 * - Empty objects that should have defined structure
 */

const fs = require('fs');
const path = require('path');
const yaml = require('yaml');

const SCHEMA_DIRS = [
  'packages/types/schema/api',
  'packages/types/schema/tool-schemas',
];

let hasErrors = false;
let warningCount = 0;
let errorCount = 0;

function checkForWeakObjectTypes(obj, filePath, jsonPath = '') {
  if (!obj || typeof obj !== 'object') return;

  // Check if this is a weak object type
  if (obj.type === 'object') {
    const hasProperties = obj.properties && Object.keys(obj.properties).length > 0;
    const hasAdditionalProperties = obj.additionalProperties !== undefined;
    const hasRef = obj.$ref !== undefined;
    const hasAllOf = obj.allOf !== undefined;
    const hasOneOf = obj.oneOf !== undefined;
    const hasAnyOf = obj.anyOf !== undefined;
    // x-dynamic-type: true explicitly marks intentionally dynamic types (JSON schemas, etc.)
    const isExplicitlyDynamic = obj['x-dynamic-type'] === true;

    // Weak object: type: object with no structure defined
    if (!hasProperties && !hasAdditionalProperties && !hasRef && !hasAllOf && !hasOneOf && !hasAnyOf && !isExplicitlyDynamic) {
      console.error(`❌ ${filePath}:${jsonPath}`);
      console.error(`   Weak type: "type: object" without properties or additionalProperties`);
      console.error(`   Fix: Define properties, use "additionalProperties: true", or add "x-dynamic-type: true"\n`);
      hasErrors = true;
      errorCount++;
    }
  }

  // Recurse into nested objects
  if (Array.isArray(obj)) {
    obj.forEach((item, index) => {
      checkForWeakObjectTypes(item, filePath, `${jsonPath}[${index}]`);
    });
  } else {
    for (const [key, value] of Object.entries(obj)) {
      checkForWeakObjectTypes(value, filePath, jsonPath ? `${jsonPath}.${key}` : key);
    }
  }
}

function lintFile(filePath) {
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const parsed = yaml.parse(content);
    checkForWeakObjectTypes(parsed, filePath);
  } catch (error) {
    console.warn(`⚠️  Failed to parse ${filePath}: ${error.message}`);
    warningCount++;
  }
}

function findYamlFiles(dir) {
  const files = [];

  if (!fs.existsSync(dir)) {
    return files;
  }

  const entries = fs.readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...findYamlFiles(fullPath));
    } else if (entry.name.endsWith('.yaml') || entry.name.endsWith('.yml')) {
      files.push(fullPath);
    }
  }

  return files;
}

// Main
const workspaceRoot = path.resolve(__dirname, '..', '..');

console.log('🔍 Linting schemas for weak types...\n');

for (const schemaDir of SCHEMA_DIRS) {
  const fullDir = path.join(workspaceRoot, schemaDir);
  const files = findYamlFiles(fullDir);

  for (const file of files) {
    lintFile(file);
  }
}

console.log('─'.repeat(50));

if (hasErrors) {
  console.log(`\n❌ Found ${errorCount} weak type error(s)`);
  console.log('   Weak "type: object" prevents TypeScript from generating proper types.');
  console.log('   Always define properties or use additionalProperties with a value type.\n');
  process.exit(1);
} else {
  console.log('\n✅ All schemas have strong types\n');
}

if (warningCount > 0) {
  console.log(`⚠️  ${warningCount} file(s) could not be parsed\n`);
}
