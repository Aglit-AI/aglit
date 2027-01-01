'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { control } = require('./control.cjs');
const { availablePort } = require('./smb-project-mount.cjs');
const { sshCommand } = require('./ssh.cjs');

// Reconnect a dropped project share at the same folder so running agents keep
// their working directory. Give up after this much awake time without a successful
// remount. A sleeping Mac, a network change or an account API outage (Dev returned 503
// for over 10 minutes on 2026-12-07) used to exhaust a 10-minute wall-clock window, so
// the worker exited and nothing remounted the share until the person reopened it.
const RECONNECT_WINDOW_MS = 24 * 60 * 60_000;
// Retry quickly at first, then settle to a slow, cheap retry during long outages.
const FAST_RETRY_MS = 10 * 60_000;
const MAX_FAST_DELAY_MS = 30_000;
const MAX_SLOW_DELAY_MS = 5 * 60_000;
// A delay that overruns by this much means the computer slept; sleep is not failure time.
const SLEEP_SLACK_MS = 60_000;
// A first mount through a busy source can time out in the SSH banner exchange or stall
// in the smbfs login (Mike → Agle, 2026-12-06: one of three opens failed). Retry
// transport failures before reporting them; confirmations and catalog refusals report at once.
const FIRST_MOUNT_ATTEMPTS = 3;
const HELD_MOUNT_MS = 60_000;
let stopping = false;
// Every line in <folder>.worker.log carries its time, so drops can be matched to app updates
// and the length of an outage can be measured.
const writeLog = process.stderr.write.bind(process.stderr);
process.stderr.write = (chunk, ...rest) =>
  writeLog(typeof chunk === 'string' ? new Date().toISOString() + ' ' + chunk : chunk, ...rest);
