#!/usr/bin/env node

const esbuild = require('esbuild');
const developmentBundler = require('./development-esbuild-context.cjs');
const path = require('path');
const fs = require('fs');
const { resolveElectronDistDir } = require('./utils/electron-dist-paths');
const { desktopManagedDataPlugin, assertNoPrivateManagedData } = require('./utils/desktop-managed-data.cjs');

const packageDir = path.resolve(__dirname, '..');
const apiDir = path.join(packageDir, 'api');
const srcFile = path.join(apiDir, 'src', 'standalone', 'mcp-stdio-server.ts');
const distDir = resolveElectronDistDir({ packageDir });
const outDir = path.join(distDir, 'desktop-app', 'standalone');
const outFile = path.join(outDir, 'mcp-stdio-server.js');
const bundledOutFile = path.join(outDir, 'mcp-stdio-server.bundle.js');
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
    const result = await developmentBundler.build(esbuild,'mcp-stdio',{
      loader: { '.py': 'text', '.sh': 'text', '.ps1': 'text' },
      entryPoints: [srcFile],
      metafile: true,
      bundle: true,
      platform: 'node',
      target: 'node20',
      format: 'cjs',
      outfile: bundledOutFile,
      minify: isProd,
      treeShaking: true,
      sourcemap: false,
      logLevel: 'info',
      plugins: [
        desktopManagedDataPlugin(packageDir),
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
        // Sharp 0.35 resolves its platform-native binding with
        // createRequire(import.meta.url). Inlining that ESM loader into this CommonJS bundle
        // erases import.meta.url and crashes the packaged MCP before initialization. Keep Sharp
        // external so Node loads the signed, packaged native dependency through NODE_PATH.
        'sharp',
      ],
    });
    assertNoPrivateManagedData(result.metafile);

    // Keep the stable MCP entrypoint tiny so a supervisor-owned deploy canary can publish a
    // process identity before loading the bundled server and its dependency graph. Older active
    // generations may still run the legacy stale-resource reaper during a zero-downtime
    // promotion. That reaper treats any command containing `mcp-stdio-server` whose parent is not
    // a provider as orphaned; the canary is intentionally parented by the stable supervisor. A
    // canary-specific process title makes the short-lived verifier invisible to those legacy
    // reapers without weakening ordinary MCP cleanup or relying on deploy timing.
    const launcher = `#!/usr/bin/env node
'use strict';

const args = process.argv.slice(2);
const sessionIdIndex = args.indexOf('--session-id');
const sessionId = sessionIdIndex >= 0 ? args[sessionIdIndex + 1] : undefined;
const isDeployCanary =
  args.includes('--deploy-canary') ||
  (typeof sessionId === 'string' && sessionId.startsWith('deploy-mcp-canary-'));

if (isDeployCanary) {
  process.title = 'aglit-deploy-canary';
}

require('./mcp-stdio-server.bundle.js');
`;
    fs.writeFileSync(outFile, launcher, { mode: 0o755 });

    // Make both outputs executable. The stable entrypoint is invoked by Codex and the deploy
    // supervisor; the bundle remains directly runnable for bounded diagnostics.
    fs.chmodSync(outFile, 0o755);
    fs.chmodSync(bundledOutFile, 0o755);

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
    if(process.env.AGLIT_DESKTOP_BUILD_WORKER==='1')throw error;
    process.exit(1);
  }
}

if(require.main===module)build();
module.exports={build};
