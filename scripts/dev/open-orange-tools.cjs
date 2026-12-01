'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');

function openOrangeTools() {
  const lockFile = path.resolve(__dirname, '../staging/open-orange-package-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  const version = lock.packages[''].dependencies['open-orange'];
  const parent = path.join(os.homedir(), '.aglit-ai/development/private-dev-api');
  const install = path.join(parent, 'open-orange-tools-' + version);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(install)) {
    const temp = fs.mkdtempSync(path.join(parent, '.install-orange-'));
    try {
      fs.copyFileSync(lockFile, path.join(temp, 'package-lock.json'));
      fs.writeFileSync(path.join(temp, 'package.json'), JSON.stringify(lock.packages['']));
      // Node refuses to spawn .cmd files without a shell (EINVAL), so Windows runs npm's JS entry with this Node.
      const npmCli = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
      if (process.platform === 'win32' && !fs.existsSync(npmCli)) throw Error(`npm is not installed beside Node.js (${npmCli})`);
      const [command, prefix] = process.platform === 'win32' ? [process.execPath, [npmCli]] : ['npm', []];
      execFileSync(command, [...prefix, 'ci', '--prefer-offline', '--no-audit', '--no-fund'], {
        cwd: temp, stdio: 'inherit', env: { ...process.env, PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH },
      });
      try { fs.renameSync(temp, install); }
      catch (error) { if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error; }
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  }
  const load = createRequire(path.join(install, 'package.json'));
  const cli = load.resolve('open-orange');
  if (JSON.parse(fs.readFileSync(path.join(path.dirname(cli), '../package.json'))).version !== version) throw Error('Installed OpenOrange version differs');
  const engine = createRequire(load.resolve('rivetkit'))('@rivetkit/engine-cli').getEnginePath();
  return { cli, engine: fs.realpathSync(engine) };
}

module.exports = { openOrangeTools };
