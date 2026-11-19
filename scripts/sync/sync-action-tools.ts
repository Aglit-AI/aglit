#!/usr/bin/env node
/**
 * Sync Action Tools
 *
 * Generates metadata.json for action tools across all tool packages:
 * - tools
 * - app-tools
 * - device-tools
 *
 * This script:
 * 1. Reads OpenAPI specs from each tool
 * 2. Resolves $ref pointers
 * 3. Generates metadata.json with resolved schemas
 * 4. Transpiles main.ts to main.js
 * 5. Copies shared utilities to each tool's shared/ directory
 *
 * Run from monorepo root: node --experimental-strip-types scripts/sync-action-tools.ts
 */
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { buildSync } = require('esbuild');
const { copyRuntimeDependencies } = require('./tool-runtime-dependencies.cjs');
const { collectRelativeImportSpecifiers } = require('./relative-import-specifiers.cjs');
const { withWorkspaceDistLock } = require('../build/workspace-dist-lock.cjs');

// Root of the monorepo
const monorepoRoot = path.resolve(__dirname, '..', '..');
const packagesRoot = path.join(monorepoRoot, 'packages');

const sourceToolsRoot = path.join(packagesRoot, 'root-workspace', 'src', 'tools');
const distToolsRoot = path.join(packagesRoot, 'root-workspace', 'dist', 'tools');

// Shared utilities and generated types are stored in root-workspace/src/tools
const sharedRoot = path.join(sourceToolsRoot, 'shared-runtime');
// One authored native adapter is packaged into dependency-free custom runtimes.
const nativeAdapterSource = path.join(packagesRoot, 'sdk', 'src', 'native-control-adapter.ts');
const liveStreamTypesSource = path.join(packagesRoot, 'types', 'src', 'live-stream-types.ts');
const generatedTypesPath = path.join(
  sourceToolsRoot,
  'generated',
  'action-tool-types.ts'
);


type ToolPackage = {
  id: string;
  toolsRoot: string;
  distToolsRoot: string;
  sessionId: string;
  storagePrefix: string;
};

const toolPackages: ToolPackage[] = [
  {
    id: 'tools',
    toolsRoot: sourceToolsRoot,
    distToolsRoot: distToolsRoot,
    sessionId: 'tools',
    storagePrefix: 'tools',
  },
  {
    id: 'app-tools',
    toolsRoot: path.join(sourceToolsRoot, 'app-tools', 'tools'),
    distToolsRoot: path.join(distToolsRoot, 'app-tools', 'tools'),
    sessionId: 'app-tools',
    storagePrefix: 'app-tools',
  },
  {
    id: 'device-tools',
    toolsRoot: path.join(sourceToolsRoot, 'device-tools', 'tools'),
    distToolsRoot: path.join(distToolsRoot, 'device-tools', 'tools'),
    sessionId: 'device-tools',
    storagePrefix: 'device-tools',
  },
];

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
      if (!fs.existsSync(sourcePath)) continue;
      fs.copyFileSync(sourcePath, targetPath);
    }
  }
};

const normalizePath = (value: string): string => value.replace(/\\/g, '/');

const remapSourcePathForOutput = (resolvedPath: string, outputFilePath: string): string => {
  const normalizedResolvedPath = path.resolve(resolvedPath);
  const normalizedOutputPath = path.resolve(outputFilePath);

  if (
    normalizedOutputPath.startsWith(distToolsRoot) &&
    normalizedResolvedPath.startsWith(sourceToolsRoot)
  ) {
    return path.join(
      distToolsRoot,
      path.relative(sourceToolsRoot, normalizedResolvedPath)
    );
  }

  return normalizedResolvedPath;
};

const BLOCKED_TOOL_SUPPORT_DIR_NAMES = new Set(
  [
    '.git',
    '.hg',
    '.svn',
    'node_modules',
    '.pnpm',
    '.yarn',
    '.cache',
    'cache',
    'caches',
    'tmp',
    'temp',
    'library',
    'application support',
    '.ssh',
  ].map(name => name.toLowerCase())
);
const BLOCKED_TOOL_SUPPORT_FILE_EXTENSIONS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.crt',
  '.cer',
  '.der',
  '.dmg',
  '.pkg',
  '.iso',
]);
const BLOCKED_TOOL_SUPPORT_FILE_NAMES = new Set([
  '.npmrc',
  'id_rsa',
  'id_ed25519',
  'known_hosts',
  'authorized_keys',
]);

const isSensitiveToolSupportPath = (relativePath: string, isDirectory: boolean): boolean => {
  const normalizedRelativePath = normalizePath(relativePath).replace(/^\.\/+/, '');
  if (!normalizedRelativePath) return false;
  const parts = normalizedRelativePath
    .split('/')
    .map(part => part.trim())
    .filter(Boolean);
  const baseName = (parts[parts.length - 1] || '').toLowerCase();

  if (baseName === '.ds_store' || baseName === '.npm') return true;
  if (/^\.env(\.|$)/i.test(baseName)) return true;

  if (isDirectory) {
    if (BLOCKED_TOOL_SUPPORT_DIR_NAMES.has(baseName)) return true;
  } else {
    if (BLOCKED_TOOL_SUPPORT_FILE_NAMES.has(baseName)) return true;
    if (BLOCKED_TOOL_SUPPORT_FILE_EXTENSIONS.has(path.extname(baseName))) return true;
  }

  const loweredPath = normalizedRelativePath.toLowerCase();
  if (/(^|\/)library\/caches(\/|$)/.test(loweredPath)) return true;
  if (/(^|\/)library\/logs(\/|$)/.test(loweredPath)) return true;
  if (/(^|\/)\.cache(\/|$)/.test(loweredPath)) return true;
  return false;
};

