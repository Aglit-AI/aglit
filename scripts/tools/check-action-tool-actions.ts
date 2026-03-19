#!/usr/bin/env node
/**
 * Validate Action Tool Coverage
 *
 * Ensures every action enum defined in spec.openapi.json is referenced in the tool's main script.
 * Run from monorepo root: node --experimental-strip-types scripts/tools/check-action-tool-actions.ts
 */
const fs = require('node:fs');
const path = require('node:path');

const monorepoRoot = path.resolve(__dirname, '..', '..');
const packagesRoot = path.join(monorepoRoot, 'packages');

const toolPackagePaths = [
  path.join(packagesRoot, 'default-workspace', 'src', 'tools'),
  path.join(packagesRoot, 'default-workspace', 'src', 'tools', 'app-tools', 'tools'),
  path.join(packagesRoot, 'default-workspace', 'src', 'tools', 'device-tools', 'tools'),
];

const readJson = (filePath: string) => JSON.parse(fs.readFileSync(filePath, 'utf-8'));

const resolvePointer = (spec: any, pointer: string) => {
  const trimmed = pointer.replace(/^#\//, '');
  const parts = trimmed.split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  return parts.reduce((acc, key) => (acc && acc[key] !== undefined ? acc[key] : undefined), spec);
};

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const findSpecFiles = () => {
  const specFiles: string[] = [];
  for (const toolsDir of toolPackagePaths) {
    if (!fs.existsSync(toolsDir)) continue;
    const toolDirs = fs.readdirSync(toolsDir, { withFileTypes: true })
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

const loadImplementationSources = (toolDir: string): Array<{ path: string; contents: string }> => {
  const sources: Array<{ path: string; contents: string }> = [];
  const tsPath = path.join(toolDir, 'main.ts');
  const jsPath = path.join(toolDir, 'main.js');
  if (fs.existsSync(tsPath)) {
    sources.push({ path: tsPath, contents: fs.readFileSync(tsPath, 'utf-8') });
  }

  if (sources.length === 0 && fs.existsSync(jsPath)) {
    sources.push({ path: jsPath, contents: fs.readFileSync(jsPath, 'utf-8') });
  }

  const generatedIndexTs = path.join(toolDir, 'actions', 'generated', 'index.ts');
  const generatedIndexJs = path.join(toolDir, 'actions', 'generated', 'index.js');
  if (fs.existsSync(generatedIndexTs)) {
    sources.push({ path: generatedIndexTs, contents: fs.readFileSync(generatedIndexTs, 'utf-8') });
  } else if (fs.existsSync(generatedIndexJs)) {
    sources.push({ path: generatedIndexJs, contents: fs.readFileSync(generatedIndexJs, 'utf-8') });
  }

  return sources;
};

const run = () => {
  const specFiles = findSpecFiles();
  if (specFiles.length === 0) {
    console.log('No action tool specs found.');
    return;
  }

  const missing: string[] = [];

  for (const specPath of specFiles) {
    const spec = readJson(specPath);
    const toolId = spec['x-tool-id'] || path.basename(path.dirname(specPath));
    const inputPointer =
      typeof spec['x-tool-input-schema'] === 'string'
        ? spec['x-tool-input-schema']
        : '#/components/schemas/ToolInput';
    const inputSchema = resolvePointer(spec, inputPointer);
    const actionSchema = inputSchema?.properties?.action;
    const actions = Array.isArray(actionSchema?.enum) ? actionSchema.enum : [];

    if (actions.length === 0) {
      continue;
    }

    const toolDir = path.dirname(specPath);
    const implementationSources = loadImplementationSources(toolDir);
    if (implementationSources.length === 0) {
      missing.push(`${toolId}: missing implementation source (main.ts/main.js/actions/generated/index.ts)`);
      continue;
    }

    const combinedSource = implementationSources.map(entry => entry.contents).join('\n');

    for (const action of actions) {
      const pattern = new RegExp(`["'\`]${escapeRegex(String(action))}["'\`]`);
      if (!pattern.test(combinedSource)) {
        const sourcePaths = implementationSources
          .map(entry => path.relative(monorepoRoot, entry.path))
          .join(', ');
        missing.push(`${toolId}: action "${action}" not referenced in ${sourcePaths}`);
      }
    }
  }

  if (missing.length > 0) {
    console.error('Missing action handling for action tools:');
    for (const entry of missing) {
      console.error(`- ${entry}`);
    }
    process.exit(1);
  }

  console.log('All action enums are referenced in tool implementations.');
};

run();
