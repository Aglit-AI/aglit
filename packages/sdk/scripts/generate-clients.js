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
 * By default this prints the commands (safe). Pass --run to execute. Default runner: openapi-generator (local, via openapi-generator-cli).
 */

const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const SPEC_PATHS = {
  desktop: require.resolve('@aglit-ai/types/schema/api.openapi.yaml'),
  tools: require.resolve('@aglit-ai/types/schema/tools-api.openapi.yaml'),
  'provider-spi': require.resolve('@aglit-ai/types/schema/provider-spi.openapi.yaml'),
};

const TARGETS = {
  typescript: {
    lang: 'typescript-fetch',
    outDir: path.join(__dirname, '..', 'typescript', 'generated'),
  },
  javascript: {
    lang: 'javascript',
    outDir: path.join(__dirname, '..', 'javascript', 'generated'),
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
  ruby: {
    lang: 'ruby',
    outDir: path.join(__dirname, '..', 'ruby', 'generated'),
  },
  go: {
    lang: 'go',
    outDir: path.join(__dirname, '..', 'go', 'generated'),
  },
  scala: {
    lang: 'scala-sttp',
    outDir: path.join(__dirname, '..', 'scala', 'generated'),
  },
};

const SPEC_OUTPUT_OVERRIDES = {
  'provider-spi': {
    typescript: path.join(__dirname, '..', 'provider-spi', 'typescript', 'generated'),
  },
};

function parseArgs(argv) {
  const args = {
    run: false,
    runner: 'openapi-generator', // openapi-generator | docker
    specs: ['desktop', 'tools', 'provider-spi'],
    // Default to only JS/TS for now; other languages can be requested via --langs
    langs: ['typescript', 'javascript'],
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

const EXTRA_ARGS = ['--skip-validate-spec'];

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
    ...EXTRA_ARGS,
  ];
}

function nativeCmd({ specPath, lang, outDir }) {
  const localBin = path.join(__dirname, '..', 'node_modules', '.bin', 'openapi-generator-cli');
  if (fs.existsSync(localBin)) {
    return [localBin, 'generate', '-i', specPath, '-g', lang, '-o', outDir, ...EXTRA_ARGS];
  }
  // Fallback to npx with explicit version to avoid placeholder packages
  return [
    'npx',
    '@openapitools/openapi-generator-cli@latest',
    'generate',
    '-i',
    specPath,
    '-g',
    lang,
    '-o',
    outDir,
    ...EXTRA_ARGS,
  ];
}

function getJavaMajorVersion() {
  const res = spawnSync('java', ['-version'], { encoding: 'utf8' });
  const output = `${res.stdout || ''}\n${res.stderr || ''}`;
  const match = output.match(/version \"([\d._]+)/);
  if (!match || !match[1]) return null;
  const version = match[1];
  // java 1.8.x => major 8
  if (version.startsWith('1.')) {
    const parts = version.split('.');
    return parts.length > 1 ? parseInt(parts[1], 10) || null : null;
  }
  const major = parseInt(version.split('.')[0], 10);
  return Number.isFinite(major) ? major : null;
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

function resolveOutDir(specName, targetName, target) {
  const override = SPEC_OUTPUT_OVERRIDES[specName]?.[targetName];
  if (override) {
    return path.join(override, specName);
  }
  return path.join(target.outDir, specName);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const langs = args.langs;
  const specs = args.specs;

  console.log('Generating SDK clients');
  console.log('Specs:', specs.join(', '));
  console.log('Targets:', langs.join(', '));
  console.log('Runner:', args.runner);
  console.log('Mode:', args.run ? 'RUN' : 'PRINT');
  console.log('');

  if (args.run && args.runner === 'openapi-generator') {
    const javaMajor = getJavaMajorVersion();
    if (!javaMajor) {
      console.error('Java runtime not detected. Install Java 11+ or re-run with --runner docker.');
      process.exit(1);
    }
    if (javaMajor < 11) {
      console.error(
        `Java ${javaMajor} detected. OpenAPI Generator requires Java 11+. Install Java 11+ or re-run with --runner docker.`
      );
      process.exit(1);
    }
  }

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
      const outDir = resolveOutDir(specName, targetName, target);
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
