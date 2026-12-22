#!/usr/bin/env node

const esbuild = require('esbuild');
const developmentBundler = require('./development-esbuild-context.cjs');
const { installCustomerDevelopmentStartupDiagnostics } = require('./customer-development-startup-diagnostics.cjs');
const path = require('path');
const fs = require('fs');
const { desktopManagedDataPlugin, assertNoPrivateManagedData, assertWindowsReleaseInputCoverage } = require('./utils/desktop-managed-data.cjs');
const { execSync, execFileSync } = require('child_process');
const { resolveElectronDistDir } = require('./utils/electron-dist-paths');
const { rootSkillRuntimeResources, rootSkillRuntimePlugin } = require('./utils/root-skill-runtime-resources.cjs');
const { stageSqliteStorageWorker } = require('./utils/stage-sqlite-storage-worker.cjs');

const packageDir = path.resolve(__dirname, '..');
const electronDir = path.join(packageDir, 'electron');
const distDir = resolveElectronDistDir({ packageDir });
const outDir = path.join(distDir, 'desktop-app', 'electron');

const controlPlaneOnly = process.argv.includes('--control-plane-only');
const entryPoints = {
  'computer-use-environment': path.join(electronDir, 'computer-use-environment.ts'),
  'desktop-environment': path.join(electronDir, 'desktop-environment.ts'),
  'pipeline-controller-worker': path.resolve(packageDir, '../pipeline-app/src/pipeline-controller-worker.ts'),
  'pipeline-controller-host': path.join(electronDir, 'pipeline-controller-host.ts'),
  // Native pipeline commands must outlive an API controller reload. Bundle the
  // supervisor's canonical disk/log/native-package-manager closure separately.
  'device-pipeline-command': path.resolve(packageDir, '../pipeline-app/src/device-pipeline-command-entry.cjs'),
  'codex-native-preflight': path.join(electronDir, 'codex-native-preflight.ts'),
  'customer-mac-factory-package-admission': path.join(electronDir, 'customer-mac-factory-package-admission.ts'),
  'customer-mac-model-admission': path.join(electronDir, 'customer-mac-model-selection-contract.ts'),
  // Separately compiled updateable provider closure. Native supervisor imports
  // only the fixed guest-service adapter, never these generation entrypoints.
  'customer-mac-guest-worker': path.join(electronDir, 'customer-mac-guest-worker.ts'),
  'customer-windows-guest-worker': path.join(electronDir, 'customer-windows-guest-worker.ts'),
  'codex-peer-worker': path.resolve(packageDir, '../runtime-api/src/node/providers/voice-bridge/codex-peer-worker.ts'),
  'conversation-search-worker': path.resolve(packageDir, '../runtime-api/src/node/conversations/conversation-search-worker.ts'),
  'windows-project-worker': path.join(packageDir, 'api/src/services/devices/windows-project-worker.ts'),
  'dev-swarm-checkout-worker': path.join(packageDir, 'api/src/services/provider/dev-swarm-checkout-worker.ts'),
  'codex-history-index-worker': path.resolve(packageDir, '../runtime-api/provider/codex-history-index-worker.cjs'),
  main: path.join(electronDir, 'main.ts'),
  'runtime-supervisor': path.join(electronDir, 'runtime-supervisor.ts'),
  'runtime-native-entry': path.join(electronDir, 'runtime-native-entry.ts'),
  'runtime-generation-supervisor': path.join(
    packageDir,
    'api/src/services/deploy/runtime-generation-supervisor.ts'
  ),
  'public-desktop-activation-worker': path.join(electronDir, 'public-desktop-activation-worker.ts'),
  preload: path.join(electronDir, 'preload.ts'),
  'remote-security-preload': path.join(electronDir, 'remote-security-preload.ts'),
  'customer-vm-console-preload': path.join(packageDir, 'controller-support', 'customer-vm-console-preload.ts'),
  'customer-setup-preload': path.join(electronDir, 'customer-setup-preload.ts'),
  'customer-host-session-preload': path.join(electronDir, 'customer-host-session-preload.ts'),
  'preload-screen-overlay': path.join(electronDir, 'preload-screen-overlay.ts'),
  'persistent-desktop-publisher-preload': path.join(
    electronDir,
    'persistent-desktop-publisher-preload.ts'
  ),
};
if (controlPlaneOnly) {
  delete entryPoints['pipeline-controller-worker'];
  delete entryPoints['pipeline-controller-host'];
  for (const name of Object.keys(entryPoints)) {
    if (!['runtime-supervisor', 'runtime-generation-supervisor', 'runtime-native-entry', 'public-desktop-activation-worker'].includes(name)) {
      delete entryPoints[name];
    }
  }
}