const shouldSkipToolSupportPath = (relativePath: string, isDirectory: boolean): boolean => {
  if (isSensitiveToolSupportPath(relativePath, isDirectory)) return true;
  const baseName = path.basename(relativePath).toLowerCase();
  if (baseName === 'spec.openapi.json') return true;
  if (baseName === 'action-schemas.generated.json') return true;
  if (baseName.endsWith('.openapi.json')) return true;
  if (/\.(e2e\.)?test\./i.test(baseName)) return true;
  if (baseName === 'action-tool-types.ts' || baseName === 'action-tool-types.js') return true;
  return false;
};

const copyToolSupportDir = (sourceRoot: string, targetRoot: string, relativePath = '') => {
  const sourceDir = path.join(sourceRoot, relativePath);
  if (!fs.existsSync(sourceDir)) return;

  const entries = fs.readdirSync(sourceDir, { withFileTypes: true });
  for (const entry of entries) {
    const nextRelativePath = normalizePath(path.join(relativePath, entry.name));
    const sourcePath = path.join(sourceRoot, nextRelativePath);
    const targetPath = path.join(targetRoot, nextRelativePath);

    if (shouldSkipToolSupportPath(nextRelativePath, entry.isDirectory())) {
      continue;
    }

    if (entry.isDirectory()) {
      copyToolSupportDir(sourceRoot, targetRoot, nextRelativePath);
      continue;
    }
    if (entry.isFile()) {
      ensureDir(path.dirname(targetPath));
      fs.copyFileSync(sourcePath, targetPath);
    }
  }
};

// Copy support/source files shipped with a tool (including TypeScript sources for recovery/debugging).
// Tool-local shared/ must be preserved because some tools ship custom runtime helpers there.
const copyToolSupportFiles = (srcToolDir: string, distToolDir: string) => {
  if (!fs.existsSync(srcToolDir)) return;
  ensureDir(distToolDir);
  copyToolSupportDir(srcToolDir, distToolDir);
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

const toStringActionEnum = (schema: any): string[] => {
  const values = schema?.properties?.action?.enum;
  if (!Array.isArray(values)) return [];
  return values.map((value: unknown) => String(value)).filter(Boolean);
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
  appIcon?: string;
  sampleUtterances?: SampleUtteranceConfig[];
  entryPoint: string;
  language: string;
  sessionId: string;
  storagePrefix: string;
  dependencyAlias?: string;
  dependencies?: Record<string, unknown>;
  isReadOnly?: boolean | string[];
  requiresAuth?: boolean;
  oauthProviderId?: string;
}) => ({
  name: params.name,
  description: params.description,
  categories: params.categories,
  type: 'script',
  sessionId: params.sessionId,
  storagePath: `${params.storagePrefix}/${params.toolId}`,
  inputSchema: params.inputSchema,
  outputSchema: params.outputSchema,
  entryPoint: params.entryPoint,
  language: params.language,
  ...(params.sampleUtterances && params.sampleUtterances.length > 0
    ? { sampleUtterances: params.sampleUtterances }
    : {}),
  ...(params.website ? { website: params.website } : {}),
  ...(params.appId ? { appId: params.appId } : {}),
  ...(params.appIcon ? { appIcon: params.appIcon } : {}),
  ...(params.dependencyAlias ? { dependencyAlias: params.dependencyAlias } : {}),
  ...(params.dependencies ? { dependencies: params.dependencies } : {}),
  ...(params.isReadOnly !== undefined ? { isReadOnly: params.isReadOnly } : {}),
  ...(params.requiresAuth !== undefined ? { requiresAuth: params.requiresAuth } : {}),
  ...(params.oauthProviderId ? { oauthProviderId: params.oauthProviderId } : {}),
});

const rewriteWebSdkImportPath = (importPath: string): string => {
  if (!/web-sdk$/.test(importPath)) {
    return importPath;
  }
  const segments = importPath.split('/');
  const upLevels = segments.filter(segment => segment === '..').length;
  if (upLevels < 2) {
    return importPath;
  }
  const firstUpLevelIndex = segments.indexOf('..');
  if (firstUpLevelIndex === -1) {
    return importPath;
  }
  segments.splice(firstUpLevelIndex, 1);
  return segments.join('/');
};

