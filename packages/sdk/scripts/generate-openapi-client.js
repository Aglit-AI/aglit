#!/usr/bin/env node

/**
 * Helper for generating multi-language SDKs from our OpenAPI specs.
 *
 * This intentionally defaults to printing commands (not executing) so it’s safe
 * in restricted environments. Pass `--run` to execute if your environment has
 * Docker or openapi-generator installed.
 */

const { spawnSync } = require('child_process');
const path = require('path');

function parseArgs(argv) {
  const args = { spec: 'desktop', lang: null, out: null, run: false, runner: 'docker' };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--spec') args.spec = argv[++i];
    else if (token === '--lang') args.lang = argv[++i];
    else if (token === '--out') args.out = argv[++i];
    else if (token === '--list') args.list = true;
    else if (token === '--run') args.run = true;
    else if (token === '--runner') args.runner = argv[++i]; // docker | openapi-generator
  }
  return args;
}

const DESKTOP_API_OPENAPI_PATH = require.resolve('@aglit-ai/types/schema/api.openapi.yaml');
const TOOLS_API_OPENAPI_PATH = require.resolve('@aglit-ai/types/schema/tools-api.openapi.yaml');
const PROVIDER_SPI_OPENAPI_PATH =
  require.resolve('@aglit-ai/types/schema/provider-spi.openapi.yaml');

const args = parseArgs(process.argv.slice(2));
if (args.list) {
  console.log('Common openapi-generator generators:');
  console.log('- typescript-fetch');
  console.log('- typescript-axios');
  console.log('- javascript');
  console.log('- javascript-axios');
  console.log('- python');
  console.log('- java');
  console.log('- rust');
  console.log('- go');
  console.log('- csharp');
  process.exit(0);
}
if (!args.lang || !args.out) {
  console.error(
    'Usage: generate:clients -- --spec desktop|tools|provider-spi --lang <generator> --out <dir> [--run] [--runner docker|openapi-generator]'
  );
  process.exit(1);
}

let specPath = DESKTOP_API_OPENAPI_PATH;
if (args.spec === 'tools') {
  specPath = TOOLS_API_OPENAPI_PATH;
} else if (args.spec === 'provider-spi') {
  specPath = PROVIDER_SPI_OPENAPI_PATH;
}
const outDir = path.resolve(process.cwd(), args.out);

const dockerCommand = [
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
  args.lang,
  '-o',
  '/out',
];

const nativeCommand = [
  'openapi-generator',
  'generate',
  '-i',
  specPath,
  '-g',
  args.lang,
  '-o',
  outDir,
];

const chosen = args.runner === 'openapi-generator' ? nativeCommand : dockerCommand;

console.log('\nOpenAPI spec:', specPath);
console.log('Generator:', args.lang);
console.log('Output:', outDir);
console.log(
  '\nCommand:\n',
  chosen.map(c => (c.includes(' ') ? JSON.stringify(c) : c)).join(' '),
  '\n'
);

if (!args.run) process.exit(0);

// Clean the output directory before regenerating to remove stale files
const fs = require('fs');
if (fs.existsSync(outDir)) {
  console.log('Cleaning output directory:', outDir);
  fs.rmSync(outDir, { recursive: true, force: true });
}
fs.mkdirSync(outDir, { recursive: true });

const [bin, ...rest] = chosen;
const result = spawnSync(bin, rest, { stdio: 'inherit' });
process.exit(result.status ?? 1);