const publisherRendererEntry = path.join(electronDir, 'persistent-desktop-publisher-renderer.ts');
const publisherHtmlEntry = path.join(electronDir, 'persistent-desktop-publisher.html');
const isProd = process.env.NODE_ENV === 'production';
const sourceApi = !isProd && process.env.AGLIT_DEV_SOURCE_API === '1';
const sourceStartupBanner = !isProd
  ? `// Source generations live outside the checkout; resolve their existing task
     // dependencies before bundled imports evaluate, including native externals.
     if (process.type === 'browser' && process.env.AGLIT_DEV_SOURCE_ROOT) {
       const sourcePath = require('path');
       const sourceFs = require('fs');
       const sourceRoot = process.env.AGLIT_DEV_SOURCE_ROOT;
       if (!sourcePath.isAbsolute(sourceRoot) || sourceFs.realpathSync(sourceRoot) !== sourceRoot)
         throw new Error('Canonical development source root required');
       // A committed-source fallback generation resolves the snapshot's own
       // dependency links, so bundled externals share its workspace modules.
       const dependencies = sourcePath.join(${require('./source-api-esbuild-plugin.cjs').sourceModuleRootExpression('sourceRoot')}, 'node_modules');
       // Parent-directory installs otherwise win before NODE_PATH (for example
       // an unrelated ~/node_modules/ws), changing behavior across build hosts.
       module.paths = [dependencies, ...module.paths.filter(entry => entry !== dependencies)];
       process.env.NODE_PATH = [dependencies, process.env.NODE_PATH].filter(Boolean).join(sourcePath.delimiter);
       require('module').Module._initPaths();
     }
     ${sourceApi ? require('./source-api-esbuild-plugin.cjs').sourceApiBanner() : ''}
     ${process.env.AGLIT_LOCAL_GUEST === '1' ? `(${installCustomerDevelopmentStartupDiagnostics.toString()})();` : ''}`
  : '';
const runtimeReleaseKey = (process.env.AGLIT_RUNTIME_RELEASE_PUBLIC_KEY || '').trim();
const runtimeReleaseFeed = ''; // GitHub runtime pulls are retired.
if (runtimeReleaseKey) {
  require('../api/src/services/deploy/runtime-release.cjs').publicKey(runtimeReleaseKey);
}

// Source maps are a development aid and must never enter a production bundle.
const enableSourceMaps = !isProd && process.env.AGLIT_ELECTRON_SOURCEMAP === '1';

const externalModules = [
  'electron',
  'original-fs',
  'better-sqlite3',
  // Windows packages the original, lock-pinned JS files. Other platforms use
  // the system transport and never enter the Windows command handler.
  ...(isProd ? ['ssh2'] : []),
  'cpu-features', // Optional ssh2 native add-on may be present in older workspaces.
  '@roamhq/wrtc',
  'fsevents',
  'get-windows',
  '@mapbox/node-pre-gyp',
  'mock-aws-s3',
  'aws-sdk',
  'nock',
  'ws',
  '@ffmpeg-installer/ffmpeg',
  'sharp',
  'semver',
  'detect-libc',
  'onnxruntime-node',
  '@aglit-ai/sdk',
  'pdf-parse',
  '@hurdlegroup/robotjs',
];