const resolveRelativeImportPath = (
  sourceFilePath: string,
  outputFilePath: string,
  importPath: string
): string => {
  if (!importPath.startsWith('.')) {
    return importPath;
  }

  if (importPath.endsWith('.js') || importPath.endsWith('.json')) {
    const resolvedPath = remapSourcePathForOutput(
      path.resolve(path.dirname(sourceFilePath), importPath),
      outputFilePath
    );
    const outputDir = path.dirname(outputFilePath);
    const relativeSpecifier = normalizePath(path.relative(outputDir, resolvedPath));
    return relativeSpecifier.startsWith('.') ? relativeSpecifier : `./${relativeSpecifier}`;
  }

  const resolvedPath = path.resolve(path.dirname(sourceFilePath), importPath);

  try {
    if (fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isDirectory()) {
      const hasIndexTs = fs.existsSync(path.join(resolvedPath, 'index.ts'));
      const hasIndexJs = fs.existsSync(path.join(resolvedPath, 'index.js'));
      if (hasIndexTs || hasIndexJs) {
        return `${importPath}/index.js`;
      }
    }
  } catch {
    // Fall back to .js extension append below.
  }

  return `${importPath}.js`;
};

const transpileTsToJs = (
  inputPath: string,
  outputPath: string,
  options?: { rewriteWebSdkImports?: boolean }
) => {
  if (!fs.existsSync(inputPath)) {
    return;
  }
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
  outputText = outputText.replace(/from\s+['"](\.[^'"]+)['"]/g, (match, importPath) => {
    const rewrittenImportPath = options?.rewriteWebSdkImports
      ? rewriteWebSdkImportPath(importPath)
      : importPath;
    return `from '${resolveRelativeImportPath(inputPath, outputPath, rewrittenImportPath)}'`;
  });
  outputText = outputText.replace(/require\(['"](\.[^'"]+)['"]\)/g, (match, importPath) => {
    const rewrittenImportPath = options?.rewriteWebSdkImports
      ? rewriteWebSdkImportPath(importPath)
      : importPath;
    return `require('${resolveRelativeImportPath(inputPath, outputPath, rewrittenImportPath)}')`;
  });

  const output = hasShebang ? `${shebang}\n${outputText}` : outputText;
  ensureDir(path.dirname(outputPath));
  try {
    fs.writeFileSync(outputPath, output, 'utf-8');
  } catch (error: any) {
    if (error?.code !== 'ENOENT') {
      throw error;
    }
    ensureDir(path.dirname(outputPath));
    fs.writeFileSync(outputPath, output, 'utf-8');
  }
};

const transpileToolSupportTsFiles = (toolDir: string) => {
  if (!fs.existsSync(toolDir)) return;

  const stack = [toolDir];
  while (stack.length > 0) {
    const currentDir = stack.pop();
    if (!currentDir) continue;
    if (!fs.existsSync(currentDir)) continue;

    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!entry.name.endsWith('.ts')) continue;
      if (entry.name === 'main.ts') continue;
      if (entry.name.endsWith('.d.ts')) continue;
      if (/\.(e2e\.)?test\.ts$/i.test(entry.name)) continue;
      if (!fs.existsSync(fullPath)) continue;

      const outputPath = fullPath.replace(/\.ts$/, '.js');
      transpileTsToJs(fullPath, outputPath, { rewriteWebSdkImports: true });
    }
  }
};

const SOURCE_SHARED_RUNTIME_FILES = ['args.ts', 'compact-preview.ts', 'native-controls.ts', 'runtime.ts'] as const;
const SOURCE_SHARED_LEGACY_FILES = [
  'action-tool-types.js',
  'app-tool.js',
  'args.js',
  'runtime.js',
  'schemas.js',
  'web-sdk.js',
  'website-tool.js',
] as const;

const removeIfExists = (targetPath: string) => {
  if (!fs.existsSync(targetPath)) return;
  fs.rmSync(targetPath, { recursive: true, force: true });
};

const stripTypeScriptArtifacts = (rootDir: string) => {
  if (!fs.existsSync(rootDir)) return;

  const stack = [rootDir];
  while (stack.length > 0) {
    const currentDir = stack.pop();
    if (!currentDir) continue;

    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!/\.(?:d\.)?(?:ts|tsx|mts|cts)$/i.test(entry.name)) continue;
      fs.rmSync(fullPath, { force: true });
    }
  }
};

const writeEsmPackageJson = (targetDir: string) => {
  ensureDir(targetDir);
  fs.writeFileSync(
    path.join(targetDir, 'package.json'),
    `${JSON.stringify({ type: 'module' }, null, 2)}\n`,
    'utf-8'
  );
};

const emitSharedRuntime = (fileName: string, inputPath: string, outputPath: string) => {
  if (fileName !== 'native-controls.ts') {
    transpileTsToJs(inputPath, outputPath);
    return;
  }

  // Exported custom tools run without workspace packages. Bundle the canonical
  // adapter and its window ID validator from the same source revision.
  buildSync({
    entryPoints: [nativeAdapterSource],
    outfile: outputPath,
    alias: { '@aglit-ai/types/live-stream-types': liveStreamTypesSource },
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2020',
  });
};

