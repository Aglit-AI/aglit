const expoAsyncRequire = require('expo/internal/async-require-module');

function normalizePhysicalIosTunnelBundlePaths(paths) {
  if (!paths || typeof paths !== 'object') {
    return paths;
  }

  let didNormalize = false;
  const normalized = {};
  for (const [moduleId, bundlePath] of Object.entries(paths)) {
    if (typeof bundlePath === 'string') {
      const nextBundlePath = bundlePath.replace(
        /^https:\/\/([a-z0-9-]+\.exp\.direct):8081(\/|$)/i,
        'https://$1$2'
      );
      normalized[moduleId] = nextBundlePath;
      didNormalize = didNormalize || nextBundlePath !== bundlePath;
    } else {
      normalized[moduleId] = bundlePath;
    }
  }

  return didNormalize ? normalized : paths;
}

function asyncRequire(moduleId, paths, moduleName) {
  return expoAsyncRequire(moduleId, normalizePhysicalIosTunnelBundlePaths(paths), moduleName);
}

asyncRequire.unstable_importMaybeSync = function unstableImportMaybeSync(moduleId, paths) {
  return expoAsyncRequire.unstable_importMaybeSync(
    moduleId,
    normalizePhysicalIosTunnelBundlePaths(paths)
  );
};

asyncRequire.prefetch = function prefetch(moduleId, paths, moduleName) {
  return expoAsyncRequire.prefetch(
    moduleId,
    normalizePhysicalIosTunnelBundlePaths(paths),
    moduleName
  );
};

asyncRequire.unstable_resolve = function unstableResolve(moduleId, paths) {
  return expoAsyncRequire.unstable_resolve(
    moduleId,
    normalizePhysicalIosTunnelBundlePaths(paths)
  );
};

asyncRequire.unstable_createWorker = expoAsyncRequire.unstable_createWorker;

module.exports = asyncRequire;
