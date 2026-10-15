#!/usr/bin/env node

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');

const repoRoot = path.resolve(__dirname, '..', '..');
const requireFromRepo = createRequire(path.join(repoRoot, 'package.json'));
const requireFromDesktopApp = createRequire(
  path.join(repoRoot, 'packages', 'desktop-app', 'package.json')
);

const safeRequire = (name: string) => {
  try {
    return requireFromRepo(name);
  } catch {
    return requireFromDesktopApp(name);
  }
};

const AdmZip = safeRequire('adm-zip');
const esbuild = safeRequire('esbuild');
const JavaScriptObfuscator = safeRequire('javascript-obfuscator');

const TOOL_PACKAGES = [
  {
    id: 'tools',
    sourceRoot: path.join(repoRoot, 'packages', 'pipeline', 'workspaces', 'defaults', 'dist', 'src', 'tools'),
  },
  {
    id: 'app-tools',
    sourceRoot: path.join(
      repoRoot,
      'packages',
      'pipeline', 'workspaces', 'defaults',
      'dist',
      'src',
      'tools',
      'app-tools'
    ),
  },
  {
    id: 'device-tools',
    sourceRoot: path.join(
      repoRoot,
      'packages',
      'pipeline', 'workspaces', 'defaults',
      'dist',
      'src',
      'tools',
      'device-tools'
    ),
  },
] as const;

const ACTION_TOOLS_BIN_SOURCE_ROOT = path.join(
  repoRoot,
  'packages',
  'root-workspace',
  'src',
  'tools',
  'bin'
);

const OBFUSCATION_CONFIG = {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.2,
  deadCodeInjection: false,
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: 'hexadecimal',
  log: false,
  numbersToExpressions: true,
  renameGlobals: false,
  selfDefending: false,
  simplify: true,
  splitStrings: true,
  splitStringsChunkLength: 8,
  stringArray: true,
  stringArrayEncoding: ['base64'],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayThreshold: 0.6,
  transformObjectKeys: false,
  unicodeEscapeSequence: false,
};

type ArgMap = {
  outputDir?: string;
  version?: string;
  baseUrl?: string;
  skipObfuscation?: boolean;
};

const toIsoVersion = (): string => {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getUTCFullYear()}.${pad(now.getUTCMonth() + 1)}.${pad(now.getUTCDate())}.${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}`;
};

const parseArgs = (): ArgMap => {
  const args = process.argv.slice(2);
  const parsed: ArgMap = {};

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--output-dir' && args[i + 1]) {
      parsed.outputDir = args[i + 1];
      i += 1;
      continue;
    }
    if (token === '--version' && args[i + 1]) {
      parsed.version = args[i + 1];
      i += 1;
      continue;
    }
    if (token === '--base-url' && args[i + 1]) {
      parsed.baseUrl = args[i + 1];
      i += 1;
      continue;
    }
    if (token === '--skip-obfuscation') {
      parsed.skipObfuscation = true;
      continue;
    }
    if (token === '--help' || token === '-h') {
      console.log(`Usage:
  node --experimental-strip-types scripts/tools/build-action-tools-release-bundle.ts [options]

Options:
  --output-dir <path>      Output directory (default: artifacts/action-tools-release/<version>)
  --version <value>        Manifest/release version label
  --base-url <url>         Base URL used in manifest asset URLs
  --skip-obfuscation       Minify only (skip JS obfuscation)