const syncGeneratedRuntimeArtifacts = (targetDir: string) => {
  const generatedDir = path.join(targetDir, 'generated');
  removeIfExists(generatedDir);
  ensureDir(generatedDir);

  for (const fileName of SOURCE_SHARED_RUNTIME_FILES) {
    const moduleName = fileName.replace(/\.ts$/, '');
    const inputPath = fileName === 'native-controls.ts' ? nativeAdapterSource : path.join(targetDir, fileName);
    if (!fs.existsSync(inputPath)) continue;
    const outputPath = path.join(generatedDir, `${moduleName}.js`);
    emitSharedRuntime(fileName, inputPath, outputPath);
    fs.writeFileSync(
      path.join(generatedDir, `${moduleName}.d.ts`),
      `export * from '../${moduleName}';\n`,
      'utf-8'
    );
  }
};

const copySharedWithJs = (targetDir: string, sourceMode: boolean) => {
  if (!preserveSourceRuntimes) {
    fs.copyFileSync(nativeAdapterSource, path.join(sharedRoot, 'native-controls.ts'));
  }
  copyDir(sharedRoot, targetDir);
  // Packaging consumes the canonical adapter without rewriting its source mirror.
  fs.copyFileSync(nativeAdapterSource, path.join(targetDir, 'native-controls.ts'));
  if (sourceMode) {
    const nativeSpecifier = normalizePath(path.relative(targetDir, nativeAdapterSource)).replace(/\.ts$/, '');
    fs.writeFileSync(path.join(targetDir, 'native-controls.ts'), `export { adaptNativeControl } from '${nativeSpecifier}';\n`, 'utf-8');
  }
  if (!fs.existsSync(targetDir)) return;
  const entries = fs.readdirSync(targetDir);
  for (const entry of entries) {
    if (/\.(e2e\.)?test\.(ts|js)$/i.test(entry)) {
      fs.rmSync(path.join(targetDir, entry), { force: true });
      continue;
    }
    if (!entry.endsWith('.ts')) continue;
    if (sourceMode) continue;
    const inputPath = path.join(targetDir, entry);
    const outputPath = path.join(targetDir, entry.replace(/\.ts$/, '.js'));
    emitSharedRuntime(entry, inputPath, outputPath);
  }

  if (sourceMode) {
    for (const fileName of SOURCE_SHARED_LEGACY_FILES) {
      removeIfExists(path.join(targetDir, fileName));
    }
    removeIfExists(path.join(targetDir, 'sdk'));
    syncGeneratedRuntimeArtifacts(targetDir);
    return;
  }

  syncGeneratedRuntimeArtifacts(targetDir);
};

const writeActionToolTypeReExport = (
  targetDir: string,
  typeSourcePath: string,
  sourceMode: boolean
) => {
  const targetPath = path.join(targetDir, 'action-tool-types.ts');
  const targetJsPath = path.join(targetDir, 'action-tool-types.js');
  const hasTypeSource = !!typeSourcePath && fs.existsSync(typeSourcePath);
  if (!hasTypeSource) {
    fs.writeFileSync(targetPath, 'export {};\n', 'utf-8');
    if (sourceMode) {
      removeIfExists(targetJsPath);
    } else {
      fs.writeFileSync(targetJsPath, 'export {};\n', 'utf-8');
    }
    return;
  }

  const relativeSpecifier = normalizePath(path.relative(targetDir, typeSourcePath))
    .replace(/\.ts$/i, '')
    .replace(/\/index$/i, '/index');
  const importSpecifier = relativeSpecifier.startsWith('.')
    ? relativeSpecifier
    : `./${relativeSpecifier}`;
  const contents = [
    '// Auto-generated. Re-exports global action tool types.',
    `export type * from '${importSpecifier}';`,
    '',
  ].join('\n');
  fs.writeFileSync(targetPath, contents, 'utf-8');
  if (sourceMode) {
    removeIfExists(targetJsPath);
  } else {
    transpileTsToJs(targetPath, targetJsPath);
  }
};

const writeToolWebSdkReExport = (targetDir: string, sourceMode: boolean) => {
  const webSdkTsPath = path.join(targetDir, 'web-sdk.ts');
  if (!fs.existsSync(webSdkTsPath)) return;

  const workspaceWebSdkPath = path.join(
    sourceMode ? sourceToolsRoot : distToolsRoot,
    'web-sdk'
  );
  const relativeSpecifier = normalizePath(path.relative(targetDir, workspaceWebSdkPath));
  const importSpecifier = relativeSpecifier.startsWith('.')
    ? relativeSpecifier
    : `./${relativeSpecifier}`;
  fs.writeFileSync(webSdkTsPath, `export * from '${importSpecifier}';\n`, 'utf-8');
  if (sourceMode) {
    removeIfExists(path.join(targetDir, 'web-sdk.js'));
    return;
  }
  transpileTsToJs(webSdkTsPath, path.join(targetDir, 'web-sdk.js'));
};

const syncToolSharedRuntime = (targetDir: string, typeSourcePath: string, sourceMode: boolean) => {
  copySharedWithJs(targetDir, sourceMode);
  writeToolWebSdkReExport(targetDir, sourceMode);
  if (!sourceMode) {
    removeLegacySdkCopy(targetDir);
  }
  writeActionToolTypeReExport(targetDir, typeSourcePath, sourceMode);
  if (!sourceMode) {
    stripTypeScriptArtifacts(targetDir);
  }
};

