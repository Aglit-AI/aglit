const {
  cpSync,
  copyFileSync,
  constants,
  rmSync,
  existsSync,
  statSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  utimesSync,
} = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const {
  rewriteRootServedRemoteAccessHtml,
} = require('./remote-access-html-rewrite.cjs');
const { prepareSiteAssets } = require('./prepare-site-assets.cjs');

const args = new Set(process.argv.slice(2));
const repoRoot = path.resolve(__dirname, '../../..');
const defaultDesktopDist = path.resolve(
  __dirname,
  args.has('--dev') ? '../../desktop-app/dist-dev' : '../../desktop-app/dist'
);
let desktopDist = process.env.AGLIT_REMOTE_ACCESS_SOURCE_DIST_DIR?.trim()
  ? path.resolve(process.env.AGLIT_REMOTE_ACCESS_SOURCE_DIST_DIR.trim())
  : defaultDesktopDist;
let isolatedDesktopBuildDir = null;
const webAppPublicDir = path.resolve(__dirname, '../../web-app/public');
const targetDirName =
  (args.has('--dev')
    ? 'remote-access-dev-dist'
    : process.env.AGLIT_REMOTE_ACCESS_DIST_DIR?.trim()) || 'remote-access-dist';
const targetDir = path.resolve(__dirname, '..', targetDirName);
const stagingDir = path.resolve(__dirname, '..', `${targetDirName}.__staging__`);
const backupDir = path.resolve(__dirname, '..', `${targetDirName}.__backup__`);
const generatedWorkspacesPath = path.resolve(
  __dirname,
  '../../pipeline-app/data/generated-enterprise-workspaces.json'
);
const enterpriseWorkspaceAssetsRoot = path.resolve(
  __dirname,
  '../../pipeline-app/workspaces/enterprise/dist/defaults/workspaces'
);
const publicApiCompanyAssetsRoot = path.resolve(__dirname, '../company-assets');
const standaloneWorkspaceRoots = {
  'aglit-workspace': path.resolve(__dirname, '../../pipeline-app/workspaces/aglit/dist/defaults'),
};

const removeDirectoryWithRetry = targetPath => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(targetPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      return;
    } catch (error) {
      if (attempt === 4 || !['ENOTEMPTY', 'EBUSY', 'EPERM'].includes(error?.code)) {
        throw error;
      }
    }
  }
};
const cleanupIsolatedDesktopBuild = () => {
  if (!isolatedDesktopBuildDir) {
    return;
  }
  removeDirectoryWithRetry(isolatedDesktopBuildDir);
  isolatedDesktopBuildDir = null;
};
process.once('exit', cleanupIsolatedDesktopBuild);
const shouldSkipBuild = process.env.AGLIT_SKIP_DESKTOP_CHAT_BUILD === '1';
const shouldForceBuild = process.env.AGLIT_FORCE_DESKTOP_CHAT_BUILD === '1';
const shouldForceProductionBuild = process.env.AGLIT_ALWAYS_BUILD_DESKTOP_CHAT === '1';
const retainedAssetMaxAgeMs = parsePositiveInt(
  process.env.AGLIT_REMOTE_ACCESS_ASSET_RETENTION_HOURS,
  72
) * 60 * 60 * 1000;
const retainedAssetMaxBytes =
  parsePositiveInt(process.env.AGLIT_REMOTE_ACCESS_ASSET_RETENTION_MB, 64) * 1024 * 1024;
const retainedAssetMaxFiles = parsePositiveInt(
  process.env.AGLIT_REMOTE_ACCESS_ASSET_RETENTION_FILES,
  600
);

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function ensureMinimumOldSpace(nodeOptions, minimumMb) {
  let configuredMb = 0;
  const withoutOldSpace = String(nodeOptions ?? '')
    .replace(
      /(^|\s)--max[-_]old[-_]space[-_]size(?:=(\d+)|\s+(\d+))(?=\s|$)/gi,
      (_match, prefix, equalsValue, spacedValue) => {
        configuredMb = Math.max(
          configuredMb,
          Number.parseInt(equalsValue || spacedValue || '0', 10) || 0
        );
        return prefix;
      }
    )
    .trim()
    .replace(/\s+/g, ' ');
  const oldSpaceMb = Math.max(minimumMb, configuredMb);
  return `${withoutOldSpace}${withoutOldSpace ? ' ' : ''}--max-old-space-size=${oldSpaceMb}`;
}

