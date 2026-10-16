'use strict';

// Release provenance protects publication. An isolated local Worker never
// publishes and must remain usable while other task branches merge upstream.
// Remote KV mode retains the release check and all other custom builds.
function prepareLocalWorkerConfig(source, isolatedLocal, localAppHostname = 'console.aglit.app') {
  if (!isolatedLocal) return source;
  const localSource = source.replace(
    /(^\[build\]\s*\r?\n)command\s*=\s*"node \.\.\/\.\.\/scripts\/deploy\/verify-public-api-release-source\.cjs"[^\S\r\n]*(?:\r?\n|$)/m,
    '$1# Publication provenance is checked by the production config.\n'
  );
  if (typeof localAppHostname !== 'string' ||
      !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/i.test(localAppHostname)) {
    throw new Error('Local Worker requires a valid canonical app hostname.');
  }
  // Wrangler otherwise inherits the first production route's hostname, which
  // selects a different authenticated surface before public login can run.
  const hostLine = `host = ${JSON.stringify(localAppHostname)}\n`;
  const devTable = /^\[dev\][^\S\r\n]*(?:\r?\n|$)([\s\S]*?)(?=^\[|$(?![\s\S]))/m;
  if (!devTable.test(localSource)) return `${localSource}\n[dev]\n${hostLine}`;
  return localSource.replace(devTable, (table) => {
    const withoutHost = table.replace(/^host\s*=.*(?:\r?\n|$)/gm, '');
    return withoutHost.replace(/^(\[dev\][^\S\r\n]*(?:\r?\n|$))/, `$1${hostLine}`);
  });
}

module.exports = { prepareLocalWorkerConfig };