const syncToolsSharedModules = (toolPackage: ToolPackage) => {
  const sourceSharedDir = path.join(toolPackage.toolsRoot, 'shared');
  if (!fs.existsSync(sourceSharedDir)) {
    return;
  }
  const distSharedDir = path.join(toolPackage.distToolsRoot, 'shared');
  ensureDir(distSharedDir);
  copyToolSupportFiles(sourceSharedDir, distSharedDir);
  transpileToolSupportTsFiles(distSharedDir);
  stripTypeScriptArtifacts(distSharedDir);
};

const buildToolWebSdkBridgeContents = (toolPackageId: string): string => {
  if (toolPackageId === 'tools') {
    return "export * from '../web-sdk.js';\n";
  }
  return [
    "export { resolveToolInput } from './shared/args.js';",
    "export { finalizeWebToolOutput, resetWebToolRuntimeState, runTool, sleep, unwrapToolResult } from './shared/runtime.js';",
    '',
  ].join('\n');
};

const ensureToolWebSdkBridges = (toolPackage: ToolPackage, toolDirs: string[]) => {
  const bridgeContents = buildToolWebSdkBridgeContents(toolPackage.id);
  for (const toolId of toolDirs) {
    const bridgeDir = path.join(toolPackage.distToolsRoot, toolId);
    ensureDir(bridgeDir);
    fs.writeFileSync(path.join(bridgeDir, 'web-sdk.js'), bridgeContents, 'utf-8');
  }
};

const ensureWebToolsRuntimeBridge = (toolPackage: ToolPackage) => {
  if (toolPackage.id !== 'tools') {
    return;
  }

  const bridgeTargetPath = path.join(toolPackage.distToolsRoot, 'web-sdk.js');
  const bridgeIndexDir = path.join(toolPackage.distToolsRoot, 'web-sdk');
  const bridgeIndexPath = path.join(bridgeIndexDir, 'index.js');
  const webActionsSourcePath = path.join(sourceToolsRoot, 'web-sdk', 'web-actions.ts');
  const webActionsTargetPath = path.join(toolPackage.distToolsRoot, 'web-actions.js');
  const suppliedTextSourcePath = path.join(
    sourceToolsRoot,
    'web-sdk',
    'supplied-text.ts'
  );
  const suppliedTextTargetPath = path.join(bridgeIndexDir, 'supplied-text.js');
  const sharedRuntimeRoot = path.join(toolPackage.distToolsRoot, 'shared-runtime');

  ensureDir(toolPackage.distToolsRoot);
  ensureDir(bridgeIndexDir);
  copySharedWithJs(sharedRuntimeRoot);
  stripTypeScriptArtifacts(sharedRuntimeRoot);
  if (fs.existsSync(webActionsSourcePath)) {
    transpileTsToJs(webActionsSourcePath, webActionsTargetPath);
  }
  if (fs.existsSync(suppliedTextSourcePath)) {
    transpileTsToJs(suppliedTextSourcePath, suppliedTextTargetPath);
  }

  const bridgeContents = [
    "export { resolveToolInput } from './shared-runtime/args.js';",
    "export { finalizeWebToolOutput, resetWebToolRuntimeState, runTool, sleep, unwrapToolResult } from './shared-runtime/runtime.js';",
    "export { runWebSdkAction } from './web-actions.js';",
    '',
  ].join('\n');

  fs.writeFileSync(bridgeTargetPath, bridgeContents, 'utf-8');
  fs.writeFileSync(bridgeIndexPath, "export * from '../web-sdk.js';\n", 'utf-8');
};

// Custom tools package the canonical dependency-free adapter above. The old
// whole-SDK copy also pulled in unrelated browser/remote npm dependencies.
const removeLegacySdkCopy = (targetDir: string) => {
  const sdkTarget = path.resolve(targetDir, 'sdk');
  const relative = path.relative(distToolsRoot, sdkTarget);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Generated tool SDK copy must remain inside the workspace dist');
  }
  if (!fs.existsSync(sdkTarget)) return;
  if (fs.realpathSync(sdkTarget) !== sdkTarget || !fs.lstatSync(sdkTarget).isDirectory()) {
    throw new Error('Original generated tool SDK directory required');
  }
  fs.rmSync(sdkTarget, { recursive: true });
};

const collectFilesRecursively = (
  rootDir: string,
  predicate: (filePath: string) => boolean
): string[] => {
  if (!fs.existsSync(rootDir)) {
    return [];
  }
  const collected: string[] = [];
  const stack = [rootDir];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
        continue;
      }
      if (entry.isFile() && predicate(fullPath)) {
        collected.push(fullPath);
      }
    }
  }
  return collected;
};

const hasResolvableRelativeImportTarget = (basePath: string): boolean => {
  const candidates = [
    basePath,
    `${basePath}.js`,
    `${basePath}.mjs`,
    `${basePath}.cjs`,
    `${basePath}.json`,
    path.join(basePath, 'index.js'),
    path.join(basePath, 'index.mjs'),
    path.join(basePath, 'index.cjs'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return true;
      }
    } catch {
      // Continue checking other candidates.
    }
  }
  return false;
};

