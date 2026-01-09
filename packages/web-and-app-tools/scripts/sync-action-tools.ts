#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const projectRoot = path.resolve(__dirname, '..');
const toolsRoot = path.join(projectRoot, 'src', 'tools');
const sharedRoot = path.join(projectRoot, 'src', 'shared');
const generatedTypesPath = path.join(projectRoot, 'src', 'generated', 'action-tool-types.ts');
const sdkDistRoot = path.resolve(projectRoot, '..', 'sdk', 'dist');
const TOOL_SESSION = 'web-and-app-tools';

const ensureDir = (dir: string) => {
  fs.mkdirSync(dir, { recursive: true });
};

const copyDir = (source: string, target: string) => {
  if (!fs.existsSync(source)) return;
  const stats = fs.statSync(source);
  if (!stats.isDirectory()) return;

  fs.mkdirSync(target, { recursive: true });
  const entries = fs.readdirSync(source, { withFileTypes: true });
  for (const entry of entries) {
    const sourcePath = path.join(source, entry.name);
    const targetPath = path.join(target, entry.name);
    if (entry.isDirectory()) {
      copyDir(sourcePath, targetPath);
    } else {
      fs.copyFileSync(sourcePath, targetPath);
    }
  }
};

const readJson = (filePath: string) => {
  const raw = fs.readFileSync(filePath, 'utf-8');
  return JSON.parse(raw);
};

const resolveSchema = (schema: any, spec: any, seen = new Set<any>()): any => {
  if (!schema || typeof schema !== 'object') {
    return schema;
  }
  if (schema.$ref) {
    const resolved = resolvePointer(spec, schema.$ref);
    return resolveSchema(resolved, spec, seen);
  }
  if (seen.has(schema)) {
    return schema;
  }
  seen.add(schema);

  if (Array.isArray(schema)) {
    return schema.map(entry => resolveSchema(entry, spec, seen));
  }

  const clone: Record<string, any> = Array.isArray(schema) ? [] : { ...schema };

  if (schema.properties) {
    const resolvedProps: Record<string, any> = {};
    Object.entries(schema.properties).forEach(([key, value]) => {
      resolvedProps[key] = resolveSchema(value, spec, seen);
    });
    clone.properties = resolvedProps;
  }

  if (schema.items) {
    clone.items = resolveSchema(schema.items, spec, seen);
  }

  if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
    clone.additionalProperties = resolveSchema(schema.additionalProperties, spec, seen);
  }

  if (schema.allOf) {
    clone.allOf = schema.allOf.map((entry: any) => resolveSchema(entry, spec, seen));
  }

  if (schema.anyOf) {
    clone.anyOf = schema.anyOf.map((entry: any) => resolveSchema(entry, spec, seen));
  }

  if (schema.oneOf) {
    clone.oneOf = schema.oneOf.map((entry: any) => resolveSchema(entry, spec, seen));
  }

  return clone;
};