`);
      process.exit(0);
    }
  }

  return parsed;
};

const ensureDirectory = (targetPath: string): void => {
  fs.mkdirSync(targetPath, { recursive: true });
};

const getAllFiles = (rootDir: string): string[] => {
  const out: string[] = [];
  const stack: string[] = [rootDir];

  while (stack.length > 0) {
    const current = stack.pop()!;
    if (!fs.existsSync(current)) {
      continue;
    }
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else {
        out.push(fullPath);
      }
    }
  }

  return out;
};

const getAllJavaScriptFiles = (rootDir: string): string[] =>
  getAllFiles(rootDir).filter(filePath => /\.(?:c|m)?js$/i.test(filePath));

const IMPORT_SPECIFIER_PATTERNS = [
  /(?:import\s+[^'"]*?\s+from\s+|export\s+[^'"]*?\s+from\s+)['"]([^'"]+)['"]/g,
  /import\s+['"]([^'"]+)['"]/g,
  /import\(\s*['"]([^'"]+)['"]\s*\)/g,
  /require\(\s*['"]([^'"]+)['"]\s*\)/g,
];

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
      // Continue checking candidates.
    }
  }
  return false;
};

const resolveRelativeImportSpecifier = (
  importerPath: string,
  specifier: string
): string | undefined => {
  if (!specifier.startsWith('.')) {
    return undefined;
  }
  const resolvedBasePath = path.resolve(path.dirname(importerPath), specifier);
  if (path.extname(specifier)) {
    if (fs.existsSync(resolvedBasePath) && fs.statSync(resolvedBasePath).isFile()) {
      return undefined;
    }
  }
  const extensionCandidates = ['.js', '.mjs', '.cjs', '.json'];
  for (const extension of extensionCandidates) {
    const candidate = `${resolvedBasePath}${extension}`;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return `${specifier}${extension}`;
    }
  }

  for (const indexName of ['index.js', 'index.mjs', 'index.cjs']) {
    const candidate = path.join(resolvedBasePath, indexName);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return `${specifier}/${indexName}`;
    }
  }

  return undefined;
};

const rewriteRelativeImports = (rootDir: string): void => {
  const jsFiles = getAllJavaScriptFiles(rootDir);
  for (const filePath of jsFiles) {
    const original = fs.readFileSync(filePath, 'utf8');
    let next = original;

    for (const pattern of IMPORT_SPECIFIER_PATTERNS) {
      next = next.replace(pattern, (fullMatch, specifier: string) => {
        const rewritten = resolveRelativeImportSpecifier(filePath, specifier.trim());
        return rewritten ? fullMatch.replace(specifier, rewritten) : fullMatch;
      });
    }

    if (next !== original) {
      fs.writeFileSync(filePath, next, 'utf8');
    }
  }
};

const verifyRelativeImports = (rootDir: string, label: string): void => {
  const jsFiles = getAllJavaScriptFiles(rootDir);
  const missing: Array<{ importer: string; specifier: string }> = [];

  for (const filePath of jsFiles) {
    const source = fs.readFileSync(filePath, 'utf8');
    for (const pattern of IMPORT_SPECIFIER_PATTERNS) {
      for (const match of source.matchAll(pattern)) {
        const specifier = (match[1] || '').trim();
        if (!specifier.startsWith('.')) {
          continue;
        }
        const resolvedBasePath = path.resolve(path.dirname(filePath), specifier);
        if (!hasResolvableRelativeImportTarget(resolvedBasePath)) {
          missing.push({
            importer: path.relative(rootDir, filePath),
            specifier,
          });
        }
      }
    }
  }

  if (missing.length > 0) {
    const details = missing
      .slice(0, 40)
      .map(entry => `- ${entry.importer} -> ${entry.specifier}`)
      .join('\n');
    const suffix = missing.length > 40 ? `\n...and ${missing.length - 40} more.` : '';
    throw new Error(`Unresolved relative imports in ${label}:\n${details}${suffix}`);
  }
};

const hashFile = (filePath: string): string => {
  const content = fs.readFileSync(filePath);
  return createHash('sha256').update(content).digest('hex');
};

const copyDirectory = (sourceRoot: string, targetRoot: string): void => {
  fs.rmSync(targetRoot, { recursive: true, force: true });
  fs.cpSync(sourceRoot, targetRoot, { recursive: true, force: true, dereference: true });
};

const resolveAssetUrl = (baseUrl: string | undefined, fileName: string): string => {
  if (!baseUrl) {
    return `./${fileName}`;
  }
  return `${baseUrl.replace(/\/+$/, '')}/${fileName}`;
};

const zipDirectory = (sourceDir: string, outputZipPath: string, zipPathPrefix?: string): void => {
  const zip = new AdmZip();
  zip.addLocalFolder(sourceDir, zipPathPrefix || '');
  zip.writeZip(outputZipPath);
};

const writeJson = (filePath: string, value: unknown): void => {
  ensureDirectory(path.dirname(filePath));
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

const minifyAndObfuscate = async (rootDir: string, skipObfuscation: boolean): Promise<void> => {
  const jsFiles = getAllJavaScriptFiles(rootDir);
  for (const filePath of jsFiles) {
    const original = fs.readFileSync(filePath, 'utf8');
    const minified = await esbuild.transform(original, {
      loader: 'js',
      minify: true,
      target: 'es2020',
      legalComments: 'none',
    });

    const finalCode = skipObfuscation
      ? minified.code
      : JavaScriptObfuscator.obfuscate(minified.code, OBFUSCATION_CONFIG).getObfuscatedCode();

    fs.writeFileSync(filePath, finalCode, 'utf8');
  }
};

const main = async () => {
  const args = parseArgs();
  const version = (args.version || process.env.AGLIT_ACTION_TOOLS_BUNDLE_VERSION || '').trim() || toIsoVersion();
  const outputDir = path.resolve(
    repoRoot,
    args.outputDir || path.join('artifacts', 'action-tools-release', version)
  );
  const workDir = path.join(outputDir, 'work');
  const bundlesDir = path.join(outputDir, 'bundles');

  ensureDirectory(outputDir);
  ensureDirectory(workDir);
  ensureDirectory(bundlesDir);

  const bundleDescriptors: Array<{ packageId: string; fileName: string; sha256: string; url: string }> = [];

  for (const toolPackage of TOOL_PACKAGES) {
    if (!fs.existsSync(toolPackage.sourceRoot)) {
      throw new Error(
        `Missing source tools for ${toolPackage.id}: ${toolPackage.sourceRoot}\nRun sync-action-tools first.`
      );
    }

    const packageWorkRoot = path.join(workDir, toolPackage.id);
    copyDirectory(toolPackage.sourceRoot, packageWorkRoot);
    rewriteRelativeImports(packageWorkRoot);
    verifyRelativeImports(packageWorkRoot, toolPackage.id);
    await minifyAndObfuscate(packageWorkRoot, Boolean(args.skipObfuscation));
    verifyRelativeImports(packageWorkRoot, `${toolPackage.id} (post-build)`);

    const bundleFileName = `${toolPackage.id}.bundle.zip`;
    const bundlePath = path.join(bundlesDir, bundleFileName);
    zipDirectory(packageWorkRoot, bundlePath);

    bundleDescriptors.push({
      packageId: toolPackage.id,
      fileName: bundleFileName,
      sha256: hashFile(bundlePath),
      url: resolveAssetUrl(args.baseUrl, bundleFileName),
    });
  }

  const aggregateWorkRoot = path.join(workDir, 'action-tools');
  ensureDirectory(aggregateWorkRoot);
  for (const toolPackage of TOOL_PACKAGES) {
    copyDirectory(path.join(workDir, toolPackage.id), path.join(aggregateWorkRoot, toolPackage.id));
  }
  if (fs.existsSync(ACTION_TOOLS_BIN_SOURCE_ROOT)) {
    copyDirectory(ACTION_TOOLS_BIN_SOURCE_ROOT, path.join(aggregateWorkRoot, 'bin'));
  }
  verifyRelativeImports(aggregateWorkRoot, 'action-tools aggregate');

  const aggregateBundleFileName = 'action-tools.bundle.zip';
  const aggregateBundlePath = path.join(bundlesDir, aggregateBundleFileName);
  zipDirectory(aggregateWorkRoot, aggregateBundlePath, 'action-tools');

  const manifest = {
    version,
    generatedAt: new Date().toISOString(),
    mode: args.skipObfuscation ? 'minified' : 'minified-obfuscated',
    bundles: bundleDescriptors.map(descriptor => ({
      packageId: descriptor.packageId,
      url: descriptor.url,
      sha256: descriptor.sha256,
    })),
    archive: {
      url: resolveAssetUrl(args.baseUrl, aggregateBundleFileName),
      sha256: hashFile(aggregateBundlePath),
      rootDir: 'action-tools',
      packageIds: TOOL_PACKAGES.map(toolPackage => toolPackage.id),
    },
  };

  writeJson(path.join(bundlesDir, 'action-tools-manifest.json'), manifest);

  console.log('[action-tools-release] Bundle build complete');
  console.log(`- version: ${version}`);
  console.log(`- output: ${bundlesDir}`);
  console.log(
    `- mode: ${args.skipObfuscation ? 'minified' : 'minified + obfuscated'} (${bundleDescriptors.length} package bundles + 1 archive)`
  );

  for (const descriptor of bundleDescriptors) {
    console.log(`  - ${descriptor.fileName} (${descriptor.sha256.slice(0, 12)}...)`);
  }
  console.log(
    `  - ${aggregateBundleFileName} (${manifest.archive.sha256.slice(0, 12)}...)`
  );
  console.log('  - action-tools-manifest.json');
};

main().catch((error: unknown) => {
  console.error('[action-tools-release] Build failed:', error);
  process.exit(1);
});