const verifyDistRelativeImports = (distToolsRoot: string, packageId: string) => {
  const jsFiles = collectFilesRecursively(distToolsRoot, filePath =>
    /\.(?:c|m)?js$/i.test(path.basename(filePath))
  );
  const missing: Array<{ importer: string; specifier: string }> = [];

  for (const filePath of jsFiles) {
    const source = fs.readFileSync(filePath, 'utf-8');
    for (const specifier of collectRelativeImportSpecifiers(source)) {
      const resolvedBasePath = path.resolve(path.dirname(filePath), specifier);
      if (!hasResolvableRelativeImportTarget(resolvedBasePath)) {
        missing.push({
          importer: path.relative(monorepoRoot, filePath),
          specifier,
        });
      }
    }
  }

  if (missing.length > 0) {
    const details = missing
      .slice(0, 30)
      .map(entry => `- ${entry.importer} -> ${entry.specifier}`)
      .join('\n');
    const suffix =
      missing.length > 30 ? `\n...and ${missing.length - 30} more unresolved imports.` : '';
    throw new Error(
      `Import sanity check failed for ${packageId} (${path.relative(monorepoRoot, distToolsRoot)}):\n${details}${suffix}`
    );
  }
};

const verifyNoBlockedToolArtifacts = (distToolsRoot: string, packageId: string) => {
  if (!fs.existsSync(distToolsRoot)) return;
  const violations: string[] = [];
  const stack = [distToolsRoot];

  while (stack.length > 0) {
    const currentDir = stack.pop();
    if (!currentDir) continue;

    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relativePath = normalizePath(path.relative(distToolsRoot, fullPath));
      if (isSensitiveToolSupportPath(relativePath, entry.isDirectory())) {
        violations.push(relativePath);
        continue;
      }
      if (entry.isDirectory()) {
        stack.push(fullPath);
      }
    }
  }

  if (violations.length > 0) {
    const details = violations
      .slice(0, 25)
      .map(pathName => `- ${pathName}`)
      .join('\n');
    const suffix =
      violations.length > 25 ? `\n...and ${violations.length - 25} more blocked artifacts.` : '';
    throw new Error(
      `Blocked/sensitive artifacts detected for ${packageId} (${path.relative(
        monorepoRoot,
        distToolsRoot
      )}):\n${details}${suffix}`
    );
  }
};

