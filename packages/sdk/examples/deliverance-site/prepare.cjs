const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const sdkRoot = path.resolve(__dirname, '../..');
const sdkRequire = createRequire(path.join(sdkRoot, 'package.json'));
const { buildSync } = sdkRequire('esbuild');
const output = path.join(__dirname, 'dist/game.js');
buildSync({
  absWorkingDir: sdkRoot,
  entryPoints: [path.join(__dirname, 'client.ts')],
  outfile: output,
  alias: { '@aglit-ai/sdk/browser': path.join(sdkRoot, 'src/browser.ts') },
  bundle: true, platform: 'browser', format: 'esm', target: 'es2022',
  minify: true, sourcemap: false, legalComments: 'none',
});
if (!fs.statSync(output).isFile() || fs.statSync(output).size === 0) throw new Error('The Deliverance browser client was not prepared.');
