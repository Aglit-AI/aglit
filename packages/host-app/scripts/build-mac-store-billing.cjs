#!/usr/bin/env node
'use strict';
const fs = require('node:fs'), path = require('node:path'), { execFileSync } = require('node:child_process');
function build({ output, nodeHeaders, arch = process.arch }) {
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(arch) || !path.isAbsolute(output) || !path.isAbsolute(nodeHeaders) ||
      !fs.statSync(path.join(nodeHeaders, 'node_api.h')).isFile()) throw Error('Native Mac and existing Node API headers required');
  fs.mkdirSync(output, { recursive: true, mode: 0o700 });
  const native = path.resolve(__dirname, '../native'), target = (arch === 'x64' ? 'x86_64' : 'arm64') + '-apple-macos12.0';
  const run = args => execFileSync('/usr/bin/xcrun', args, { stdio: 'inherit' });
  run(['swiftc', '-swift-version', '5', '-target', target, '-emit-library', '-O', '-module-name', 'AglitStoreKit',
    '-framework', 'Security', '-Xlinker', '-install_name', '-Xlinker', '@rpath/libAglitStoreKit.dylib', path.join(native, 'mac-store-billing.swift'), '-o', path.join(output, 'libAglitStoreKit.dylib')]);
  run(['clang++', '-std=c++17', '-target', target, '-bundle', '-undefined', 'dynamic_lookup', '-I', nodeHeaders,
    path.join(native, 'mac-store-billing.cc'), '-L', output, '-lAglitStoreKit', '-Wl,-rpath,@loader_path', '-o', path.join(output, 'aglit-storekit.node')]);
  return { directory: output, bundleId: 'ai.aglit.desktop.store', teamId: 'JXF6MR68Q8', files: ['aglit-storekit.node', 'libAglitStoreKit.dylib'] };
}
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== '--output' || args[2] !== '--node-headers') throw Error('Usage: build-mac-store-billing.cjs --output <absolute-owned-directory> --node-headers <existing-include-directory>');
  console.log(JSON.stringify(build({ output: args[1], nodeHeaders: args[3] })));
}
module.exports = { build };
