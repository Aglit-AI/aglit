#!/usr/bin/env node
'use strict';
// Derive a narrow metadata overlay from the canonical generator output. Preserve
// the build cohort's other generated operations (including System prompt fixes).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ts = require('typescript');
const args = process.argv.slice(2);
function option(name) { const i = args.indexOf(name); if (i < 0 || !args[i + 1]) throw Error(`Required: ${name}`); return path.resolve(args[i + 1]); }
const basePath = option('--base');
const generatedPath = option('--generated');
const outputPath = option('--output');
if (basePath === outputPath || generatedPath === outputPath) throw Error('Output must be separate from source inputs');
const base = fs.readFileSync(basePath, 'utf8');
const generated = fs.readFileSync(generatedPath, 'utf8');
function nodes(text) {
  const source = ts.createSourceFile('runtime-api-types.ts', text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) throw Error('Generated metadata has syntax errors');
  const result = {};
  function visit(node) {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === 'ExecuteOnDeviceComputerToolInput') result.input = node;
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === 'executeOnDeviceComputerTool' && ts.isObjectLiteralExpression(node.initializer)) {
      const schema = node.initializer.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(source) === 'requestBodySchema');
      if (schema) { if (result.schema) throw Error('Ambiguous operation schema'); result.schema = schema; }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (!result.input || !result.schema) throw Error('Missing canonical operation closure');
  return { source, ...result };
}
const before = nodes(base), after = nodes(generated);
let output = base;
for (const key of ['input', 'schema'].sort((a,b) => before[b].getStart(before.source) - before[a].getStart(before.source))) {
  const node = before[key], replacement = after[key];
  output = output.slice(0, node.getStart(before.source)) + replacement.getText(after.source) + output.slice(node.end);
}
nodes(output);
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, output);
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
fs.writeFileSync(outputPath + '.provenance.json', JSON.stringify({ operation: 'executeOnDeviceComputerTool',
  basePath, baseSHA256: hash(base), generatedPath, generatedSHA256: hash(generated), outputSHA256: hash(output),
  replacedNodes: ['ExecuteOnDeviceComputerToolInput', 'RUNTIME_API_ROUTE_DEFS.executeOnDeviceComputerTool.requestBodySchema'] }, null, 2) + '\n');
console.log(JSON.stringify({ output: outputPath, sha256: hash(output) }));
