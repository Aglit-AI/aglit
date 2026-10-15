'use strict';
const fs = require('node:fs'), path = require('node:path');

// Compiler/task caches are shared; source trees, node_modules, signed artifacts,
// credentials and release receipts always remain owned by one release job.
function buildCacheEnvironment(cacheRoot, sourceRoot, outputs) {
  if (![cacheRoot, sourceRoot, outputs].every(p => typeof p === 'string' && path.isAbsolute(p)) ||
      [sourceRoot, outputs].some(p => p === cacheRoot || p.startsWith(cacheRoot + path.sep) || cacheRoot.startsWith(p + path.sep))) {
    throw Error('Build cache must be separate from source and release outputs');
  }
  const lane = path.join(cacheRoot, 'compiler-v1', `${process.platform}-${process.arch}-node${process.versions.node.split('.')[0]}`);
  for (const directory of [lane, path.join(lane, 'gradle'), path.join(lane, 'ccache')]) {
    for (let current = directory; ; current = path.dirname(current)) {
      if (fs.existsSync(current) && (!fs.lstatSync(current).isDirectory() || fs.lstatSync(current).isSymbolicLink())) throw Error('Unsafe build cache path');
      if (current === path.parse(current).root) break;
    }
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  return {
    GRADLE_USER_HOME: path.join(lane, 'gradle'),
    CCACHE_DIR: path.join(lane, 'ccache'), CCACHE_BASEDIR: sourceRoot,
    CCACHE_COMPILERCHECK: 'content', CCACHE_MAXSIZE: '5G',
    AGLIT_BUILD_TIMINGS_FILE: path.join(outputs, 'build-timings.jsonl'),
  };
}
module.exports = { buildCacheEnvironment };
