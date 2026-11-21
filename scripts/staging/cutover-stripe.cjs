'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {setTimeout: delay} = require('node:timers/promises');

const label = 'ai.aglit.staging.stripe-listener';
const forwardTo = 'http://127.0.0.1:58987/api/subscriptions/webhook';

function privateBytes(file) {
  const s = fs.lstatSync(file);
  if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid() || s.mode & 0o077 ||
      s.size > 65536 || fs.realpathSync(file) !== file) {
    throw Error('Original private Stripe listener file required');
  }
  return fs.readFileSync(file);
}

function inspectStripeListener(state) {
  if (process.platform !== 'darwin' || state !== path.join(os.homedir(), '.aglit-ai/staging') ||
      fs.realpathSync(state) !== state) throw Error('Original Staging host required');
  const plist = path.join(os.homedir(), 'Library/LaunchAgents', `${label}.plist`);
  const file = path.join(state, 'stripe', 'stripe-listener-status.json');
  const domain = `gui/${process.getuid()}`;
  const target = `${domain}/${label}`;
  const hash = () => createHash('sha256').update(privateBytes(plist)).digest('hex');
  const sha256 = hash();
  const readPlist = key => execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plist],
    {encoding:'utf8', stdio:['ignore','pipe','ignore'], timeout:5000}).trim();
  const args = readPlist('ProgramArguments').split('\n').map(line => line.trim());
  const stateIndex = args.indexOf('--state-dir');
  if (readPlist('Label') !== label || stateIndex < 0 || args[stateIndex + 1] !== path.dirname(file)) {
    throw Error('Original Staging Stripe listener binding differs');
  }
  function status() {
    const value = JSON.parse(privateBytes(file));
    if (value.version !== 1 || value.testOnly !== true || value.forwardTo !== forwardTo ||
        !Number.isSafeInteger(value.deliveries) || value.deliveries < 0) {
      throw Error('Original Staging Stripe listener status differs');
    }
    return value;
  }
  const launch = args => execFileSync('/bin/launchctl', args,
    {stdio:['ignore','pipe','ignore'], timeout:15000});
  const loaded = () => {
    try { launch(['print', target]); return true; }
    catch (error) { if (error.status === 113) return false; throw error; }
  };
  function unchanged() {
    if (hash() !== sha256) throw Error('Original Staging Stripe listener configuration changed');
  }
  async function wait(check, message, timeout) {
    const deadline = Date.now() + timeout;
    do {
      const value = check();
      if (value) return value;
      await delay(200);
    } while (Date.now() < deadline);
    throw Error(message);
  }
  const observed = status();
  const installed = loaded();
  return {
    preflight() {
      if (!installed || observed.ready !== true || !Number.isSafeInteger(observed.pid) || observed.pid <= 1) {
        throw Error('Original Staging Stripe listener not ready');
      }
      return {loaded:true, ready:true, testOnly:true, deliveries:observed.deliveries};
    },
    async pause(assertBound) {
      await assertBound();
      unchanged();
      if (!loaded() || status().ready !== true) throw Error('Original Staging Stripe listener not ready to pause');
      launch(['bootout', target]);
      return wait(() => {
        unchanged();
        const last = status();
        return !loaded() && last.ready === false && last.pid === null &&
          {deliveries:last.deliveries, lastResponseStatus:last.lastResponseStatus};
      }, 'Graceful Staging Stripe listener stop not confirmed', 20000);
    },
    assertPaused() {
      unchanged();
      const last = status();
      if (loaded() || last.ready !== false || last.pid !== null) {
        throw Error('Original Staging Stripe listener is not paused');
      }
    },
    async resume(assertBound) {
      await assertBound();
      unchanged();
      if (!loaded()) launch(['bootstrap', domain, plist]);
      return wait(() => {
        unchanged();
        const next = status();
        return loaded() && next.ready === true && Number.isSafeInteger(next.pid) && next.pid > 1;
      }, 'Restored Staging Stripe listener readiness not confirmed', 50000);
    },
  };
}

module.exports = {inspectStripeListener};
