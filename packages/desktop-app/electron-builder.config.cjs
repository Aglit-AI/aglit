const path = require('path');
const baseConfig = require('./package.json').build || {};
const { collectProviderRuntimeDependencyClosure } = require('./scripts/utils/provider-runtime-deps');

const config = {
  ...baseConfig,
  win: {
    ...(baseConfig.win || {}),
  },
};

const rootNodeModulesPath = path.resolve(__dirname, '..', '..', 'node_modules');
try {
  const providerClosure = collectProviderRuntimeDependencyClosure({
    nodeModulesRoot: rootNodeModulesPath,
  });
  if (providerClosure.missing.length > 0) {
    console.warn(
      `[electron-builder] Provider dependency closure has missing packages: ${providerClosure.missing.join(', ')}`
    );
  }

  const providerUnpackPatterns = providerClosure.packages.map(
    packageName => `node_modules/${packageName}/**`
  );

  if (!Array.isArray(config.asarUnpack)) {
    config.asarUnpack = [];
  }

  for (const pattern of providerUnpackPatterns) {
    if (!config.asarUnpack.includes(pattern)) {
      config.asarUnpack.push(pattern);
    }
  }

  console.log(
    `[electron-builder] Added ${providerUnpackPatterns.length} provider runtime packages to asarUnpack`
  );
} catch (error) {
  console.warn(
    `[electron-builder] Failed to calculate provider runtime dependency closure: ${error.message}`
  );
}

if (Array.isArray(config.asarUnpack)) {
  const browserRuntimeUnpackPatterns = [
    'node_modules/playwright/**',
    'node_modules/playwright-core/**',
    'node_modules/playwright-extra/**',
  ];
  for (const pattern of browserRuntimeUnpackPatterns) {
    if (!config.asarUnpack.includes(pattern)) {
      config.asarUnpack.push(pattern);
    }
  }

  if (!config.asarUnpack.includes('dist-electron/desktop-app/native/**')) {
    config.asarUnpack = [...config.asarUnpack, 'dist-electron/desktop-app/native/**'];
  }
}

if (Array.isArray(config.files) && process.platform === 'win32') {
  const winRuntimeExclusionPatterns = new Set([
    '!node_modules/**/vendor/*-win32-*/**',
    '!node_modules/**/vendor/*-pc-windows-*/**',
    '!node_modules/**/vendor/ripgrep/*-win32/**',
    '!node_modules/**/prebuilds/win32-*/**',
    '!node_modules/**/onnxruntime-node/bin/napi-v3/win32/**',
  ]);
  config.files = config.files.filter(pattern => !winRuntimeExclusionPatterns.has(pattern));
  console.log(
    `[electron-builder] Windows build: removed ${winRuntimeExclusionPatterns.size} win-specific exclusion patterns`
  );
}

const releaseDirOverride = (process.env.AGLIT_RELEASE_DIR || '').trim();
if (releaseDirOverride) {
  const resolved = path.isAbsolute(releaseDirOverride)
    ? releaseDirOverride
    : path.resolve(__dirname, '..', '..', releaseDirOverride);
  config.directories = {
    ...(config.directories || {}),
    output: resolved,
  };
  console.log(`[electron-builder] Using output dir override: ${resolved}`);
}

// GCP Cloud KMS signing (takes priority)
const gcpKmsKeyUri = process.env.GCP_KMS_KEY_URI;
const gcpSigningCertPath = process.env.GCP_SIGNING_CERT_PATH;

if (gcpKmsKeyUri && gcpSigningCertPath) {
  // Use custom GCP signing script
  config.win.sign = './scripts/gcp-sign-windows.js';
  console.log('[electron-builder] Using GCP Cloud KMS for Windows code signing');
} else {
  // Fall back to local certificate store signing
  const winCertSubject =
    process.env.WIN_CERT_SUBJECT ||
    process.env.WIN_CERTIFICATE_SUBJECT ||
    process.env.AGLIT_WIN_CERT_SUBJECT;
  const winCertSha1 =
    process.env.WIN_CERT_SHA1 ||
    process.env.WIN_CERTIFICATE_SHA1 ||
    process.env.AGLIT_WIN_CERT_SHA1;

  if (winCertSubject) {
    config.win.certificateSubjectName = winCertSubject;
  }

  if (winCertSha1) {
    config.win.certificateSha1 = winCertSha1;
  }
}

module.exports = config;