const resolvePointer = (spec: any, pointer: string) => {
  const trimmed = pointer.replace(/^#\//, '');
  const parts = trimmed.split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  return parts.reduce((acc, key) => (acc && acc[key] !== undefined ? acc[key] : undefined), spec);
};

type SampleUtteranceConfig = {
  utterance: string;
  fixedInputs?: Record<string, unknown>;
};

const buildMetadata = (params: {
  toolId: string;
  name: string;
  description: string;
  categories: string[];
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  website?: string;
  appId?: string;
  sampleUtterances?: SampleUtteranceConfig[];
  entryPoint: string;
  language: string;
}) => ({
  name: params.name,
  description: params.description,
  categories: params.categories,
  type: 'script',
  sessionId: TOOL_SESSION,
  storagePath: `${TOOL_SESSION}/${params.toolId}`,
  inputSchema: params.inputSchema,
  outputSchema: params.outputSchema,
  entryPoint: params.entryPoint,
  language: params.language,
  ...(params.sampleUtterances && params.sampleUtterances.length > 0
    ? { sampleUtterances: params.sampleUtterances }
    : {}),
  ...(params.website ? { website: params.website } : {}),
  ...(params.appId ? { appId: params.appId } : {}),
});

const transpileTsToJs = (inputPath: string, outputPath: string) => {
  const source = fs.readFileSync(inputPath, 'utf-8');
  const hasShebang = source.startsWith('#!');
  const shebang = hasShebang ? source.split('\n')[0] : '';
  const sourceBody = hasShebang ? source.split('\n').slice(1).join('\n') : source;

  const result = ts.transpileModule(sourceBody, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ES2020,
      esModuleInterop: true,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      skipLibCheck: true,
    },
  });

  // Add .js extensions to relative imports for ESM compatibility
  let outputText = result.outputText;
  outputText = outputText.replace(
    /from\s+['"](\.[^'"]+)['"]/g,
    (match, importPath) => {
      if (!importPath.endsWith('.js') && !importPath.endsWith('.json')) {
        return `from '${importPath}.js'`;
      }
      return match;
    }
  );
  outputText = outputText.replace(
    /require\(['"](\.[^'"]+)['"]\)/g,
    (match, importPath) => {
      if (!importPath.endsWith('.js') && !importPath.endsWith('.json')) {
        return `require('${importPath}.js')`;
      }
      return match;
    }
  );

  const output = hasShebang ? `${shebang}\n${outputText}` : outputText;
  fs.writeFileSync(outputPath, output, 'utf-8');
};

const copySharedWithJs = (targetDir: string) => {
  copyDir(sharedRoot, targetDir);
  const entries = fs.readdirSync(targetDir);
  for (const entry of entries) {
    if (!entry.endsWith('.ts')) continue;
    const inputPath = path.join(targetDir, entry);
    const outputPath = path.join(targetDir, entry.replace(/\.ts$/, '.js'));
    transpileTsToJs(inputPath, outputPath);
  }
};

const copySdkDist = (targetDir: string) => {
  if (!fs.existsSync(sdkDistRoot)) {
    console.warn(`⚠️  SDK dist not found at ${sdkDistRoot}.`);
    return;
  }
  const sdkTarget = path.join(targetDir, 'sdk');
  copyDir(sdkDistRoot, sdkTarget);
  // Add package.json to mark SDK as CommonJS (parent package has "type": "module")
  fs.writeFileSync(
    path.join(sdkTarget, 'package.json'),
    JSON.stringify({ type: 'commonjs' }, null, 2) + '\n',
    'utf-8'
  );
};

