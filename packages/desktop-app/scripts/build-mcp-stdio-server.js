#!/usr/bin/env node

const esbuild = require('esbuild');
const path = require('path');
const fs = require('fs');

const packageDir = path.resolve(__dirname, '..');
const apiDir = path.join(packageDir, 'api');
const srcFile = path.join(apiDir, 'src', 'standalone', 'mcp-stdio-server.ts');
const outDir = path.join(packageDir, 'dist-electron', 'desktop-app', 'standalone');
const outFile = path.join(outDir, 'mcp-stdio-server.js');
const sdkSrcEntry = path.resolve(packageDir, '..', 'sdk', 'src', 'index.ts');

if (!fs.existsSync(srcFile)) {
  console.error(`[build-mcp-stdio-server] Source file not found: ${srcFile}`);
  process.exit(1);
}

if (!fs.existsSync(outDir)) {
  fs.mkdirSync(outDir, { recursive: true });
}

const isProd = process.env.NODE_ENV === 'production';

async function build() {
  try {
    await esbuild.build({
      entryPoints: [srcFile],
      bundle: true,
      platform: 'node',
      target: 'node20',
      format: 'cjs',
      outfile: outFile,
      minify: isProd,
      treeShaking: true,
      sourcemap: false,
      logLevel: 'info',
      plugins: [
        {
          name: 'aglit-sdk-source',
          setup(build) {
            build.onResolve({ filter: /^@aglit-ai\/sdk$/ }, () => {
              return { path: sdkSrcEntry };
            });
          },
        },
      ],
      external: [
        // Bundle everything - no external dependencies needed
      ],
    });

    // Make the output file executable (shebang is preserved by esbuild)
    fs.chmodSync(outFile, 0o755);

    console.log(`[build-mcp-stdio-server] Successfully bundled MCP stdio server to ${outFile}`);
  } catch (error) {
    console.error('[build-mcp-stdio-server] esbuild failed');
    console.error(error);
    process.exit(1);
  }
}

build();
