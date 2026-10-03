const fs = require('node:fs');
const path = require('node:path');

/** Reject a hoisted desktop React before Metro creates an incompatible native bundle. */
function resolveMobileReact({ mobileRoot, expectedVersion, resolve = require.resolve }) {
  const packagePath = resolve('react/package.json', { paths: [mobileRoot] });
  const actualVersion = JSON.parse(fs.readFileSync(packagePath, 'utf8')).version;
  if (actualVersion !== expectedVersion) {
    throw new Error(
      `Mobile React must match its pinned renderer version ${expectedVersion}; resolved ${actualVersion}. Install the mobile React dependency before bundling.`
    );
  }
  return {
    root: fs.realpathSync(path.dirname(packagePath)),
    entry: resolve('react', { paths: [mobileRoot] }),
  };
}

module.exports = { resolveMobileReact };