function stageMainRuntimeResources(outputDir) {

  assertWindowsReleaseInputCoverage(packageDir, [
    path.resolve(packageDir, '../runtime-api/provider/codex-release.json'),
    ...rootSkillRuntimeResources.map(relative => path.resolve(packageDir, '../root-workspace', relative)),
    path.resolve(packageDir, '../../scripts/deploy/pipeline-host-capacity-sdk.cjs'),
    ...['create-task-worktree.py', 'task-worktree-profile.json'].map(name => path.resolve(packageDir, '../../scripts/dev', name)),
  ]);
  fs.copyFileSync(path.resolve(packageDir, '../runtime-api/provider/codex-release.json'),
    path.join(outputDir, 'codex-release.json'));

  // root-workspace is inlined by esbuild, so its __dirname becomes the directory
  // containing main.js. Keep all published instruction resources there.
  for (const relativePath of rootSkillRuntimeResources) {
    const source = path.resolve(packageDir, '..', 'root-workspace', relativePath);
    const target = path.join(outputDir, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  }
  fs.mkdirSync(path.join(outputDir,'pipeline-resources'),{recursive:true});
  fs.rmSync(path.join(outputDir,'pipeline-resources','original-launch-context.py'),{force:true});
  fs.copyFileSync(path.resolve(packageDir,'../../scripts/deploy/pipeline-host-capacity-sdk.cjs'),path.join(outputDir,'pipeline-resources','pipeline-host-capacity-sdk.cjs'));
  // The canonical Python helper applies source-only sparse rules before any
  // checkout. A packaged runtime cannot assume a source checkout around main.js.
  for (const filename of ['create-task-worktree.py', 'task-worktree-profile.json']) {
    const source = path.resolve(packageDir, '../../scripts/dev', filename);
    const target = path.join(outputDir, 'pipeline-resources', filename);
    fs.mkdirSync(path.dirname(target), {recursive:true});
    fs.copyFileSync(source, target);
  }
  // Pipeline custody reads every Windows process identity through this helper;
  // a Windows controller without it cannot prove supervisor identity.
  if (process.platform === 'win32') {
    const { buildWindowsProcessHelper, HELPER } = require('./build-windows-process-helper.js');
    const helper = path.join(outputDir, 'pipeline-resources', HELPER);
    fs.copyFileSync(buildWindowsProcessHelper(), helper);
    if (process.env.AGLIT_GITHUB_RELEASE === '1' && process.env.AGLIT_GITHUB_RELEASE_PACKAGE === 'desktop-app' &&
        process.env.SKIP_CODE_SIGNING !== '1' && !process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY) {
      const signing = require('./utils/windows-artifact-signing.cjs');
      const signingSettings = signing.settings();
      // The controller manifest and build receipt must hash the signed helper.
      // The later tree-signing pass preserves valid existing signatures.
      if (signingSettings) signing.signFiles([helper], signingSettings);
    }
  }
}

// A source-only manifest binds the same compiler inputs on host and guest. The
// transfer closure separately includes outputs, so worker provenance has no
// self-reference to the receipt being produced.
function readDevelopmentSourceManifest() {
  const sourceRoot=path.resolve(packageDir,'../..');
  const file=process.env.AGLIT_DEV_SOURCE_MANIFEST||path.join(sourceRoot,'aglit-development-source.json');
  if(!path.isAbsolute(file))throw Error('Absolute development source manifest required');
  const stat=fs.lstatSync(file);
  let manifestBytes;
  if(process.platform==='win32')manifestBytes=require('../../../scripts/deploy/customer-controller-windows-custody.cjs').heldPrivateWindowsBytes(file,4*1024**2);
  else{
    if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid()||stat.nlink!==1||(stat.mode&0o077)||stat.size<1||stat.size>4*1024**2)throw Error('Private development source manifest required');
    manifestBytes=fs.readFileSync(file);
  }
  const source=JSON.parse(manifestBytes.toString('utf8'));
  if(Object.keys(source).sort().join(',')!=='baseCommit,files,kind'||source.kind!=='aglit-local-development-source-v1'||! /^[a-f0-9]{40}$/.test(source.baseCommit)||!Array.isArray(source.files)||source.files.length<1||source.files.length>10000)throw Error('Actual local development source required');
  const seen=new Set();
  for(const row of source.files){
    if(!row||Object.keys(row).sort().join(',')!=='bytes,path,sha256'||typeof row.path!=='string'||row.path.startsWith('/')||row.path.includes('\\')||row.path.split('/').some(part=>!part||part==='..'||part==='.git'||part==='node_modules'||/^\.env(?:\.|$)/.test(part))||seen.has(row.path)||!Number.isSafeInteger(row.bytes)||row.bytes<0||row.bytes>128*1024**2||! /^[a-f0-9]{64}$/.test(row.sha256))throw Error('Public development source files required');
    seen.add(row.path);
  }
  return source;
}