// This worker outlives app updates, so it keeps running the code it started with. Each app
// writes a digest of the entire mount client into <folder>.worker.want. Keep the
// real script path in the PID record for process identity checks on explicit stop.
const ownScript = __filename;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { stopping = true; });
// The worker outlives the app that started it: a Desktop restart or update used to end it,
// which unmounted the share and the next app mounted it again at a new random folder, so
// running agents lost their project (Miki, 2026-12-08). The next app adopts this worker
// through its pid file; it reaches whichever app is current through the profile's control socket.
const send = message => { if (process.connected) try { process.send(message); } catch { /* app went away */ } };
process.once('message', async ({ revision, binding, groupId, directory: fixedDirectory, authentication, foreground, phase }) => {
  const config = path.join(process.env.AGLIT_PROJECT_MOUNT_PROFILE, 'ipc/sdk-ipc.json');
  const generation = () => fs.lstat(config, { bigint: true }).then(
    info => info.isFile() ? [info.dev, info.ino, info.mtimeNs].join(':') : null, () => null);
  const invoke = (action, fields) => control(config, action, fields);
  // One fixed folder per project: the first mount and every reconnect use it.
  let directory = fixedDirectory, mounted = false, lastMounted = 0, attempt = 0, activePhase, firstFailures = 0;
  let detachedForwardFailures = 0;
  const pidFile = fixedDirectory + '.worker.json';
  const superseded = async () => {
    const want = await fs.readFile(fixedDirectory + '.worker.want', 'utf8').catch(() => '');
    if (want.trim() && want.trim() !== (revision || ownScript)) return true;
    // Retention may have removed the old runtime. A reconnect still needs
    // the node executable, ProxyCommand and unattended login helper.
    try {
      await Promise.all([process.execPath, __filename, ...['ssh-proxy.cjs','control.cjs','smb-project-login.exp']
        .map(name => path.join(__dirname, name))].map(file => fs.access(file)));
      return false;
    } catch { return true; }
  };
  // Mark the share mounted the moment it mounts: the session can later end with an error
  // (the app quit mid-session), and that must count as a reconnect, not a failed first mount.
  process.on('aglit-project-mounted', () => { mounted = true; lastMounted = Date.now(); detachedForwardFailures = 0; });
  await fs.mkdir(path.dirname(fixedDirectory), { recursive: true, mode: 0o700 });
  await fs.writeFile(pidFile, JSON.stringify({ pid: process.pid, binding, groupId, script: ownScript }), { mode: 0o600 });
  try {
    for (;;) {
      const before = await generation();
      if (stopping) break;
      try {
        activePhase = 'catalog';
        const source = await invoke('projects-mount-source', {
          project_id: groupId,
          ...(!mounted && foreground ? { foreground: 'true' } : {}),
          ...(!mounted && phase === 'catalog' ? authentication : undefined),
        });
        if (source.authentication_required) {
          throw Object.assign(Error('Verify Remote Control on the source computer to open this project.'), {
            challengeId: source.challenge_id, consoleUrl: source.console_url,
          });
        }
        if (stopping) break;
        if (!binding || binding !== source.binding) throw Error('Project source identity changed');
        activePhase = 'transport';
        const started = Date.now();
        const result = await sshCommand(invoke, source.device_id, {
          'smb-project': groupId, 'smb-port': String(await availablePort()), 'smb-directory': directory,
        }, undefined, undefined, !mounted && !firstFailures && phase === 'transport' ? authentication : undefined, !mounted && foreground);
        lastMounted = Date.now();
        // Only a mount that held resets the backoff; a share that drops right after mounting
        // used to reconnect every second, each time through a new tunnel.
        if (lastMounted - started >= HELD_MOUNT_MS) attempt = 0;
        // macOS unmounts an smbfs volume by itself on sleep, a network change or an
        // unresponsive server, which looks exactly like an eject: the folder's device
        // number falls back to its parent's. Treating that as a deliberate eject ended
        // this worker and deleted the folder, so the registered project path vanished
        // (Brian's Staging monorepo, 2026-12-07) until a new mount at a different path.
        // A registered share stays mounted; turning it off in project Sync stops it.
        if (stopping || !['disconnected', 'ejected'].includes(result?.reason)) break;
        process.stderr.write('Project share ' + groupId + ' ' + (result.reason === 'ejected' ? 'was unmounted' : 'disconnected') +
          '; reconnecting at ' + directory + '\n');
      } catch (error) {
        // Before the first mount, report the failure (and any confirmation challenge) to the app.
        if (stopping || error?.challengeId) throw error;
        // After a Desktop restart, an adopted macOS worker can reach the new
        // app's catalog but repeatedly fail to launch SSH (local UID lookup).
        // Only hand off a dropped share. A live mount never reaches this branch.
        detachedForwardFailures = mounted && !process.connected && activePhase === 'transport' &&
          error?.code === 'SMB_FORWARD_START_FAILED' ? detachedForwardFailures + 1 : 0;
        if (detachedForwardFailures >= 2) {
          process.stderr.write('Project share ' + groupId + ' returning to Desktop after repeated SSH startup failures\n');
          break;
        }
        if (!mounted) {
          // A missing Remote Access confirmation carries a challengeId key, even when it is empty.
          // A background mount can start in the middle of a local app swap.
          // Retry only a missing local endpoint. Never replay a confirmation.
          const localRestart = !authentication && !foreground && activePhase === 'catalog' &&
            ['ENOENT', 'ECONNREFUSED'].includes(error?.code);
          if ((!localRestart && activePhase !== 'transport') || (error && typeof error === 'object' && 'challengeId' in error) ||
              ++firstFailures >= FIRST_MOUNT_ATTEMPTS) throw error;
          process.stderr.write('Project share ' + groupId + ' did not mount; retrying: ' + (error?.message || error) + '\n');
        } else {
          if (Date.now() - lastMounted > RECONNECT_WINDOW_MS) throw error;
          process.stderr.write('Project share reconnect failed: ' + (error?.message || error) + '\n');
        }
      }
      if (mounted && await superseded()) {
        process.stderr.write('Project share ' + groupId + ' hands over to the current app\'s mount worker\n');
        break;
      }
      const failingFor = mounted ? Date.now() - lastMounted : 0;
      // A source restart drops every share at once. Spread the retries so they do not all
      // reach the source, which is still starting, in the same second.
      const wait = Math.round((0.5 + Math.random()) *
        Math.min(failingFor > FAST_RETRY_MS ? MAX_SLOW_DELAY_MS : MAX_FAST_DELAY_MS, 1000 * 2 ** attempt++));
      const waitStarted = Date.now();
      // The SDK publishes a fresh descriptor on restart. A stale socket can
      // still exist after a crash, or be replaced between two checks. Watch
      // the descriptor generation, never a guessed endpoint or token.
      for (let remaining = wait; remaining > 0 && !stopping; remaining -= 1000) {
        await delay(Math.min(1000, remaining));
        if (stopping) break;
        const current = await generation();
        if (current && current !== before) {
          if (mounted && await superseded()) return;
          attempt = 0;
          await delay(Math.floor(Math.random() * 2000));
          break;
        }
      }
      // Shift the reconnect window by any time spent asleep so waking never ends the worker.
      const overrun = Date.now() - waitStarted - wait;
      if (mounted && overrun > SLEEP_SLACK_MS) {
        lastMounted += overrun;
        attempt = 0;
        process.stderr.write('Project share ' + groupId + ' resumed after sleep; reconnecting at ' + directory + '\n');
      }
      if (stopping) break;
    }
  } catch (error) {
    send({ error: error.message, challengeId: error.challengeId, consoleUrl: error.consoleUrl, phase: activePhase });
    process.exitCode = 1;
  } finally {
    // Leave the folder in place (mountProject seals it while unmounted), so a running
    // agent's path stays valid and the next worker mounts at the same place.
    await fs.unlink(pidFile).catch(() => {});
    if (process.connected) process.disconnect();
  }
});