const syncSpec = (specPath: string, toolPackage: ToolPackage): string => {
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
  const autoExecuteRaw = spec['x_aglit_ai_autoexecute'];
  const isReadOnly =
    typeof autoExecuteRaw === 'boolean'
      ? autoExecuteRaw
      : Array.isArray(autoExecuteRaw)
        ? autoExecuteRaw
            .map((value: any) => String(value).trim())
            .filter((value: string) => value.length > 0)
        : undefined;

  const website =
    typeof spec['x-tool-website'] === 'string' && spec['x-tool-website'].trim()
      ? spec['x-tool-website'].trim()
      : undefined;

  const appId =
    typeof spec['x-tool-app-id'] === 'string' && spec['x-tool-app-id'].trim()
      ? spec['x-tool-app-id'].trim()
      : undefined;
  const appIcon =
    typeof spec['x-tool-app-icon'] === 'string' && spec['x-tool-app-icon'].trim()
      ? spec['x-tool-app-icon'].trim()
      : undefined;
  const requiresAuth =
    typeof spec['x-tool-requires-auth'] === 'boolean' ? spec['x-tool-requires-auth'] : undefined;
  const oauthProviderId =
    typeof spec['x-tool-oauth-provider-id'] === 'string' && spec['x-tool-oauth-provider-id'].trim()
      ? spec['x-tool-oauth-provider-id'].trim()
      : undefined;
  const dependencyAlias =
    typeof spec['x-tool-dependency-alias'] === 'string' && spec['x-tool-dependency-alias'].trim()
      ? spec['x-tool-dependency-alias'].trim()
      : `aglit-tool-deps:${toolId}`;
  const dependencies =
    spec['x-tool-dependencies'] && typeof spec['x-tool-dependencies'] === 'object'
      ? spec['x-tool-dependencies']
      : {};
  const sampleUtterances: SampleUtteranceConfig[] | undefined = Array.isArray(
    spec['x-tool-sample-utterances']
  )
    ? spec['x-tool-sample-utterances']
        .map((entry: any): SampleUtteranceConfig | null => {
          if (typeof entry === 'string') {
            const trimmed = entry.trim();
            return trimmed ? { utterance: trimmed } : null;
          }
          if (entry && typeof entry === 'object' && typeof entry.utterance === 'string') {
            const trimmed = entry.utterance.trim();
            if (!trimmed) return null;
            const fixedInputs =
              entry.fixedInputs &&
              typeof entry.fixedInputs === 'object' &&
              !Array.isArray(entry.fixedInputs)
                ? entry.fixedInputs
                : undefined;
            return fixedInputs ? { utterance: trimmed, fixedInputs } : { utterance: trimmed };
          }
          return null;
        })
        .filter(
          (entry: SampleUtteranceConfig | null): entry is SampleUtteranceConfig => entry !== null
        )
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
  const actionEnum = toStringActionEnum(resolvedInputSchema);
  const metadataInputSchema = resolvedInputSchema;
  const metadataOutputSchema = resolvedOutputSchema;

  const srcToolDir = path.join(toolPackage.toolsRoot, toolId);
  const distToolDir = path.join(toolPackage.distToolsRoot, toolId);
  ensureDir(distToolDir);

  // Copy any extra support files alongside main.js/metadata.json (e.g. python helpers).
  copyToolSupportFiles(srcToolDir, distToolDir);
  // Action-specific OpenAPI branches are executable contracts, not prose hints.
  // Preserve discovery-generated actions and add locally authored action bodies.
  const contractPath = path.join(distToolDir, 'action-schemas.generated.json');
  // The compiled package must carry the same contract as its metadata. Source
  // discovery snapshots can predate locally added inputs (for example Gmail's
  // email_template); they are deliberately excluded from support-file copying.
  const compiledContract: Record<string, any> = {
    toolId,
    inputSchema: resolvedInputSchema,
    outputSchema: resolvedOutputSchema,
    inputSchemasByAction: {},
    outputSchemasByAction: {},
    actions: {},
  };
  for (const action of actionEnum) {
    const exact = {
      ...resolvedInputSchema,
      additionalProperties: false,
      properties: {
        ...(resolvedInputSchema.properties ?? {}),
        action: { type: 'string', const: action },
      },
    };
    compiledContract.inputSchemasByAction[action] = exact;
    compiledContract.outputSchemasByAction[action] = resolvedOutputSchema;
    compiledContract.actions[action] = {
      inputSchema: exact,
      input: exact,
      outputSchema: resolvedOutputSchema,
    };
  }
  fs.writeFileSync(contractPath, `${JSON.stringify(compiledContract, null, 2)}\n`);
  const explicitBranches = Array.isArray(resolvedInputSchema.oneOf)
    ? resolvedInputSchema.oneOf
    : [];
  if (explicitBranches.length) {
    const contract = fs.existsSync(contractPath)
      ? JSON.parse(fs.readFileSync(contractPath, 'utf8'))
      : { toolId };
    const topProperties = (resolvedInputSchema.properties ?? {}) as Record<string, any>;
    const aliases = topProperties.action?.x_aglit_ai_action_aliases ?? {};
    for (const branch of explicitBranches as Array<Record<string, any>>) {
      if (!branch.properties?.body) continue;
      for (const action of branch.properties.action?.enum ?? []) {
        const canonical = aliases[action] ?? action;
        const exact = {
          type: 'object',
          additionalProperties: false,
          required: [
            ...new Set([
              ...((resolvedInputSchema.required as string[]) ?? []),
              ...(branch.required ?? []),
            ]),
          ],
          properties: {
            ...topProperties,
            ...branch.properties,
            action: { type: 'string', enum: [action, canonical] },
          },
        };
        contract.inputSchemasByAction ??= {};
        contract.inputSchemasByAction[canonical] = exact;
        contract.actions ??= {};
        contract.actions[canonical] = {
          ...contract.actions[canonical],
          inputSchema: exact,
          input: exact,
        };
      }
    }
    fs.writeFileSync(contractPath, `${JSON.stringify(contract, null, 2)}\n`);
  }
  // Support modules are often authored in TypeScript and imported by main.js.
  // Ensure sibling .js files exist in dist so packaged runtime imports resolve.
  transpileToolSupportTsFiles(distToolDir);

  // Keep source and dist shared runtimes in sync so HMR/dev and packaged execution
  // both use the same shared runtime behavior.
  if (!preserveSourceRuntimes) {
    syncToolSharedRuntime(path.join(srcToolDir, 'shared'), generatedTypesPath, true);
  }
  syncToolSharedRuntime(path.join(distToolDir, 'shared'), generatedTypesPath, false);

  const mainTsPath = path.join(srcToolDir, 'main.ts');
  const mainJsPath = path.join(distToolDir, 'main.js');
  let entryPoint = 'main.ts';
  let language = 'typescript';
  if (fs.existsSync(mainTsPath)) {
    transpileTsToJs(mainTsPath, mainJsPath, { rewriteWebSdkImports: true });
    entryPoint = 'main.js';
    language = 'javascript';
  }

  copyRuntimeDependencies(srcToolDir, distToolDir);
  stripTypeScriptArtifacts(distToolDir);

  const metadata = buildMetadata({
    toolId,
    name,
    description,
    categories,
    inputSchema: metadataInputSchema,
    outputSchema: metadataOutputSchema,
    entryPoint,
    language,
    sessionId: toolPackage.sessionId,
    storagePrefix: toolPackage.storagePrefix,
    dependencyAlias,
    dependencies,
    ...(isReadOnly !== undefined ? { isReadOnly } : {}),
    ...(sampleUtterances ? { sampleUtterances } : {}),
    ...(website ? { website } : {}),
    ...(appId ? { appId } : {}),
    ...(appIcon ? { appIcon } : {}),
    ...(requiresAuth !== undefined ? { requiresAuth } : {}),
    ...(oauthProviderId ? { oauthProviderId } : {}),
  });

  writeEsmPackageJson(distToolDir);
  fs.writeFileSync(
    path.join(distToolDir, 'metadata.json'),
    `${JSON.stringify(metadata, null, 2)}\n`,
    'utf-8'
  );

  const mainPath = path.join(srcToolDir, 'main.ts');
  if (!fs.existsSync(mainPath)) {
    console.warn(`⚠️  Missing main.ts for ${toolId} at ${mainPath}`);
  }

  return toolId;
};

