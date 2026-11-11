'use strict';
const fs = require('node:fs'), path = require('node:path');
const updates = require('./updates.cjs'), installation = require('./installation.cjs');
const {control} = require('./control.cjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const config = path.join(installation.profile, 'ipc/sdk-ipc.json');
const checkInterval = (installation.environment.name === 'staging' ? 1 : 15) * 60000;
async function main() {
  const expectedPid = Number(process.argv[2]);
  if (process.argv.length !== 3 || !Number.isSafeInteger(expectedPid) || expectedPid <= 0) throw Error('Invalid updater runtime');
  installation.readInstallation(); const unlock = updates.lock(path.join(installation.root, 'updater-worker.json'));
  if (!unlock) return;
  let replacement = null;
  try {
    let nextCheck = 0;
    for (;;) {
      if (fs.existsSync(path.join(installation.root, 'uninstalling.json')) || fs.existsSync(path.join(installation.root, 'updater-stop.json')) || !updates.state().automatic || !updates.live(expectedPid)) return;
      let runtime;
      try { runtime = await control(config, 'status'); }
      catch {
        // Retry a transient socket failure only while the original process lives.
        await delay(5000);
        continue;
      }
      if (!runtime?.running || runtime.pid !== expectedPid) return;
      updates.rememberStatus(runtime);
      if (Date.now() >= nextCheck) {
        nextCheck = Date.now() + checkInterval;
        try {
          const result = await updates.update({cliFirst: true});
          if (result.runtimePid && result.runtimePid !== expectedPid) { replacement = result.runtimePid; return; }
          if (result.updated) { replacement = expectedPid; return; }
          if (result.deferred) nextCheck = Date.now() + 60000;
        } catch {
          process.stderr.write('Aglit automatic update deferred; current runtime and profile preserved.\n');
        }
      }
      for (let i = 0; i < 30 && !fs.existsSync(path.join(installation.root, 'updater-stop.json')); i++) await delay(1000);
    }
  } finally {
    unlock(); if (replacement && !fs.existsSync(path.join(installation.root, 'updater-stop.json'))) updates.ensureWorker(replacement);
  }
}
main().catch(() => { process.stderr.write('Aglit updater stopped; run aglit update to inspect or retry.\n'); process.exitCode = 1; });
