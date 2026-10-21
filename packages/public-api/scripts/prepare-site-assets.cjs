const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');

const repoRoot = path.resolve(__dirname, '../../..');
const sdkRoot = path.join(repoRoot, 'packages/sdk');
const bootstrapEntry = path.join(repoRoot, 'packages/public-api/src/worker/sites-bootstrap.ts');
const browserEntry = path.join(sdkRoot, 'src/browser.ts');
const workerSource = path.join(sdkRoot, 'site-worker.js');

function requireSource(file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile() || fs.statSync(file).size === 0) {
    throw new Error(`Private-site browser source is missing or empty: ${path.relative(repoRoot, file)}`);
  }
}

/** Prepare generic browser code only; private site content stays on its device. */
function prepareSiteAssets(outputDir) {
  if (typeof outputDir !== 'string' || !outputDir.trim()) {
    throw new Error('Private-site assets require an explicit output directory');
  }
  for (const source of [bootstrapEntry, browserEntry, workerSource]) requireSource(source);

  const destination = path.join(path.resolve(outputDir), '_sites');
  fs.mkdirSync(destination, { recursive: true });
  const bootstrapOutput = path.join(destination, 'bootstrap.js');
  const workerOutput = path.join(destination, 'worker.js');
  buildSync({
    absWorkingDir: repoRoot,
    entryPoints: [bootstrapEntry],
    outfile: bootstrapOutput,
    alias: { '@aglit-ai/sdk/browser': browserEntry },
    bundle: true,
    splitting: false,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    minify: true,
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'warning',
  });
  fs.copyFileSync(workerSource, workerOutput);
  for (const output of [bootstrapOutput, workerOutput]) {
    if (!fs.statSync(output).isFile() || fs.statSync(output).size === 0) {
      throw new Error(`Private-site browser asset is missing or empty: ${path.basename(output)}`);
    }
  }
  return { bootstrapOutput, workerOutput };
}

module.exports = { prepareSiteAssets };