// Packaging must leave frozen development source mirrors unchanged.
const preserveSourceRuntimes = process.argv.includes('--preserve-source-runtimes');
const selectedTool = process.argv.find(arg => arg.startsWith('--tool='))?.slice('--tool='.length);
if (selectedTool && !/^[a-zA-Z0-9_-]+$/.test(selectedTool)) throw new Error('Invalid --tool name');

const run = () => {
  // Materialize canonical presentation before source copies/import validation.
  // Standalone action tools do not have workspace packages at runtime.
  if (!selectedTool || selectedTool === 'custom_web_gmail') {
    require('node:child_process').execFileSync(process.execPath, [path.join(monorepoRoot, 'scripts/sync/sync-email-template-assets.mjs')]);
    const gmailPresentationRoot = path.join(
      sourceToolsRoot, 'custom_web_gmail', 'shared', 'email-presentation'
    );
    ensureDir(gmailPresentationRoot);
    const emailAssetsRoot = path.join(packagesRoot, 'types', 'assets', 'email-templates');
    const packagedEmailAssets = path.join(gmailPresentationRoot, 'assets');
    ensureDir(packagedEmailAssets);
    for (const asset of fs.readdirSync(emailAssetsRoot).filter((name: string) => name.endsWith('.html'))) {
      fs.copyFileSync(path.join(emailAssetsRoot, asset), path.join(packagedEmailAssets, asset));
    }
    for (const filename of ['task-email-template.ts', 'html-templates.ts', 'authentication-dialog.ts', 'email-template-substitutions.ts', 'email-template-assets.generated.ts']) {
      const canonicalSource = fs.readFileSync(
        path.join(packagesRoot, 'types', 'src', filename), 'utf8'
      );
      fs.writeFileSync(
        path.join(gmailPresentationRoot, filename),
        '// Generated from packages/types/src by sync-action-tools.ts. Do not edit.\n' + canonicalSource
      );
    }
  }
  const activePackages = toolPackages.filter(pkg => fs.existsSync(pkg.toolsRoot));
  if (activePackages.length === 0) {
    console.warn('No tools directories found for action tools.');
    return;
  }

  if (!selectedTool && fs.existsSync(sharedRoot)) {
    syncGeneratedRuntimeArtifacts(sharedRoot);
  }

  const synced: string[] = [];
  const failed: string[] = [];
  for (const pkg of activePackages) {
    if (!selectedTool && fs.existsSync(pkg.distToolsRoot)) {
      fs.rmSync(pkg.distToolsRoot, { recursive: true, force: true });
    }
    ensureDir(pkg.distToolsRoot);
    writeEsmPackageJson(pkg.distToolsRoot);
    ensureWebToolsRuntimeBridge(pkg);

    syncToolsSharedModules(pkg);

    const toolDirs = fs
      .readdirSync(pkg.toolsRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && (!selectedTool || entry.name === selectedTool))
      .map(entry => entry.name);
    ensureToolWebSdkBridges(pkg, toolDirs);

    const specFiles: string[] = [];
    for (const toolDir of toolDirs) {
      const specPath = path.join(pkg.toolsRoot, toolDir, 'spec.openapi.json');
      if (fs.existsSync(specPath)) {
        specFiles.push(specPath);
      }
    }

    if (specFiles.length === 0) {
      console.warn(`No action tool specs found under ${pkg.toolsRoot}`);
      continue;
    }

    for (const specPath of specFiles) {
      try {
        synced.push(syncSpec(specPath, pkg));
      } catch (error) {
        failed.push(specPath);
        console.error(`Failed to sync ${specPath}:`, error);
      }
    }

    ensureToolWebSdkBridges(pkg, toolDirs);
    ensureWebToolsRuntimeBridge(pkg);
    if (!selectedTool) verifyDistRelativeImports(pkg.distToolsRoot, pkg.id);
    if (!selectedTool) verifyNoBlockedToolArtifacts(pkg.distToolsRoot, pkg.id);
  }

  if (failed.length)
    throw new Error(
      `Action tool generation failed for ${failed.length} spec(s): ${failed.join(', ')}`
    );
  if (selectedTool && !synced.length)
    throw new Error(`No matching action tool spec: ${selectedTool}`);
  console.log(`Synced ${synced.length} action tool spec(s): ${synced.join(', ')}`);
};

withWorkspaceDistLock('sync action tools dist', run);
