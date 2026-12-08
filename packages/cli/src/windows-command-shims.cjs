'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const commands = {
  aglit: 'aglit.cjs',
  'aglit-dev': 'aglit-dev.cjs',
  'aglit-staging': 'aglit.cjs',
};

function readShim(file) {
  const info = fs.lstatSync(file, {throwIfNoEntry: false});
  return info?.isFile() && info.size <= 8192
    ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trimEnd()
    : '';
}

function npmPair(ps, cmd, entry) {
  const suffix = `/@aglit-ai/cli/bin/${entry}"`;
  return ps.startsWith('#!/usr/bin/env pwsh\n') &&
    ps.includes('$MyInvocation.MyCommand.Definition') &&
    ps.replaceAll('\\', '/').includes(suffix) &&
    cmd.includes('SET dp0=%~dp0') && cmd.replaceAll('\\', '/').includes(suffix);
}

function legacyDevPair(ps, cmd) {
  const match = /^& '([^'\n]+)' '([^'\n]+)' @args\nexit \$LASTEXITCODE$/.exec(ps);
  if (!match) return false;
  const [, node, entry] = match;
  const dev = path.join(os.homedir(), '.aglit-ai', 'dev');
  const relative = path.relative(dev, entry);
  return path.isAbsolute(node) && path.basename(node).toLowerCase() === 'node.exe' &&
    path.isAbsolute(entry) && !path.isAbsolute(relative) && relative.split(path.sep).length === 4 &&
    !relative.startsWith('..') && relative.endsWith(path.join('Aglit Computer Use', 'bin', 'aglit-dev.cjs')) &&
    cmd === `@echo off\n"${node}" "${entry}" %*`;
}

function repairWindowsCommandShims() {
  if (process.platform !== 'win32') return;
  const modules = path.resolve(__dirname, '../../..');
  const directories = new Set([
    ...((process.env.PATH || '').split(path.delimiter).map(directory => directory.replace(/^"|"$/g, ''))),
    path.dirname(modules),
    path.join(modules, '.bin'),
  ]);
  for (const directory of directories) {
    if (!path.isAbsolute(directory)) continue;
    for (const [name, entry] of Object.entries(commands)) {
      const shim = path.join(directory, `${name}.ps1`);
      try {
        const ps = readShim(shim);
        if (!ps) continue;
        const cmd = readShim(path.join(directory, `${name}.cmd`));
        if (npmPair(ps, cmd, entry) || (name === 'aglit-dev' && legacyDevPair(ps, cmd))) {
          fs.unlinkSync(shim);
        }
      } catch {
        continue;
      }
    }
  }
}

module.exports = {repairWindowsCommandShims};
if (require.main === module) repairWindowsCommandShims();
