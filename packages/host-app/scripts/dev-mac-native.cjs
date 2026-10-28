#!/usr/bin/env node
'use strict';

// Source viewer only: the existing signed MAS Host keeps native VM custody.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

function options(args, env = process.env) {
  const result = { mode: 'run-host', request: env.AGLIT_MAC_STORE_SOURCE_REQUEST, compileOnly: false };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (seen.has(flag)) throw Error('Duplicate native development option');
    seen.add(flag);
    if (flag === '--compile-only') result.compileOnly = true;
    else if (flag === '--request' && args[i + 1]) result.request = args[++i];
    else if (flag === '--mode' && ['inspect', 'run', 'run-host'].includes(args[i + 1])) result.mode = args[++i];
    else throw Error('Use native Mac dev [--request /private/request.json] [--mode inspect|run|run-host] [--compile-only]');
  }
  if (!result.compileOnly) {
    if (!result.request || !path.isAbsolute(result.request) || path.resolve(result.request) !== result.request) {
      throw Error('Native source development requires --request /absolute/private/request.json (or AGLIT_MAC_STORE_SOURCE_REQUEST). First complete setup in the signed sandboxed Host using its original base or Development Profile. See docs/agent-guidance/native-mac-development.md.');
    }
    const stat = fs.lstatSync(result.request);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() ||
        stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600 || stat.size < 1 ||
        stat.size > 8192 || fs.realpathSync(result.request) !== result.request) {
      throw Error('An owned canonical private native source request (0600, at most 8192 bytes) is required');
    }
  }
  return result;
}

async function main(args = process.argv.slice(2)) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('Native Mac source development requires the original Apple silicon Mac');
  const selected = options(args);
  const host = path.resolve(__dirname, '..');
  const root = path.resolve(host, '../..');
  const output = path.join(host, '.dev');
  const tooling = path.join(output, 'tooling/node_modules');
  const resolve = name => require.resolve(name, { paths: [host, tooling] });
  // Reuse the checkout's prepared tooling; never install dependencies, Tart, or
  // another VM. Full dependency/native preparation remains an explicit step.
  let esbuild, electron;
  try {
    esbuild = require(resolve('esbuild'));
    if (!selected.compileOnly) electron = require(resolve('electron'));
  } catch {
    throw Error('Prepare this checkout\'s Host Electron/esbuild tooling once through the existing signed native development workflow; this entrypoint never installs dependencies. See docs/agent-guidance/native-mac-development.md.');
  }
  fs.mkdirSync(output, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(output);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() ||
      (stat.mode & 0o022) || fs.realpathSync(output) !== output) throw Error('Owned task-local Host output required');
  const entry = path.join(output, 'existing-mac-store-source.cjs');
  const common = {
    bundle: true, platform: 'node', format: 'cjs', target: 'node22',
    external: ['electron', 'original-fs'], nodePaths: [tooling],
    loader: { '.ps1': 'text', '.cs': 'text', '.py': 'text', '.sh': 'text' },
    alias: {
      '@aglit-ai/types': path.join(root, 'packages/types/src/provider-types.ts'),
      '@aglit-ai/host-setup-shared/oauth-proxy-release': path.join(root, 'packages/host-setup-shared/src/contracts/oauth-proxy-release.cjs'),
    },
  };
  try {
    await esbuild.build({ ...common, entryPoints: [path.join(host, 'dev/existing-mac-store-source-cli.ts')], outfile: entry });
    await esbuild.build({ ...common, entryPoints: [path.join(host, 'electron/customer-controller-preload.ts')], outfile: path.join(output, 'existing-mac-store-source-preload.cjs') });
  } finally { esbuild.stop(); }
  if (selected.compileOnly) {
    console.info('Native Mac source adapter compilation passed; no VM or runtime was started');
    return;
  }
  const env = { ...process.env, NODE_ENV: 'development',
    PATH: path.dirname(process.execPath) + path.delimiter + (process.env.PATH || '/usr/bin:/bin') };
  delete env.ELECTRON_RUN_AS_NODE;
  // The adapter independently validates the original profile, signed native
  // engine, held disk, enrollment, provider receipt and guest SSH identity.
  // run-host leases transport; it never acquires native VM lifecycle ownership.
  const child = spawn(electron, [entry, '--aglit-existing-mas-source', '--request', selected.request, selected.mode], {
    cwd: root, stdio: 'inherit', env,
  });
  const stop = signal => child.kill(signal);
  const onInt = () => stop('SIGINT'), onTerm = () => stop('SIGTERM');
  process.once('SIGINT', onInt);
  process.once('SIGTERM', onTerm);
  try {
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => {
        process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 143);
        resolve();
      });
    });
  } finally {
    process.removeListener('SIGINT', onInt);
    process.removeListener('SIGTERM', onTerm);
  }
}

module.exports = { main, options };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