// A Dev follower (scripts/dev/push-dev-source.cjs) holds the committed tree as a plain
// folder with no .git; the pusher records which commit it sent. Only development
// builds accept that record, and only when Git itself cannot answer.
function checkoutCommit() {
  try {
    return execFileSync('git',['rev-parse','HEAD'],{cwd:packageDir,encoding:'utf8',timeout:sourceApi ? 30000 : 5000,stdio:['ignore','pipe','pipe']}).trim();
  } catch (error) {
    if (process.env.NODE_ENV==='development') {
      try {
        const follow=JSON.parse(fs.readFileSync(path.resolve(packageDir,'../../.aglit-dev-follow.json'),'utf8'));
        if (follow?.kind==='aglit-dev-follow-v1'&&/^[a-f0-9]{40}$/.test(follow.commit)) return follow.commit;
      } catch { /* No follower record: report the Git failure. */ }
    }
    throw error;
  }
}

function stagePipelineControllerManifest(outputDir) {
  const {createManifest}=require(path.resolve(packageDir,'../pipeline-app/src/pipeline-controller-manifest.cjs'));
  const developmentSource=process.env.NODE_ENV==='development'&&
    (process.env.AGLIT_LOCAL_GUEST==='1'||Boolean(process.env.AGLIT_DEV_SOURCE_MANIFEST));
  const sourceCommit=developmentSource
    ? readDevelopmentSourceManifest().baseCommit
    : checkoutCommit();
  const manifest=createManifest({root:outputDir,sourceCommit,entry:'pipeline-controller-worker.js',files:[
    'pipeline-controller-worker.js','pipeline-controller-host.js','device-pipeline-command.js',
    'pipeline-resources/create-task-worktree.py','pipeline-resources/task-worktree-profile.json',
    'pipeline-resources/pipeline-host-capacity-sdk.cjs',
    ...(process.platform === 'win32' ? ['pipeline-resources/WindowsProcessHelper.exe'] : []),
  ]});
  fs.writeFileSync(path.join(outputDir,'pipeline-controller-manifest.json'),JSON.stringify(manifest),{mode:0o600});
}

