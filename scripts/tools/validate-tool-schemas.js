#!/usr/bin/env node

/**
 * Validates tool schemas for Gemini compatibility.
 *
 * Gemini's function calling API does not support:
 * - $ref (JSON Schema references)
 * - anyOf, oneOf, allOf (union types)
 *
 * This script checks tool schemas and fails if any incompatible constructs are found.
 */

const fs = require('fs');
const path = require('path');

const TOOL_SCHEMAS_PATH = path.join(__dirname, '..', '..', 'packages', 'types', 'schema', 'tool-schemas');
const FORBIDDEN_KEYS = ['$ref', 'anyOf', 'oneOf', 'allOf'];

function findForbiddenKeys(obj, path = '', results = []) {
  if (obj === null || typeof obj !== 'object') {
    return results;
  }

  if (Array.isArray(obj)) {
    obj.forEach((item, index) => {
      findForbiddenKeys(item, `${path}[${index}]`, results);
    });
  } else {
    for (const [key, value] of Object.entries(obj)) {
      const currentPath = path ? `${path}.${key}` : key;

      if (FORBIDDEN_KEYS.includes(key)) {
        results.push({
          key,
          path: currentPath,
          value: typeof value === 'string' ? value : JSON.stringify(value).substring(0, 100)
        });
      }

      findForbiddenKeys(value, currentPath, results);
    }
  }

  return results;
}

function validateYamlFile(filePath) {
  // We'll check the raw file content for forbidden patterns
  // This works for both YAML and generated JSON/TS files
  const content = fs.readFileSync(filePath, 'utf8');
  const issues = [];

  for (const key of FORBIDDEN_KEYS) {
    // Check for the key in various formats
    const patterns = [
      new RegExp(`"\\${key}"\\s*:`, 'g'),  // "$ref":
      new RegExp(`'\\${key}'\\s*:`, 'g'),  // '$ref':
      new RegExp(`^\\s*\\${key}\\s*:`, 'gm'), // $ref: (YAML style)
    ];

    for (const pattern of patterns) {
      const matches = content.match(pattern);
      if (matches) {
        issues.push({
          file: filePath,
          key,
          count: matches.length
        });
        break;
      }
    }
  }

  return issues;
}

function main() {
  console.log('Validating tool schemas for Gemini compatibility...\n');

  const allIssues = [];

  // Only check the generated TypeScript file.
  // Source YAML files can use $ref - the sync script resolves them.
  // We only need to ensure the generated output is Gemini-compatible.
  const generatedTsPath = path.join(
    __dirname,
    '..',
    '..',
    'packages',
    'types',
    'src',
    'generated',
    'tool-schemas.ts'
  );
  if (fs.existsSync(generatedTsPath)) {
    const issues = validateYamlFile(generatedTsPath);
    allIssues.push(...issues);
  } else {
    console.error('❌ Generated tool schemas file not found at:');
    console.error(`   ${generatedTsPath}`);
    console.error('\nRun "node scripts/sync/sync-tool-interface.js" to generate it.\n');
    process.exit(1);
  }

  if (allIssues.length > 0) {
    console.error('❌ Found Gemini-incompatible constructs in tool schemas:\n');

    for (const issue of allIssues) {
      console.error(`  ${issue.file}:`);
      console.error(`    - "${issue.key}" found ${issue.count} time(s)`);
      console.error('');
    }

    console.error('Gemini function calling does not support:');
    console.error('  - $ref (JSON Schema references) - inline the schema instead');
    console.error('  - anyOf, oneOf, allOf (union types) - use simpler types');
    console.error('\nPlease fix these issues before committing.\n');

    process.exit(1);
  }

  console.log('✅ All tool schemas are Gemini-compatible!\n');
  process.exit(0);
}

main();
