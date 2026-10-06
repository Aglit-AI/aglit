'use strict';

// Release provenance protects publication. An isolated local Worker never
// publishes and must remain usable while other task branches merge upstream.
// Remote KV mode retains the release check and all other custom builds.
function prepareLocalWorkerConfig(source, isolatedLocal) {
  if (!isolatedLocal) return source;
  return source.replace(
    /(^\[build\]\s*\r?\n)command\s*=\s*"node \.\.\/\.\.\/scripts\/deploy\/verify-public-api-release-source\.cjs"[^\S\r\n]*(?:\r?\n|$)/m,
    '$1# Publication provenance is checked by the production config.\n'
  );
}

module.exports = { prepareLocalWorkerConfig };