async function build() {
  try {
    require('./prepare-windows-system-prompt-identity.cjs').prepareWindowsSystemPromptIdentity();
    for (const [name, entry] of Object.entries(entryPoints)) {
      if (!fs.existsSync(entry)) {
        console.error(`[build-electron-main] Entry point not found for ${name}: ${entry}`);
        process.exit(1);
      }
    }

    if (!fs.existsSync(outDir)) {
      fs.mkdirSync(outDir, { recursive: true });
    }

    if (!controlPlaneOnly) {
      // Package exports resolve compiled Node modules, not their TypeScript source.
      // Build that boundary even when the optional Electron typecheck is skipped.
      // Synced source intentionally excludes dist. Compile exported shared types
      // before their runtime consumer; existing outputs may belong to older source.
      // Disable mtime-based incremental reuse across devices/sync projections.
      // A Dev source build (type check skipped) emits despite type errors so one
      // agent's unfinished edit doesn't fail everyone's build; merge checks enforce types.
      const tolerant = process.env.AGLIT_SKIP_ELECTRON_TYPE_CHECK === '1';
      for (const config of ['../types/tsconfig.json', '../runtime-api/tsconfig.node.json']) {
        const args = tolerant
          ? ['-p', path.resolve(packageDir, config), '--noEmitOnError', 'false']
          : ['--build', path.resolve(packageDir, config), '--force'];
        try {
          execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), ...args], {
            cwd: path.resolve(packageDir, '../..'), stdio: 'inherit',
          });
        } catch (error) {
          // tsc exits 2 when it reports errors but still emitted output.
          if (!tolerant || error.status !== 2) throw error;
          console.warn(`[build-electron-main] ${config} has type errors; using emitted output`);
        }
      }
      const runtimeModule = require.resolve('@aglit-ai/runtime-api/node/approvals/paused-tool-service');
      delete require.cache[runtimeModule];
      const { PausedToolService } = require(runtimeModule);
      const nativeRequest = { threadId: 'build-thread', turnId: 'build-turn', itemId: 'build-item',
        isBlocking: false, autoResolutionMs: null,
        questions: [{ id: 'choice', header: 'Choice', question: 'Choose' }] };
      let registered;
      PausedToolService.prototype.registerUserInputRequest.call({
        registerPendingApproval: entry => { registered = entry; },
        notifyEmailRelayPendingApproval: async () => {},
      }, { userInputRequest: nativeRequest });
      const schema = require('@aglit-ai/types/generated/runtime-api-types').RUNTIME_API_COMPONENT_SCHEMAS;
      if (registered?.userInputRequest !== nativeRequest ||
          !schema.NativeUserInputRequest?.properties?.questions ||
          !schema.NativeUserInputAnswers?.additionalProperties)
        throw new Error('Compiled native question contract required before bundling');
      console.log('[build-electron-main] Shared runtime contract verified', JSON.stringify({
        module: runtimeModule,
        sha256: require('crypto').createHash('sha256').update(fs.readFileSync(runtimeModule)).digest('hex'),
      }));
    }

    // Type-check first to catch TypeScript errors before bundling
    // esbuild only transpiles and doesn't perform type checking
    const skipTypeCheck = controlPlaneOnly || process.env.AGLIT_SKIP_ELECTRON_TYPE_CHECK === '1';
    if (!skipTypeCheck) {
      console.log('[build-electron-main] Running TypeScript type check...');
      try {
        execSync('npx tsc -p tsconfig.electron.json --noEmit', {
          cwd: packageDir,
          stdio: 'inherit',
        });
        console.log('[build-electron-main] Type check passed');
      } catch (typeError) {
        console.error('[build-electron-main] TypeScript type check failed');
        process.exit(1);
      }
    }

    // Write to a temporary directory and atomically replace the target dir to
    // avoid consumers (e.g., electron-builder) observing a half-written bundle.
    // Use a per-process temp dir to avoid races when file watchers trigger back-to-back rebuilds.
    const tempOutDir = path.join(outDir, '..', `_${controlPlaneOnly ? "control-plane" : "electron"}-tmp-${process.pid}`);
    if (fs.existsSync(tempOutDir)) {
      fs.rmSync(tempOutDir, { recursive: true, force: true });
    }
    const mainBuild = await developmentBundler.build(esbuild,'electron-main',{
      loader: { '.py': 'text', '.sh': 'text', '.ps1': 'text' },
      metafile: true,
      entryPoints,
      // Managed deltas ship the complete current SDK outside the baseline ASAR.
      // Resolve it before the bootstrap's packaged-first fallback can select an
      // old archive header that lacks newly added SDK modules. Preloads skip this.
      banner: { js: `${sourceStartupBanner}
      if (process.type === 'browser' && process.resourcesPath) {
        const nativeSdkModule = require('module');
        const nativeSdkPath = require('path').join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', '@aglit-ai', 'sdk');
        if (require('fs').existsSync(nativeSdkPath)) {
          const previousSdkResolve = nativeSdkModule._resolveFilename;
          nativeSdkModule._resolveFilename = function(request, parent, isMain, options) {
            if (request === '@aglit-ai/sdk' || request.startsWith('@aglit-ai/sdk/')) {
              const exact = request === '@aglit-ai/sdk' ? nativeSdkPath : require('path').join(nativeSdkPath, request.slice('@aglit-ai/sdk/'.length));
              return previousSdkResolve.call(this, exact, parent, isMain, options);
            }
            return previousSdkResolve.call(this, request, parent, isMain, options);
          };
        }
      }` },
      plugins: [
        ...(sourceApi ? [require('./source-api-esbuild-plugin.cjs').sourceApiPlugin(packageDir)] : []),
        rootSkillRuntimePlugin(packageDir),
        desktopManagedDataPlugin(packageDir),
        {
          name: 'authoritative-types-source',
          setup(build) {
            build.onResolve({ filter: /^@aglit-ai\/crypto\/managed-device-request$/ }, () => ({
              path: path.resolve(packageDir, '../crypto/src/managed-device-request.ts'),
            }));
            build.onResolve({ filter: /^@aglit-ai\/public-api-client$/ }, () => ({
              path: path.resolve(packageDir, '../public-api-client/src/index.ts'),
            }));
            build.onResolve({ filter: /^@aglit-ai\/types$/ }, () => ({
              path: path.resolve(packageDir, '../types/src/index.ts'),
            }));
            build.onResolve({ filter: /^@aglit-ai\/types\/generated\/runtime-api-types$/ }, () => ({
              path: path.resolve(packageDir, '../types/src/generated/runtime-api-types.ts'),
            }));
            build.onResolve({ filter: /^@aglit-ai\/runtime-api\/provider\/codex-config$/ }, args =>
              args.kind === 'require-resolve' &&
              args.importer === path.join(packageDir, 'api/src/services/provider/codex-memory-harness.ts')
                ? { path: './codex-release.json', external: true } : undefined);
            build.onResolve({ filter: /^@aglit-ai\/runtime-api\/node\/approvals\// }, args => ({
              path: path.resolve(packageDir, '../runtime-api/src/node',
                args.path.slice('@aglit-ai/runtime-api/node/'.length) + '.ts'),
            }));
          },
        },
        {
          name: 'separate-runtime-controller',
          setup(build) {
            build.onResolve(
              { filter: /^\.\.\/api\/src\/services\/deploy\/runtime-generation-supervisor$/ },
              args =>
                args.importer === path.join(electronDir, 'runtime-supervisor.ts')
                  ? { path: './runtime-generation-supervisor.js', external: true }
                  : undefined
            );
          },
        },
      ],
      bundle: true,
      define: {
        __AGLIT_RUNTIME_RELEASE_PUBLIC_KEY__: JSON.stringify(runtimeReleaseKey),
        __AGLIT_RUNTIME_RELEASE_FEED_URL__: JSON.stringify(runtimeReleaseFeed),
      },
      platform: 'node',
      target: 'node20',
      format: 'cjs',
      outdir: tempOutDir,
      outbase: electronDir,
      entryNames: '[name]',
      minify: isProd,
      treeShaking: true,
      sourcemap: enableSourceMaps,
      logLevel: 'info',
      external: externalModules,
    });
    if (sourceApi) await require('./source-api-esbuild-plugin.cjs').recordSourceApiInputs(esbuild, mainBuild, packageDir, externalModules, controlPlaneOnly ? undefined : tempOutDir);
    // Only source-profile main shares the identity module initialized by its
    // external source API. Controllers, workers and sealed releases stay bundled.
    const mutableRuntimeImports = Object.entries(mainBuild.metafile.outputs).flatMap(([file, output]) =>
      output.imports.filter(value => value.external && value.path.startsWith('@aglit-ai/runtime-api') &&
        !(sourceApi && path.basename(file) === 'main.js' &&
          value.path === '@aglit-ai/runtime-api/node/conversations/session-config-utils')));
    if (mutableRuntimeImports.length)
      throw new Error('Shared runtime modules must be bundled into the selected generation');
    assertNoPrivateManagedData(mainBuild.metafile);
    // A checkout with the team edition must ship it. Otherwise existing teams
    // would lose invitations and member access without any build error.
    if (!sourceApi && entryPoints.main && fs.existsSync(path.resolve(packageDir, '../../ee/packages/team-desktop/src/register.ts'))
        && !Object.keys(mainBuild.metafile.inputs).some(file => file.replaceAll('\\', '/').endsWith('ee/packages/team-desktop/src/register.ts')))
      throw new Error('The team edition is in this checkout but not in the Electron main bundle.');
    if (controlPlaneOnly) {
      // The supervisor pair is bundled together. Publish only their own files;
      // keep main, preload, renderer and API outputs intact. This compiles artifacts
      // only: a signed release still needs the normal packaging/rollout path.
      for (const name of Object.keys(entryPoints)) {
        for (const suffix of ['.js', '.js.map']) {
          const source = path.join(tempOutDir, name + suffix);
          const target = path.join(outDir, name + suffix);
          if (fs.existsSync(source)) fs.renameSync(source, target);
          else if (suffix === '.js.map') fs.rmSync(target, { force: true });
        }
      }
      fs.rmSync(tempOutDir, { recursive: true, force: true });
      console.log(`[build-control-plane] Wrote supervisor bundles to ${outDir}`);
      return;
    }
    await developmentBundler.build(esbuild,'publisher-renderer',{
      entryPoints: { 'persistent-desktop-publisher-renderer': publisherRendererEntry },
      bundle: true,
      platform: 'browser',
      target: 'chrome124',
      format: 'iife',
      outdir: tempOutDir,
      minify: isProd,
      treeShaking: true,
      sourcemap: enableSourceMaps,
      logLevel: 'info',
    });
    fs.copyFileSync(publisherHtmlEntry, path.join(tempOutDir, 'persistent-desktop-publisher.html'));

    stageMainRuntimeResources(tempOutDir);
    stagePipelineControllerManifest(tempOutDir);

    // Replace old output atomically
    if (fs.existsSync(outDir)) {
      // On macOS, we sometimes race with file watchers briefly holding onto files
      // in the output folder, causing rmSync to throw ENOTEMPTY/EBUSY. Retrying
      // keeps dev-watch stable instead of crashing nodemon.
      const retryableCodes = new Set(['ENOTEMPTY', 'EBUSY', 'EPERM']);
      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
          break;
        } catch (error) {
          const code = error && typeof error === 'object' ? error.code : null;
          if (!retryableCodes.has(code)) {
            throw error;
          }
          if (attempt === 9) {
            throw error;
          }
          // Exponential-ish backoff, capped.
          const delayMs = Math.min(500, 50 * (attempt + 1));
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }
      }
    }
    fs.renameSync(tempOutDir, outDir);
    if (process.env.NODE_ENV === 'development' && process.env.AGLIT_LOCAL_GUEST === '1') {
      const crypto = require('node:crypto');
      const sourceRoot = path.resolve(packageDir, '../..');
      const source = readDevelopmentSourceManifest();
      if (source.kind !== 'aglit-local-development-source-v1' || !/^[a-f0-9]{40}$/.test(source.baseCommit) ||
          !Array.isArray(source.files) || source.files.length > 10000) throw Error('Actual local development source required');
      const sourceHash = crypto.createHash('sha256');
      const windowsCustody=process.platform==='win32'?require('../../../scripts/deploy/customer-controller-windows-custody.cjs'):undefined;
      let snapshotSession,snapshotCount=0;
      try{for (const row of source.files) {
        if (typeof row.path !== 'string' || row.path.startsWith('/') || row.path.split('/').some(p => !p || p === '..' || p === '.git' || p === '.env'))
          throw Error('Public development source files required');
        const file=path.join(sourceRoot,row.path),stat=fs.lstatSync(file);
        let bytes;
        if(windowsCustody){
          const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.mode,s.nlink].join(':'),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
          try{
            if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<0||stat.size>128*1024**2||fs.realpathSync.native(file).toLowerCase()!==file.toLowerCase()||stamp(fs.fstatSync(fd))!==stamp(stat))throw Error('Canonical source compiler input required');
            bytes=fs.readFileSync(fd);
            if(!snapshotSession||snapshotCount>=4096){if(snapshotSession)await snapshotSession.close();snapshotSession=windowsCustody.createWindowsCompilerSnapshotSession({allowEmpty:true,maxFileBytes:128*1024**2});snapshotCount=0;}
            await snapshotSession.admit(file,bytes);snapshotCount++;
            if(stamp(fs.fstatSync(fd))!==stamp(stat)||stamp(fs.lstatSync(file))!==stamp(stat))throw Error('Development source changed during native verification');
          }finally{fs.closeSync(fd);}
        }else{
          bytes=fs.readFileSync(file);
          if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid()||stat.nlink!==1)throw Error('Owned development source required');
        }
        if(bytes.length!==row.bytes||crypto.createHash('sha256').update(bytes).digest('hex')!==row.sha256)throw Error('Development source changed during compilation');
        sourceHash.update(row.path + '\0'); sourceHash.update(bytes);
      }}finally{if(snapshotSession)await snapshotSession.close();}
      const files = ['customer-mac-guest-worker.js'].map(name => {
        const bytes = fs.readFileSync(path.join(outDir, name));
        return { path: 'electron/' + name, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
      });
      const receipt=Buffer.from(JSON.stringify({kind:'aglit-development-customer-worker-v1',source:source.baseCommit,sourceSha256:sourceHash.digest('hex'),files}));
      const receiptFile=path.join(path.dirname(outDir),'customer-development-worker.json');
      if(windowsCustody)windowsCustody.writePrivateWindowsFile(receiptFile,receipt);
      else fs.writeFileSync(receiptFile,receipt,{flag:'wx',mode:0o600});
    }

    // The SQLite worker runs in a separate worker_thread and therefore cannot be bundled into
    // main.js. Keep the dev/runtime copy synchronized on every Electron build; otherwise local
    // task recovery can execute a stale worker contract even while the TypeScript caller is fresh.
    const sqliteStorageWorkerOut = path.join(
      distDir,
      'desktop-app',
      'api',
      'src',
      'services',
      'core',
      'sqlite-storage-worker.cjs'
    );
    stageSqliteStorageWorker({ packageDir, outputDirectory: path.dirname(sqliteStorageWorkerOut),
      release: process.env.AGLIT_BUILD_RUNTIME_RELEASE === '1' });

    console.log(`[build-electron-main] Wrote bundled Electron files to ${outDir}`);
  } catch (error) {
    console.error('[build-electron-main] esbuild failed');
    console.error(error);
    if(process.env.AGLIT_DESKTOP_BUILD_WORKER==='1')throw error;
    process.exit(1);
  }
}

if (require.main === module) {
  build();
}

module.exports = { stageMainRuntimeResources, build };
