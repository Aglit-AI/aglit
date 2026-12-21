'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');

// Orange's remote D1 command needs a registered actor runner. Start one on a
// private port so migrations finish before the public Dev listener opens.
// The first runner on a freshly started engine can be refused while the engine's read
// caches are cold: registering its envoy outlives the engine's command deadline. A
// relaunch also restarts the engine with cold caches, so it fails the same way; retry the
// runner against the engine that is already warming instead.
const RUNNER_ATTEMPTS = 6;

async function prepareDevDatabase({ cli, project, config, environment }) {
  const directory = fs.mkdtempSync(path.join(project, '.d1-'));
  const file = path.join(directory, 'runner.json');
  try {
    fs.writeFileSync(path.join(directory, 'worker.mjs'),
      'export default {fetch(){return new Response(null,{status:404})}};');
    fs.writeFileSync(file, JSON.stringify({
      name: config.name, main: 'worker.mjs', no_bundle: true, compatibility_date: config.compatibility_date,
      d1_databases: config.d1_databases,
    }));
    for (let attempt = 1; ; attempt++) {
      const runner = spawn(process.execPath, [cli, 'serve', '-c', file, '--ip', '127.0.0.1', '--port', '0'],
        { cwd: directory, env: environment, stdio: ['ignore', 'pipe', 'inherit'] });
      const closed = once(runner, 'close');
      const lines = createInterface({ input: runner.stdout });
      try {
        const ready = new Promise(resolve => lines.on('line', line => {
          if (/^orange serve listening on http:\/\/127\.0\.0\.1:\d+/.test(line)) resolve(true);
          // Keep the runtime's own reason: it names why the runner was refused.
          else if (/level=(?:error|warn)/.test(line)) console.error(line);
        }));
        // No start deadline: on a loaded Mac registration can take minutes, and a deadline
        // crash-looped the Dev API. A runner that exits is retried on the same engine.
        if (!await Promise.race([ready, closed.then(() => false)])) {
          const code = runner.exitCode ?? runner.signalCode;
          if (attempt >= RUNNER_ATTEMPTS) throw Error('Dev database runner did not start after ' + attempt + ' attempts (last exit ' + code + ')');
          console.error('Dev database runner exited before listening (attempt ' + attempt + ' of ' + RUNNER_ATTEMPTS + ', exit ' + code + '); retrying on the running engine');
          await new Promise(resolve => setTimeout(resolve, 2000 * attempt));
          continue;
        }
        for (const {binding} of config.d1_databases) {
          execFileSync(process.execPath, [cli, 'd1', 'migrations', 'apply', binding, '--remote', '-c', file],
            { cwd: directory, env: environment, timeout: 60000, stdio: ['ignore', 'ignore', 'inherit'] });
        }
        return;
      } finally {
        lines.close();
        if (runner.exitCode === null && !runner.signalCode) runner.kill('SIGTERM');
        await closed;
      }
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
module.exports = { prepareDevDatabase };
