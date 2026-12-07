'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');

// Orange's remote D1 command needs a registered actor runner. Start one on a
// private port so migrations finish before the public Dev listener opens.
async function prepareDevDatabase({ cli, project, config, environment }) {
  const directory = fs.mkdtempSync(path.join(project, '.d1-'));
  const file = path.join(directory, 'runner.json');
  let runner, closed;
  try {
    fs.writeFileSync(path.join(directory, 'worker.mjs'),
      'export default {fetch(){return new Response(null,{status:404})}};');
    fs.writeFileSync(file, JSON.stringify({
      name: config.name, main: 'worker.mjs', no_bundle: true, compatibility_date: config.compatibility_date,
      d1_databases: config.d1_databases,
    }));
    runner = spawn(process.execPath, [cli, 'serve', '-c', file, '--ip', '127.0.0.1', '--port', '0'],
      { cwd: directory, env: environment, stdio: ['ignore', 'pipe', 'inherit'] });
    closed = once(runner, 'close');
    const lines = createInterface({ input: runner.stdout });
    try {
      const ready = new Promise(resolve => lines.on('line', line => {
        if (/^orange serve listening on http:\/\/127\.0\.0\.1:\d+/.test(line)) resolve(true);
      }));
      // No start deadline: on a loaded Mac registration can take minutes, and a deadline
      // crash-looped the Dev API. A runner that exits still fails startup.
      if (!await Promise.race([ready, closed.then(() => false)])) {
        throw Error('Dev database runner did not start');
      }
      for (const {binding} of config.d1_databases) {
        execFileSync(process.execPath, [cli, 'd1', 'migrations', 'apply', binding, '--remote', '-c', file],
          { cwd: directory, env: environment, timeout: 60000, stdio: ['ignore', 'ignore', 'inherit'] });
      }
    } finally { lines.close(); }
  } finally {
    if (runner && runner.exitCode === null && !runner.signalCode) runner.kill('SIGTERM');
    if (closed) await closed;
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
module.exports = { prepareDevDatabase };
