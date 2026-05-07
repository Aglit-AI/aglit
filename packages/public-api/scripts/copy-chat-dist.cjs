const {
  cpSync,
  rmSync,
  existsSync,
  statSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
} = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const repoRoot = path.resolve(__dirname, '../../..');
const desktopDist = path.resolve(__dirname, '../../desktop-app/dist');
const webAppPublicDir = path.resolve(__dirname, '../../web-app/public');
const targetDir = path.resolve(__dirname, '../chat-dist');
const generatedWorkspacesPath = path.resolve(
  __dirname,
  '../src/worker/generated-enterprise-workspaces.json'
);
const APP_HOST_DEFAULT_VANITY_SUBDOMAIN = 'aglit';
const enterpriseWorkspaceAssetsRoot = path.resolve(
  __dirname,
  '../../enterprise-workspace/dist/defaults/workspaces'
);
const publicApiCompanyAssetsRoot = path.resolve(__dirname, '../company-assets');
const standaloneWorkspaceRoots = {
  'aglit-workspace': path.resolve(__dirname, '../../aglit-workspace/dist/defaults'),
};
const shouldSkipBuild = process.env.AGLIT_SKIP_DESKTOP_CHAT_BUILD === '1';
const shouldForceBuild = process.env.AGLIT_FORCE_DESKTOP_CHAT_BUILD === '1';