const syncSpec = (specPath: string): string => {
  const spec = readJson(specPath);

  const toolId = String(spec['x-tool-id'] || '').trim();
  if (!toolId) {
    throw new Error(`Missing x-tool-id in ${specPath}`);
  }

  const name =
    (typeof spec['x-tool-name'] === 'string' && spec['x-tool-name'].trim()) ||
    (typeof spec?.info?.title === 'string' && spec.info.title.trim()) ||
    toolId;

  const description =
    (typeof spec?.info?.description === 'string' && spec.info.description.trim()) ||
    `Action tool for ${name}.`;

  const categories = Array.isArray(spec['x-tool-categories'])
    ? spec['x-tool-categories'].map((value: any) => String(value)).filter(Boolean)
    : ['Web'];

  const website =
    typeof spec['x-tool-website'] === 'string' && spec['x-tool-website'].trim()
      ? spec['x-tool-website'].trim()
      : undefined;

  const appId =
    typeof spec['x-tool-app-id'] === 'string' && spec['x-tool-app-id'].trim()
      ? spec['x-tool-app-id'].trim()
      : undefined;
  const sampleUtterances: SampleUtteranceConfig[] | undefined = Array.isArray(spec['x-tool-sample-utterances'])
    ? spec['x-tool-sample-utterances']
        .map((entry: any): SampleUtteranceConfig | null => {
          if (typeof entry === 'string') {
            const trimmed = entry.trim();
            return trimmed ? { utterance: trimmed } : null;
          }
          if (entry && typeof entry === 'object' && typeof entry.utterance === 'string') {
            const trimmed = entry.utterance.trim();
            if (!trimmed) return null;
            const fixedInputs = entry.fixedInputs && typeof entry.fixedInputs === 'object' && !Array.isArray(entry.fixedInputs)
              ? entry.fixedInputs
              : undefined;
            return fixedInputs ? { utterance: trimmed, fixedInputs } : { utterance: trimmed };
          }
          return null;
        })
        .filter((entry: SampleUtteranceConfig | null): entry is SampleUtteranceConfig => entry !== null)
    : undefined;

  const inputPointer =
    typeof spec['x-tool-input-schema'] === 'string'
      ? spec['x-tool-input-schema']
      : '#/components/schemas/ToolInput';
  const outputPointer =
    typeof spec['x-tool-output-schema'] === 'string'
      ? spec['x-tool-output-schema']
      : '#/components/schemas/ToolOutput';

  const inputSchema = resolvePointer(spec, inputPointer);
  const outputSchema = resolvePointer(spec, outputPointer);
  if (!inputSchema || !outputSchema) {
    throw new Error(`Missing input/output schema for ${toolId} in ${specPath}`);
  }

  const resolvedInputSchema = resolveSchema(inputSchema, spec);
  const resolvedOutputSchema = resolveSchema(outputSchema, spec);

  const toolDir = path.join(toolsRoot, toolId);
  ensureDir(toolDir);
  const toolSharedDir = path.join(toolDir, 'shared');
  copySharedWithJs(toolSharedDir);
  copySdkDist(toolSharedDir);
  if (fs.existsSync(generatedTypesPath)) {
    fs.copyFileSync(generatedTypesPath, path.join(toolSharedDir, 'action-tool-types.ts'));
  }

  const mainTsPath = path.join(toolDir, 'main.ts');
  const mainJsPath = path.join(toolDir, 'main.js');
  let entryPoint = 'main.ts';
  let language = 'typescript';
  if (fs.existsSync(mainTsPath)) {
    transpileTsToJs(mainTsPath, mainJsPath);
    entryPoint = 'main.js';
    language = 'javascript';
  }

  const metadata = buildMetadata({
    toolId,
    name,
    description,
    categories,
    inputSchema: resolvedInputSchema,
    outputSchema: resolvedOutputSchema,
    entryPoint,
    language,
    ...(sampleUtterances ? { sampleUtterances } : {}),
    ...(website ? { website } : {}),
    ...(appId ? { appId } : {}),
  });

  fs.writeFileSync(path.join(toolDir, 'metadata.json'), `${JSON.stringify(metadata, null, 2)}\n`, 'utf-8');

  const mainPath = path.join(toolDir, 'main.ts');
  if (!fs.existsSync(mainPath)) {
    console.warn(`⚠️  Missing main.ts for ${toolId} at ${mainPath}`);
  }

  return toolId;
};

const run = () => {
  if (!fs.existsSync(toolsRoot)) {
    console.warn(`No tools directory found at ${toolsRoot}`);
    return;
  }

  // Scan each tool directory for spec.openapi.json
  const toolDirs = fs
    .readdirSync(toolsRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name);

  const specFiles: string[] = [];
  for (const toolDir of toolDirs) {
    const specPath = path.join(toolsRoot, toolDir, 'spec.openapi.json');
    if (fs.existsSync(specPath)) {
      specFiles.push(specPath);
    }
  }

  if (specFiles.length === 0) {
    console.warn('No action tool specs found (looking for spec.openapi.json in each tool folder).');
    return;
  }

  const synced: string[] = [];
  for (const specPath of specFiles) {
    try {
      synced.push(syncSpec(specPath));
    } catch (error) {
      console.error(`Failed to sync ${specPath}:`, error);
    }
  }

  console.log(`Synced ${synced.length} action tool spec(s): ${synced.join(', ')}`);
};

run();
