'use strict';
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { control } = require('./control.cjs');
const { availablePort, releaseMountPoint } = require('./smb-project-mount.cjs');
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
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { stopping = true; });
process.once('disconnect', () => process.kill(process.pid, 'SIGTERM'));
process.once('message', async ({ groupId, authentication, foreground, phase }) => {
  const config = path.join(process.env.AGLIT_PROJECT_MOUNT_PROFILE, 'ipc/sdk-ipc.json');
  const invoke = (action, fields) => control(config, action, fields);
  let directory, lastMounted = 0, attempt = 0, activePhase, firstFailures = 0;
  try {
    for (;;) {
      try {
        activePhase = 'catalog';
        const source = await invoke('projects-mount-source', {
          project_id: groupId,
          ...(!directory && foreground ? { foreground: 'true' } : {}),
          ...(!directory && phase === 'catalog' ? authentication : undefined),
        });
        if (source.authentication_required) {
          throw Object.assign(Error('Verify Anywhere Access on the source computer to open this project.'), {
            challengeId: source.challenge_id, consoleUrl: source.console_url,
          });
        }
        activePhase = 'transport';
        const started = Date.now();
        const result = await sshCommand(invoke, source.device_id, {
          'smb-project': groupId, 'smb-port': String(await availablePort()),
          ...(directory ? { 'smb-directory': directory } : {}),
        }, undefined, undefined, !directory && !firstFailures && phase === 'transport' ? authentication : undefined, !directory && foreground);
        directory = result?.directory ?? directory;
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
        if (stopping || !['disconnected', 'ejected'].includes(result?.reason) || !directory) break;
        process.stderr.write('Project share ' + groupId + ' ' + (result.reason === 'ejected' ? 'was unmounted' : 'disconnected') +
          '; reconnecting at ' + directory + '\n');
      } catch (error) {
        // Before the first mount, report the failure (and any confirmation challenge) to the app.
        if (stopping || error?.challengeId) throw error;
        if (!directory) {
          // A missing Remote Access confirmation carries a challengeId key, even when it is empty.
          if (activePhase !== 'transport' || (error && typeof error === 'object' && 'challengeId' in error) ||
              ++firstFailures >= FIRST_MOUNT_ATTEMPTS) throw error;
          process.stderr.write('Project share ' + groupId + ' did not mount; retrying: ' + (error?.message || error) + '\n');
        } else {
          if (Date.now() - lastMounted > RECONNECT_WINDOW_MS) throw error;
          process.stderr.write('Project share reconnect failed: ' + (error?.message || error) + '\n');
        }
      }
      const failingFor = directory ? Date.now() - lastMounted : 0;
      const wait = Math.min(failingFor > FAST_RETRY_MS ? MAX_SLOW_DELAY_MS : MAX_FAST_DELAY_MS, 1000 * 2 ** attempt++);
      const waitStarted = Date.now();
      await delay(wait);
      // Shift the reconnect window by any time spent asleep so waking never ends the worker.
      const overrun = Date.now() - waitStarted - wait;
      if (directory && overrun > SLEEP_SLACK_MS) {
        lastMounted += overrun;
        attempt = 0;
        process.stderr.write('Project share ' + groupId + ' resumed after sleep; reconnecting at ' + directory + '\n');
      }
      if (stopping) break;
    }
  } catch (error) {
    if (process.connected) process.send({ error: error.message, challengeId: error.challengeId, consoleUrl: error.consoleUrl, phase: activePhase });
    process.exitCode = 1;
  } finally {
    if (directory) await releaseMountPoint(directory);
    if (process.connected) process.disconnect();
  }
});
