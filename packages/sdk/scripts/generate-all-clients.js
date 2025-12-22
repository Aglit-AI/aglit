#!/usr/bin/env node

/**
 * Generate OpenAPI clients for a curated list of popular languages.
 *
 * By default, this prints the docker commands (safe). Pass `--run` to execute.
 *
 * Examples:
 *   pnpm --filter @aglit-ai/sdk run generate:all
 *   pnpm --filter @aglit-ai/sdk run generate:all -- --run
 *   pnpm --filter @aglit-ai/sdk run generate:all -- --langs python,java,go --specs desktop
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const args = {
    run: false,
    runner: 'docker', // docker | openapi-generator
    outRoot: path.resolve(process.cwd(), 'generated'),
    specs: ['desktop', 'tools', 'provider-spi'],
    langs: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--run') args.run = true;
    else if (token === '--runner') args.runner = argv[++i];
    else if (token === '--out-root') args.outRoot = path.resolve(process.cwd(), argv[++i]);
    else if (token === '--specs') args.specs = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (token === '--langs') args.langs = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
  }

  return args;
}

const SPEC_PATHS = {
  desktop: require.resolve('@aglit-ai/types/schema/api.openapi.yaml'),
  tools: require.resolve('@aglit-ai/types/schema/tools-api.openapi.yaml'),
  'provider-spi': require.resolve('@aglit-ai/types/schema/provider-spi.openapi.yaml'),
};

// Curated list of popular/openapi-generator-supported targets.
// You can override via `--langs ...`.
const DEFAULT_LANGS = [
  'typescript-fetch',
  'typescript-axios',
  'javascript',
  'javascript-axios',
  'python',
  'java',
  'kotlin',
  'go',
  'csharp',
  'ruby',
  'php',
  'swift5',
  'dart',
  'rust',
];

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function formatCommand(argv) {
  return argv.map((c) => (c.includes(' ') ? JSON.stringify(c) : c)).join(' ');
}

function dockerGenerateCommand({ specPath, lang, outDir }) {
  return [
    'docker',
    'run',
    '--rm',
    '-v',
    `${path.dirname(specPath)}:/spec:ro`,
    '-v',
    `${outDir}:/out`,
    'openapitools/openapi-generator-cli',
    'generate',
    '-i',
    `/spec/${path.basename(specPath)}`,
    '-g',
    lang,
    '-o',
    '/out',
  ];
}

function nativeGenerateCommand({ specPath, lang, outDir }) {
  return ['openapi-generator', 'generate', '-i', specPath, '-g', lang, '-o', outDir];
}

function generateOne({ runner, specPath, lang, outDir, run }) {
  ensureDir(outDir);

  const argv =
    runner === 'openapi-generator'
      ? nativeGenerateCommand({ specPath, lang, outDir })
      : dockerGenerateCommand({ specPath, lang, outDir });

  console.log(formatCommand(argv));
  if (!run) return { ok: true };

  const [bin, ...rest] = argv;
  const result = spawnSync(bin, rest, { stdio: 'inherit' });
  return { ok: (result.status ?? 1) === 0, status: result.status ?? 1 };
}

function main() {
  const args = parseArgs(process.argv.slice(2));

  const langs = args.langs ?? DEFAULT_LANGS;
  const specs = args.specs;

  for (const specName of specs) {
    if (!SPEC_PATHS[specName]) {
      console.error(`Unknown --specs entry: ${specName}. Expected one of: ${Object.keys(SPEC_PATHS).join(', ')}`);
      process.exit(1);
    }
  }

  console.log('\nOpenAPI multi-language generation');
  console.log('Runner:', args.runner);
  console.log('Specs:', specs.join(', '));
  console.log('Langs:', langs.join(', '));
  console.log('Out root:', args.outRoot);
  console.log('Mode:', args.run ? 'RUN' : 'PRINT');
  console.log('');

  const failures = [];

  for (const specName of specs) {
    const specPath = SPEC_PATHS[specName];
    for (const lang of langs) {
      const outDir = path.join(args.outRoot, specName, lang);
      const res = generateOne({ runner: args.runner, specPath, lang, outDir, run: args.run });
      if (!res.ok) failures.push({ specName, lang, status: res.status });
    }
  }

  if (failures.length) {
    console.error('\nGeneration failed for:');
    for (const f of failures) console.error(`- ${f.specName}/${f.lang} (exit ${f.status})`);
    process.exit(1);
  }

  console.log('\nDone.');
}

main();