function getFileMtime(filePath) {
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

const HTML_ENTRY_CANDIDATES = ['index.html'];
const REMOTE_ACCESS_PAGE_PREFIX = '/remote-access';
const listRootHtmlEntries = outputDir =>
  readdirSync(outputDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.html'))
    .map(entry => entry.name);
const listRootServedHtmlEntries = outputDir =>
  listRootHtmlEntries(outputDir).filter(entry => entry !== 'chat.html');
function resolveExistingHtmlEntry(baseDir) {
  for (const filename of HTML_ENTRY_CANDIDATES) {
    const candidate = path.join(baseDir, filename);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}
const getDesktopDistIndex = () => resolveExistingHtmlEntry(desktopDist);
const getPublicDistIndex = () => resolveExistingHtmlEntry(targetDir);
function readFileSafe(filePath) {
  try {
    return readFileSync(filePath);
  } catch {
    return null;
  }
}

function collectRemoteAccessAssetRefs(html) {
  const refs = new Set();
  const addAssetRef = rawRef => {
    const cleanRef = rawRef.split(/[?#]/, 1)[0];
    const relativeMatch = cleanRef.match(/^\.\/(assets\/.*)$/);
    const remoteAccessMatch = cleanRef.match(/^\/remote-access\/(assets\/.*)$/);
    const deviceMatch = cleanRef.match(/^\/devices\/(assets\/.*)$/);
    const normalizedRef = relativeMatch?.[1] || remoteAccessMatch?.[1] || deviceMatch?.[1];
    if (normalizedRef) {
      refs.add(normalizedRef);
    }
  };
  const attributePattern = /\b(?:src|href)=["']([^"']+)["']/g;
  let match;
  while ((match = attributePattern.exec(html))) {
    addAssetRef(match[1]);
  }
  const assetBaseTemplatePattern = /\$\{assetBase\}([A-Za-z0-9_.-]+)/g;
  while ((match = assetBaseTemplatePattern.exec(html))) {
    refs.add(`assets/${match[1]}`);
  }
  return refs;
}

function validateRemoteAccessAssetRefs(outputDir, quiet = false) {
  const missing = [];
  for (const htmlEntry of listRootHtmlEntries(outputDir)) {
    const htmlPath = path.join(outputDir, htmlEntry);
    if (!existsSync(htmlPath)) {
      continue;
    }
    const html = readFileSync(htmlPath, 'utf8');
    for (const assetRef of collectRemoteAccessAssetRefs(html)) {
      if (!existsSync(path.join(outputDir, assetRef))) {
        missing.push(`${htmlEntry} -> ${REMOTE_ACCESS_PAGE_PREFIX}/${assetRef}`);
      }
    }
  }
  if (missing.length > 0) {
    if (quiet) return false;
    console.error('[copy-chat-dist] Remote access HTML references missing assets:');
    for (const ref of missing.slice(0, 25)) {
      console.error(`  - ${ref}`);
    }
    if (missing.length > 25) {
      console.error(`  ... ${missing.length - 25} more`);
    }
    process.exit(1);
  }
  return true;
}

function hasUsableDesktopBundle() {
  return Boolean(getDesktopDistIndex());
}

function getNewestMtime(rootPath) {
  if (!existsSync(rootPath)) {
    return 0;
  }
  const stat = statSync(rootPath);
  if (!stat.isDirectory()) {
    return stat.mtimeMs;
  }
  let newest = stat.mtimeMs;
  for (const entry of readdirSync(rootPath, { withFileTypes: true })) {
    if (
      entry.name === 'node_modules' ||
      entry.name === 'dist' ||
      entry.name === 'dist-dev' ||
      entry.name === 'dist-electron' ||
      entry.name === '.vite'
    ) {
      continue;
    }
    newest = Math.max(newest, getNewestMtime(path.join(rootPath, entry.name)));
  }
  return newest;
}

function isBundleStale(bundleIndexPath) {
  if (!bundleIndexPath) {
    return true;
  }
  const bundleMtime = getFileMtime(bundleIndexPath);
  const trackedInputs = [
    path.resolve(__dirname, '../../desktop-app/src'),
    path.resolve(__dirname, '../../desktop-app/public'),
    path.resolve(__dirname, '../../desktop-app/index.html'),
    path.resolve(__dirname, '../../desktop-app/vite.config.ts'),
    path.resolve(__dirname, '../../desktop-app/package.json'),
    path.resolve(__dirname, '../../desktop-app/tsconfig.json'),
  ];
  return trackedInputs.some(inputPath => getNewestMtime(inputPath) > bundleMtime);
}

function isDesktopBundleStale() {
  return isBundleStale(getDesktopDistIndex());
}

function bundlesMatch() {
  const desktopIndexPath = getDesktopDistIndex();
  const publicIndexPath = getPublicDistIndex();
  const desktopIndex = readFileSafe(desktopIndexPath);
  const publicIndex = readFileSafe(publicIndexPath);
  if (!desktopIndex || !publicIndex) {
    return false;
  }
  return Buffer.compare(desktopIndex, publicIndex) === 0;
}

function shouldCopyDesktopDistEntry(sourcePath) {
  const relativePath = path.relative(desktopDist, sourcePath);
  if (!relativePath) {
    return true;
  }
  const parts = relativePath.split(path.sep).filter(Boolean);
  if (
    parts[0] === 'remote-access' ||
    parts[0] === 'remote-access-dev-dist' ||
    parts[0] === targetDirName ||
    parts.some(part => part.startsWith('.company-assets-staging-'))
  ) {
    return false;
  }
  return true;
}

function copyDirectoryFiltered(sourceDir, destinationDir, options = {}) {
  if (!shouldCopyDesktopDistEntry(sourceDir)) {
    return;
  }
  const relativePath = path.relative(desktopDist, sourceDir);
  if (options.skipTopLevelAssets && relativePath.split(path.sep)[0] === 'assets') {
    return;
  }
  mkdirSync(destinationDir, { recursive: true });
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    const sourcePath = path.join(sourceDir, entry.name);
    if (!shouldCopyDesktopDistEntry(sourcePath)) {
      continue;
    }
    const destinationPath = path.join(destinationDir, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryFiltered(sourcePath, destinationPath, options);
      continue;
    }
    copyFileSync(sourcePath, destinationPath, constants.COPYFILE_FICLONE);
  }
}

const isVersionedBuildAsset = filename => {
  const extensionIndex = filename.lastIndexOf('.');
  return (
    extensionIndex > 0 &&
    /^[A-Za-z0-9_-]{8,}$/.test(filename.slice(0, extensionIndex)) &&
    /^(?:css|js|map|wasm|woff2?|ttf|otf|png|jpe?g|webp|svg)$/i.test(
      filename.slice(extensionIndex + 1)
    )
  );
};

function retainRecentVersionedAssets(previousOutputDir, nextOutputDir) {
  const previousAssetsDir = path.join(previousOutputDir, 'assets');
  const nextAssetsDir = path.join(nextOutputDir, 'assets');
  if (!existsSync(previousAssetsDir) || !existsSync(nextAssetsDir)) {
    return;
  }

  const cutoff = Date.now() - retainedAssetMaxAgeMs;
  const candidates = readdirSync(previousAssetsDir, { withFileTypes: true })
    .filter(entry => entry.isFile() && isVersionedBuildAsset(entry.name))
    .map(entry => {
      const sourcePath = path.join(previousAssetsDir, entry.name);
      const stat = statSync(sourcePath);
      return {
        name: entry.name,
        sourcePath,
        atime: stat.atime,
        mtime: stat.mtime,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      };
    })
    .filter(entry => entry.mtimeMs >= cutoff)
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  let retainedBytes = 0;
  let retainedCount = 0;
  for (const entry of candidates) {
    if (retainedCount >= retainedAssetMaxFiles) {
      break;
    }
    const destinationPath = path.join(nextAssetsDir, entry.name);
    if (existsSync(destinationPath)) {
      continue;
    }
    if (retainedBytes + entry.size > retainedAssetMaxBytes) {
      continue;
    }
    copyFileSync(entry.sourcePath, destinationPath, constants.COPYFILE_FICLONE);
    utimesSync(destinationPath, entry.atime, entry.mtime);
    retainedBytes += entry.size;
    retainedCount += 1;
  }

  if (retainedCount > 0) {
    console.log(
      `[copy-chat-dist] Retained ${retainedCount} prior hashed assets (${Math.ceil(
        retainedBytes / 1024 / 1024
      )} MB) for cached clients`
    );
  }
}

const publicBundleIsFresh =
  !args.has('--dev') && Boolean(getPublicDistIndex()) &&
  validateRemoteAccessAssetRefs(targetDir, true) && !isBundleStale(getPublicDistIndex());
// Production uses Nx source hashes (including shared UI inputs), never mtime freshness.
// The persistent Nx cache restores unchanged output without recompiling.
const shouldBuildDesktopBundle =
  !shouldSkipBuild &&
  (!args.has('--dev') || shouldForceBuild ||
    shouldForceProductionBuild ||
    (!publicBundleIsFresh && (!hasUsableDesktopBundle() || isDesktopBundleStale())));

if (shouldBuildDesktopBundle) {
  const buildScript = args.has('--dev') ? 'build:ui:dev' : 'build:ui';
  console.log(`[copy-chat-dist] Building desktop chat bundle (${buildScript})...`);
  if (!args.has('--dev')) {
    isolatedDesktopBuildDir = mkdtempSync(
      path.join(os.tmpdir(), 'aglit-remote-access-desktop-')
    );
    desktopDist = isolatedDesktopBuildDir;
    console.log(
      `[copy-chat-dist] Isolating production desktop output from live dev watchers: ${desktopDist}`
    );
  }
  const minimumOldSpaceMb = parsePositiveInt(
    process.env.AGLIT_REMOTE_CHAT_BUILD_MAX_OLD_SPACE_MB,
    3072
  );
  const buildEnv = {
    ...process.env,
    // The outer managed rollout intentionally uses a small heap. The Vite chat build has a
    // higher measured floor, so inherit unrelated Node flags while raising any lower heap cap.
    NODE_OPTIONS: ensureMinimumOldSpace(process.env.NODE_OPTIONS, minimumOldSpaceMb),
    ...(isolatedDesktopBuildDir
      ? {
          AGLIT_VITE_BUILD_OUT_DIR: 'dist-remote-access',
          // Browser remote access only serves index.html. Electron's overlay entry points are
          // built by the normal desktop/package workflow and needlessly enlarge this deploy's
          // Rollup graph and peak memory when included here.
          AGLIT_VITE_MAIN_ENTRY_ONLY: '1',
        }
      : {}),
  };
  const buildCommand = process.platform === 'win32' ? 'pnpm' : 'nice';
  const commandArgs = args.has('--dev')
    ? ['--filter', '@aglit-ai/desktop-app', 'run', buildScript]
    : ['exec', 'nx', 'run', '@aglit-ai/desktop-app:build-remote-ui', '--outputStyle=static'];
  const buildArgs = process.platform === 'win32' ? commandArgs
    : ['-n', String(parsePositiveInt(process.env.AGLIT_REMOTE_CHAT_BUILD_NICE, 10)), 'pnpm', ...commandArgs];
  const buildResult = spawnSync(buildCommand, buildArgs, {
    cwd: repoRoot,
    stdio: 'inherit',
    env: buildEnv,
    shell: process.platform === 'win32',
  });

  if (buildResult.error) {
    console.error('[copy-chat-dist] Failed to start desktop chat build:', buildResult.error.message);
    process.exit(1);
  }

  if (buildResult.signal) {
    console.error('[copy-chat-dist] Desktop chat build terminated by signal:', buildResult.signal);
    process.exit(1);
  }

  if (buildResult.status !== 0) {
    console.error('[copy-chat-dist] Desktop chat build failed with exit code', buildResult.status);
    process.exit(buildResult.status ?? 1);
  }
  if (isolatedDesktopBuildDir) {
    cpSync(path.join(repoRoot, 'packages/desktop-app/dist-remote-access'), isolatedDesktopBuildDir,
      { recursive: true, mode: constants.COPYFILE_FICLONE });
  }
} else if (shouldSkipBuild) {
  console.log('[copy-chat-dist] Skipping desktop chat build (AGLIT_SKIP_DESKTOP_CHAT_BUILD=1)');
  if (getPublicDistIndex()) {
    console.log('[copy-chat-dist] Reusing existing remote access bundle');
  }
} else if (publicBundleIsFresh) {
  console.log('[copy-chat-dist] Reusing current remote access bundle (UI sources unchanged)');
} else if (hasUsableDesktopBundle()) {
  if (bundlesMatch()) {
    console.log('[copy-chat-dist] Using existing desktop bundle (already synced)');
  } else {
    console.log('[copy-chat-dist] Using existing fresh desktop bundle');
  }
} else {
  console.error('[copy-chat-dist] Desktop dist not found at', desktopDist);
  console.error('[copy-chat-dist] Run the desktop UI build first or set AGLIT_FORCE_DESKTOP_CHAT_BUILD=1');
  process.exit(1);
}

const reuseExistingChatDist =
  !shouldBuildDesktopBundle &&
  !process.env.AGLIT_REMOTE_ACCESS_SOURCE_DIST_DIR?.trim() &&
  Boolean(getPublicDistIndex()) && (shouldSkipBuild || publicBundleIsFresh);

if (!reuseExistingChatDist && !existsSync(desktopDist)) {
  console.error('[copy-chat-dist] Desktop dist not found at', desktopDist);
  process.exit(1);
}

if (!reuseExistingChatDist) {
  removeDirectoryWithRetry(stagingDir);
  removeDirectoryWithRetry(backupDir);
  // Assets are copied once below. Copying them here and then deleting/re-copying the directory
  // doubled the largest part of every public deploy and amplified memory-pressure page-ins.
  copyDirectoryFiltered(desktopDist, stagingDir, { skipTopLevelAssets: true });
  const currentDesktopDistIndex = getDesktopDistIndex();
  if (currentDesktopDistIndex && path.basename(currentDesktopDistIndex) !== 'index.html') {
    cpSync(currentDesktopDistIndex, path.join(stagingDir, 'index.html'));
  }
  const desktopAssetsDir = path.join(desktopDist, 'assets');
  if (existsSync(desktopAssetsDir)) {
    const stagingAssetsDir = path.join(stagingDir, 'assets');
    rmSync(stagingAssetsDir, { recursive: true, force: true });
    copyDirectoryFiltered(desktopAssetsDir, stagingAssetsDir);
  }
}

const activeOutputDir = reuseExistingChatDist ? targetDir : stagingDir;
// Always prepare the current trusted browser shell, including reused chat bundles.
prepareSiteAssets(activeOutputDir);
// Directly served public assets retain the Worker's response security headers.
copyFileSync(path.join(__dirname, '../static-asset-headers'), path.join(activeOutputDir, '_headers'));
copyFileSync(path.join(__dirname, '../static-asset-redirects'), path.join(activeOutputDir, '_redirects'));

const rewriteRootServedRemoteAccessPageEntries = outputDir => {
  for (const htmlEntry of listRootServedHtmlEntries(outputDir)) {
    const htmlPath = path.join(outputDir, htmlEntry);
    if (!existsSync(htmlPath)) {
      continue;
    }
    const originalHtml = readFileSync(htmlPath, 'utf8');
    // Vite's relative base is required for versioned chunks, but it also rewrites singleton
    // public assets to route-relative URLs. On a concrete /devices/.../workspaces/... route that
    // turns logo-icon.png into a protected scoped request before auth bootstrap. Keep chunks
    // relative while pinning root-served branding assets to the metadata-free public origin.
    const rewrittenHtml = rewriteRootServedRemoteAccessHtml(originalHtml);
    if (rewrittenHtml !== originalHtml) {
      writeFileSync(htmlPath, rewrittenHtml, 'utf8');
    }
  }
};

const rewriteBundledRemoteAccessAssetRefs = outputDir => {
  const assetsDir = path.join(outputDir, 'assets');
  if (!existsSync(assetsDir)) {
    return;
  }
  const existingAssets = new Set(
    readdirSync(assetsDir, { withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => entry.name)
  );
  for (const entry of readdirSync(assetsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:css|js)$/.test(entry.name)) {
      continue;
    }
    const assetPath = path.join(assetsDir, entry.name);
    const original = readFileSync(assetPath, 'utf8');
    const rewritten = original.replace(
      /\/assets\/([A-Za-z0-9_.-]+)/g,
      (match, filename, offset, source) => {
        if (
          source.slice(Math.max(0, offset - REMOTE_ACCESS_PAGE_PREFIX.length), offset) ===
            REMOTE_ACCESS_PAGE_PREFIX ||
          !existingAssets.has(filename)
        ) {
          return match;
        }
        return `${REMOTE_ACCESS_PAGE_PREFIX}/assets/${filename}`;
      }
    );
    if (rewritten !== original) {
      writeFileSync(assetPath, rewritten, 'utf8');
    }
  }
};

const syncChatBootstrapAssetRefs = outputDir => {
  const indexPath = path.join(outputDir, 'index.html');
  const chatPath = path.join(outputDir, 'chat.html');
  if (!existsSync(indexPath) || !existsSync(chatPath)) {
    return;
  }

  const indexHtml = readFileSync(indexPath, 'utf8');
  const entryMatch = indexHtml.match(
    /<script\b(?=[^>]*\btype=["']module["'])[^>]*\bsrc=["'](?:\.\/|\/(?:remote-access|devices)\/)assets\/([^"']+\.js)["'][^>]*>/
  );
  const stylesheetMatches = [
    ...indexHtml.matchAll(
      /<link\b(?=[^>]*\brel=["']stylesheet["'])[^>]*\bhref=["'](?:\.\/|\/(?:remote-access|devices)\/)assets\/([^"']+\.css)["'][^>]*>/g
    ),
  ];
  if (!entryMatch || stylesheetMatches.length === 0) {
    console.error('[copy-chat-dist] Could not resolve current chat entry assets from index.html');
    process.exit(1);
  }

  const stylesheetLinks = stylesheetMatches
    .map(match => `    <link rel="stylesheet" href="./assets/${match[1]}" />`)
    .join('\n');
  const originalChatHtml = readFileSync(chatPath, 'utf8');
  const rewrittenChatHtml = originalChatHtml
    .replace(
      /(?:\s*<link\b(?=[^>]*\brel=["']stylesheet["'])[^>]*>)+/,
      `\n${stylesheetLinks}`
    )
    .replace(/\$\{assetBase\}[A-Za-z0-9_.-]+\.js/g, `\${assetBase}${entryMatch[1]}`);
  if (rewrittenChatHtml === originalChatHtml) {
    const hasCurrentEntry = originalChatHtml.includes(`\${assetBase}${entryMatch[1]}`);
    const hasCurrentStylesheets = stylesheetMatches.every(match =>
      originalChatHtml.includes(`./assets/${match[1]}`)
    );
    if (!hasCurrentEntry || !hasCurrentStylesheets) {
      console.error('[copy-chat-dist] Chat bootstrap asset references were not updated');
      process.exit(1);
    }
    console.log('[copy-chat-dist] Chat bootstrap asset references are already current');
    return;
  }
  writeFileSync(chatPath, rewrittenChatHtml, 'utf8');
};

syncChatBootstrapAssetRefs(activeOutputDir);
rewriteRootServedRemoteAccessPageEntries(activeOutputDir);
rewriteBundledRemoteAccessAssetRefs(activeOutputDir);
// Retained bundles were already rewritten when they were first deployed. Add them only after
// rewriting the new bundle so a deploy never re-reads and regex-processes hundreds of megabytes
// of historical JS/CSS solely for cached clients.
if (!reuseExistingChatDist) {
  retainRecentVersionedAssets(targetDir, stagingDir);
}
validateRemoteAccessAssetRefs(activeOutputDir);

const oauthCallbackBridgeSrc = path.join(webAppPublicDir, 'oauth-callback-bridge.js');
if (existsSync(oauthCallbackBridgeSrc)) {
  cpSync(oauthCallbackBridgeSrc, path.join(activeOutputDir, 'oauth-callback-bridge.js'));
}
const startupBootstrapSrc = path.join(webAppPublicDir, 'startup-bootstrap.js');
if (existsSync(startupBootstrapSrc)) {
  cpSync(startupBootstrapSrc, path.join(activeOutputDir, 'startup-bootstrap.js'));
}

const generatedWorkspaces = require(generatedWorkspacesPath);
rmSync(path.join(activeOutputDir, 'company-assets'), { recursive: true, force: true });
const staticCompanyAssetsDir = path.join(activeOutputDir, 'assets', 'company-assets');
rmSync(staticCompanyAssetsDir, { recursive: true, force: true });
mkdirSync(staticCompanyAssetsDir, { recursive: true });

const copyWorkspaceCompanyAssets = (workspaceEntry, assetSourceDir) => {
  if (
    !workspaceEntry ||
    !Array.isArray(workspaceEntry.vanitySubdomains) ||
    workspaceEntry.vanitySubdomains.length === 0 ||
    !existsSync(assetSourceDir)
  ) {
    return false;
  }
  const destinationDir = path.join(staticCompanyAssetsDir, workspaceEntry.vanitySubdomains[0]);
  mkdirSync(destinationDir, { recursive: true });
  let copied = false;
  for (const entry of readdirSync(assetSourceDir, { withFileTypes: true })) {
    if (!entry.isFile()) {
      continue;
    }
    cpSync(path.join(assetSourceDir, entry.name), path.join(destinationDir, entry.name), {
      force: true,
    });
    copied = true;
  }
  return copied;
};

for (const workspaceEntry of generatedWorkspaces.workspaces || []) {
  const workspaceKey =
    typeof workspaceEntry.workspaceKey === 'string' ? workspaceEntry.workspaceKey.trim() : '';
  const workspaceSlug =
    typeof workspaceEntry.slug === 'string' ? workspaceEntry.slug.trim() : '';
  if (workspaceKey && standaloneWorkspaceRoots[workspaceKey]) {
    copyWorkspaceCompanyAssets(
      workspaceEntry,
      path.join(standaloneWorkspaceRoots[workspaceKey], 'assets')
    );
    continue;
  }
  const copiedFromKey = workspaceKey
    ? copyWorkspaceCompanyAssets(
        workspaceEntry,
        path.join(enterpriseWorkspaceAssetsRoot, workspaceKey, 'assets')
      )
    : false;
  if (workspaceSlug && !copiedFromKey) {
    copyWorkspaceCompanyAssets(
      workspaceEntry,
      path.resolve(__dirname, '../../pipeline-app/workspaces/enterprise/dist/defaults/assets', workspaceSlug)
    );
  }
}

if (existsSync(publicApiCompanyAssetsRoot)) {
  for (const entry of readdirSync(publicApiCompanyAssetsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const sourceDir = path.join(publicApiCompanyAssetsRoot, entry.name);
    const destinationDir = path.join(staticCompanyAssetsDir, entry.name);
    mkdirSync(destinationDir, { recursive: true });
    for (const assetEntry of readdirSync(sourceDir, { withFileTypes: true })) {
      if (!assetEntry.isFile() || !assetEntry.name.startsWith('company-logo.')) {
        continue;
      }
      cpSync(path.join(sourceDir, assetEntry.name), path.join(destinationDir, assetEntry.name), {
        force: true,
      });
    }
  }
}

if (!reuseExistingChatDist) {
  rmSync(backupDir, { recursive: true, force: true });
  if (existsSync(targetDir)) {
    renameSync(targetDir, backupDir);
  }
  renameSync(stagingDir, targetDir);
  rmSync(backupDir, { recursive: true, force: true });
}

console.log('[copy-chat-dist] Synced remote access bundle to', targetDir);
cleanupIsolatedDesktopBuild();
