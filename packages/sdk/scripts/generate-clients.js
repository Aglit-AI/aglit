#!/usr/bin/env node

/**
 * One-stop generator for per-language SDK packages.
 *
 * Generates OpenAPI clients for each target language into sibling subpackages:
 *   - packages/sdk/typescript (npm)
 *   - packages/sdk/python (PyPI)
 *   - packages/sdk/java (Maven)
 *   - packages/sdk/rust (crates.io)
 *   - packages/sdk/cpp (Conan/vcpkg ready)
 *
 * Usage examples:
 *   pnpm --filter @aglit-ai/sdk run generate:languages
 *   pnpm --filter @aglit-ai/sdk run generate:languages -- --langs python,java
 *   pnpm --filter @aglit-ai/sdk run generate:languages -- --run --runner openapi-generator
 *
 * By default this prints the commands (safe). Pass --run to execute.
 */

const path = require('path');
const { spawnSync } = require('child_process');

const SPEC_PATHS = {
  desktop: require.resolve('@aglit-ai/types/schema/api.openapi.yaml'),
  tools: require.resolve('@aglit-ai/types/schema/tools-api.openapi.yaml'),
};

const TARGETS = {
  typescript: {
    lang: 'typescript-fetch',
    outDir: path.join(__dirname, '..', 'typescript', 'generated'),
  },
  python: {
    lang: 'python',
    outDir: path.join(__dirname, '..', 'python', 'generated'),
  },
  java: {
    lang: 'java',
    outDir: path.join(__dirname, '..', 'java', 'generated'),
  },
  rust: {
    lang: 'rust',
    outDir: path.join(__dirname, '..', 'rust', 'generated'),
  },
  cpp: {
    lang: 'cpp-restsdk', // C++ template supported by openapi-generator
    outDir: path.join(__dirname, '..', 'cpp', 'generated'),
  },
};

function parseArgs(argv) {
  const args = {
    run: false,
    runner: 'docker', // docker | openapi-generator
    specs: ['desktop', 'tools'],
    langs: Object.keys(TARGETS),
  };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--run') args.run = true;
    else if (t === '--runner') args.runner = argv[++i];
    else if (t === '--specs') args.specs = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
    else if (t === '--langs') args.langs = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
  }
  return args;
}

function formatCommand(argv) {
  return argv.map(c => (c.includes(' ') ? JSON.stringify(c) : c)).join(' ');
}

function ensureDir(fs, dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function dockerCmd({ specPath, lang, outDir }) {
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

function nativeCmd({ specPath, lang, outDir }) {
  return ['openapi-generator', 'generate', '-i', specPath, '-g', lang, '-o', outDir];
}

function generateOne({ fs, runner, specPath, lang, outDir, run }) {
  ensureDir(fs, outDir);
  const argv = runner === 'openapi-generator' ? nativeCmd({ specPath, lang, outDir }) : dockerCmd({ specPath, lang, outDir });
  console.log(formatCommand(argv));
  if (!run) return { ok: true };
  const [bin, ...rest] = argv;
  const res = spawnSync(bin, rest, { stdio: 'inherit' });
  return { ok: (res.status ?? 1) === 0, status: res.status ?? 1 };
}

function main() {
  const fs = require('fs');
  const args = parseArgs(process.argv.slice(2));
  const langs = args.langs;
  const specs = args.specs;

  console.log('Generating SDK clients');
  console.log('Specs:', specs.join(', '));
  console.log('Targets:', langs.join(', '));
  console.log('Runner:', args.runner);
  console.log('Mode:', args.run ? 'RUN' : 'PRINT');
  console.log('');

  const failures = [];

  for (const specName of specs) {
    const specPath = SPEC_PATHS[specName];
    if (!specPath) {
      console.error(`Unknown spec "${specName}". Valid: ${Object.keys(SPEC_PATHS).join(', ')}`);
      process.exit(1);
    }

    for (const targetName of langs) {
      const target = TARGETS[targetName];
      if (!target) {
        console.warn(`Skipping unknown target "${targetName}"`);
        continue;
      }
      const outDir = path.join(target.outDir, specName);
      const res = generateOne({
        fs,
        runner: args.runner,
        specPath,
        lang: target.lang,
        outDir,
        run: args.run,
      });
      if (!res.ok) failures.push({ specName, target: targetName, status: res.status });
    }
  }

  if (failures.length) {
    console.error('\nGeneration failed for:');
    failures.forEach(f => console.error(`- ${f.specName}/${f.target} (exit ${f.status})`));
    process.exit(1);
  }

  console.log('\nDone.');
}

main();
