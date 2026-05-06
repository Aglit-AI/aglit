#!/usr/bin/env node

const esbuild = require('esbuild');
const path = require('path');
const fs = require('fs');
const { resolveElectronDistDir } = require('./utils/electron-dist-paths');

const packageDir = path.resolve(__dirname, '..');
const apiDir = path.join(packageDir, 'api');
const srcFile = path.join(apiDir, 'src', 'standalone', 'mcp-stdio-server.ts');
const distDir = resolveElectronDistDir({ packageDir });
const outDir = path.join(distDir, 'desktop-app', 'standalone');
const outFile = path.join(outDir, 'mcp-stdio-server.js');
const schemaSrcDir = path.resolve(packageDir, '..', 'types', 'schema');
const schemaOutDir = path.join(distDir, 'types', 'schema');
const sdkSrcEntry = path.resolve(packageDir, '..', 'sdk', 'src', 'index.ts');

if (!fs.existsSync(srcFile)) {
  console.error(`[build-mcp-stdio-server] Source file not found: ${srcFile}`);
  process.exit(1);
}

if (!fs.existsSync(outDir)) {
  fs.mkdirSync(outDir, { recursive: true });
}

const isProd = process.env.NODE_ENV === 'production';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function copySchemaDirectoryAtomically(srcDir, destDir) {
  const tempDir = `${destDir}-tmp-${process.pid}`;
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
      fs.cpSync(srcDir, tempDir, { recursive: true, force: true });
      fs.rmSync(destDir, { recursive: true, force: true });
      fs.renameSync(tempDir, destDir);
      return;
    } catch (error) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      if (attempt === maxAttempts) {
        throw error;
      }
      await sleep(150 * attempt);
    }
  }
}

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

    if (!fs.existsSync(schemaSrcDir)) {
      throw new Error(`Schema source directory not found: ${schemaSrcDir}`);
    }
    fs.mkdirSync(path.dirname(schemaOutDir), { recursive: true });
    await copySchemaDirectoryAtomically(schemaSrcDir, schemaOutDir);

    console.log(`[build-mcp-stdio-server] Successfully bundled MCP stdio server to ${outFile}`);
    console.log(
      `[build-mcp-stdio-server] Copied OpenAPI schemas to ${schemaOutDir} for packaged MCP runtime`
    );
  } catch (error) {
    console.error('[build-mcp-stdio-server] esbuild failed');
    console.error(error);
    process.exit(1);
  }
}

build();