function getFileMtime(filePath) {
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

const HTML_ENTRY_CANDIDATES = ['index.html', 'chat.html'];
const REMOTE_ACCESS_SHELL_PREFIX = '/remote-access';
function resolveExistingHtmlEntry(baseDir) {
  for (const filename of HTML_ENTRY_CANDIDATES) {
    const candidate = path.join(baseDir, filename);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}
const desktopDistIndex = resolveExistingHtmlEntry(desktopDist);
const publicDistIndex = resolveExistingHtmlEntry(targetDir);
function readFileSafe(filePath) {
  try {
    return readFileSync(filePath);
  } catch {
    return null;
  }
}

function hasUsableDesktopBundle() {
  return Boolean(desktopDistIndex);
}

function bundlesMatch() {
  const desktopIndex = readFileSafe(desktopDistIndex);
  const publicIndex = readFileSafe(publicDistIndex);
  if (!desktopIndex || !publicIndex) {
    return false;
  }
  return Buffer.compare(desktopIndex, publicIndex) === 0;
}

const shouldBuildDesktopBundle =
  !shouldSkipBuild &&
  (shouldForceBuild || !hasUsableDesktopBundle());

if (shouldBuildDesktopBundle) {
  console.log('[copy-chat-dist] Building desktop chat bundle...');
  const buildResult = spawnSync('pnpm', ['--filter', '@aglit-ai/desktop-app', 'run', 'build:ui'], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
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
} else if (shouldSkipBuild) {
  console.log('[copy-chat-dist] Skipping desktop chat build (AGLIT_SKIP_DESKTOP_CHAT_BUILD=1)');
  if (!existsSync(desktopDist) && publicDistIndex) {
    console.log('[copy-chat-dist] Reusing existing chat-dist bundle');
  }
} else if (hasUsableDesktopBundle()) {
  if (bundlesMatch()) {
    console.log('[copy-chat-dist] Using existing desktop bundle (already synced)');
  } else {
    console.log('[copy-chat-dist] Using existing desktop bundle');
  }
} else {
  console.error('[copy-chat-dist] Desktop dist not found at', desktopDist);
  console.error('[copy-chat-dist] Run the desktop UI build first or set AGLIT_FORCE_DESKTOP_CHAT_BUILD=1');
  process.exit(1);
}

const reuseExistingChatDist = shouldSkipBuild && !existsSync(desktopDist) && publicDistIndex;

if (!reuseExistingChatDist && !existsSync(desktopDist)) {
  console.error('[copy-chat-dist] Desktop dist not found at', desktopDist);
  process.exit(1);
}

if (!reuseExistingChatDist) {
  rmSync(targetDir, { recursive: true, force: true });
  cpSync(desktopDist, targetDir, { recursive: true });
  if (desktopDistIndex && path.basename(desktopDistIndex) !== 'index.html') {
    cpSync(desktopDistIndex, path.join(targetDir, 'index.html'));
  }
}

const rewriteRootServedRemoteShellEntries = () => {
  for (const htmlEntry of HTML_ENTRY_CANDIDATES) {
    const htmlPath = path.join(targetDir, htmlEntry);
    if (!existsSync(htmlPath)) {
      continue;
    }
    const originalHtml = readFileSync(htmlPath, 'utf8');
    const rewrittenHtml = originalHtml
      .replace(/(["'])\.\/assets\//g, `$1${REMOTE_ACCESS_SHELL_PREFIX}/assets/`)
      .replace(/(["'])\.\/favicon\.png/g, '$1/favicon.png');
    if (rewrittenHtml !== originalHtml) {
      writeFileSync(htmlPath, rewrittenHtml, 'utf8');
    }
  }
};

rewriteRootServedRemoteShellEntries();

const oauthCallbackBridgeSrc = path.join(webAppPublicDir, 'oauth-callback-bridge.js');
if (existsSync(oauthCallbackBridgeSrc)) {
  cpSync(oauthCallbackBridgeSrc, path.join(targetDir, 'oauth-callback-bridge.js'));
}
const startupBootstrapSrc = path.join(webAppPublicDir, 'startup-bootstrap.js');
if (existsSync(startupBootstrapSrc)) {
  cpSync(startupBootstrapSrc, path.join(targetDir, 'startup-bootstrap.js'));
}

const generatedWorkspaces = require(generatedWorkspacesPath);
const appHostDefaultWorkspaceId =
  (generatedWorkspaces.workspaces || []).find(
    workspace =>
      Array.isArray(workspace.vanitySubdomains) &&
      workspace.vanitySubdomains.includes(APP_HOST_DEFAULT_VANITY_SUBDOMAIN)
  )?.workspaceId ?? null;

const injectAppHostWorkspaceRedirect = () => {
  if (!appHostDefaultWorkspaceId) {
    return;
  }
  for (const htmlEntry of HTML_ENTRY_CANDIDATES) {
    const htmlPath = path.join(targetDir, htmlEntry);
    if (!existsSync(htmlPath)) {
      continue;
    }
    const originalHtml = readFileSync(htmlPath, 'utf8');
    const redirectScript = `
    <script>
      (function() {
        try {
          var hostname = (window.location.hostname || '').trim().toLowerCase();
          var pathname = window.location.pathname || '/';
          if (hostname !== 'app.aglit.ai' || (pathname !== '/' && pathname !== '')) {
            return;
          }
          var nextUrl = new URL('/remote-access/workspaces', window.location.origin);
          nextUrl.searchParams.set('workspaceId', '${appHostDefaultWorkspaceId}');
          nextUrl.searchParams.set('surface', 'chat');
          nextUrl.searchParams.set('mode', 'chat');
          window.location.replace(nextUrl.toString());
        } catch {}
      })();
    </script>`;
    let rewrittenHtml = originalHtml;
    if (rewrittenHtml.includes('</head>')) {
      rewrittenHtml = rewrittenHtml.replace('</head>', `${redirectScript}\n  </head>`);
    } else {
      rewrittenHtml = `${redirectScript}\n${rewrittenHtml}`;
    }
    if (rewrittenHtml !== originalHtml) {
      writeFileSync(htmlPath, rewrittenHtml, 'utf8');
    }
  }
};

injectAppHostWorkspaceRedirect();
rmSync(path.join(targetDir, 'company-assets'), { recursive: true, force: true });
const staticCompanyAssetsDir = path.join(targetDir, 'assets', 'company-assets');
rmSync(staticCompanyAssetsDir, { recursive: true, force: true });
mkdirSync(staticCompanyAssetsDir, { recursive: true });

const copyWorkspaceCompanyAssets = (workspaceEntry, assetSourceDir) => {
  if (
    !workspaceEntry ||
    !Array.isArray(workspaceEntry.vanitySubdomains) ||
    workspaceEntry.vanitySubdomains.length === 0 ||
    !existsSync(assetSourceDir)
  ) {
    return;
  }
  const destinationDir = path.join(staticCompanyAssetsDir, workspaceEntry.vanitySubdomains[0]);
  mkdirSync(destinationDir, { recursive: true });
  for (const entry of readdirSync(assetSourceDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.startsWith('company-logo.')) {
      continue;
    }
    cpSync(path.join(assetSourceDir, entry.name), path.join(destinationDir, entry.name));
  }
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
  if (workspaceKey) {
    copyWorkspaceCompanyAssets(
      workspaceEntry,
      path.join(enterpriseWorkspaceAssetsRoot, workspaceKey, 'assets')
    );
  }
  if (workspaceSlug) {
    copyWorkspaceCompanyAssets(
      workspaceEntry,
      path.resolve(__dirname, '../../enterprise-workspace/dist/defaults/assets', workspaceSlug)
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
      cpSync(path.join(sourceDir, assetEntry.name), path.join(destinationDir, assetEntry.name));
    }
  }
}

console.log('[copy-chat-dist] Synced chat bundle to', targetDir);
