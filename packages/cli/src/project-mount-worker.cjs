'use strict';
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { control } = require('./control.cjs');
const { availablePort, releaseMountPoint } = require('./smb-project-mount.cjs');
const { sshCommand } = require('./ssh.cjs');

// Reconnect a dropped project share at the same folder so running agents keep
// their working directory. Give up after this long without a successful remount.
const RECONNECT_WINDOW_MS = 10 * 60_000;
// A first mount through a busy source can time out in the SSH banner exchange or stall
// in the smbfs login (Mike → Agle, 2026-12-06: one of three opens failed). Retry
// transport failures before reporting them; confirmations and catalog refusals report at once.
const FIRST_MOUNT_ATTEMPTS = 3;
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
        const result = await sshCommand(invoke, source.device_id, {
          'smb-project': groupId, 'smb-port': String(await availablePort()),
          ...(directory ? { 'smb-directory': directory } : {}),
        }, undefined, undefined, !directory && !firstFailures && phase === 'transport' ? authentication : undefined, !directory && foreground);
        directory = result?.directory ?? directory;
        lastMounted = Date.now(); attempt = 0;
        if (stopping || result?.reason !== 'disconnected' || !directory) break;
        process.stderr.write('Project share ' + groupId + ' disconnected; reconnecting at ' + directory + '\n');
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
      await delay(Math.min(30_000, 1000 * 2 ** attempt++));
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
