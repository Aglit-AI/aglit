#!/usr/bin/env node

// Provider-facing schemas are flattened for Gemini. Exact action schemas retain
// unions for execution validation and must not be flattened to satisfy this check.
const fs = require('fs');
const path = require('path');
const ts = require('typescript');
const FORBIDDEN_KEYS = new Set(['$ref', 'anyOf', 'oneOf', 'allOf']);

function findForbiddenKeys(value, location, issues = []) {
  if (!value || typeof value !== 'object') return issues;
  for (const [key, child] of Object.entries(value)) {
    const childPath = `${location}.${key}`;
    if (FORBIDDEN_KEYS.has(key)) issues.push(childPath);
    findForbiddenKeys(child, childPath, issues);
  }
  return issues;
}

function validateGeneratedSchemas(content) {
  const source = ts.createSourceFile('tool-schemas.ts', content, ts.ScriptTarget.Latest, true);
  let schemas;
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (declaration.name.getText(source) !== 'TOOL_SCHEMAS') continue;
      if (!declaration.initializer || !ts.isObjectLiteralExpression(declaration.initializer)) {
        throw new Error('TOOL_SCHEMAS must be a generated JSON object');
      }
      schemas = JSON.parse(declaration.initializer.getText(source));
    }
  }
  if (!schemas || !Object.keys(schemas).length) throw new Error('Generated TOOL_SCHEMAS is missing or empty');
  const issues = [];
  for (const [toolId, definition] of Object.entries(schemas)) {
    if (!definition || !Object.hasOwn(definition, 'inputSchema')) {
      throw new Error(`${toolId} is missing its provider input schema`);
    }
    findForbiddenKeys(definition.inputSchema, `${toolId}.inputSchema`, issues);
    findForbiddenKeys(definition.outputSchema, `${toolId}.outputSchema`, issues);
  }
  return issues;
}

function main() {
  const generatedPath = path.resolve(__dirname, '../../packages/types/src/generated/tool-schemas.ts');
  try {
    const issues = validateGeneratedSchemas(fs.readFileSync(generatedPath, 'utf8'));
    if (issues.length) {
      console.error('Gemini-incompatible provider schemas:\n' + issues.join('\n'));
      process.exitCode = 1;
      return;
    }
    console.log('Provider-facing tool schemas are Gemini-compatible; exact action validation is preserved.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { validateGeneratedSchemas };
if (require.main === module) main();
