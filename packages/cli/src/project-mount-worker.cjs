'use strict';
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { control } = require('./control.cjs');
const { availablePort } = require('./smb-project-mount.cjs');
const { sshCommand } = require('./ssh.cjs');

// Reconnect a dropped project share at the same folder so running agents keep
// their working directory. Give up after this long without a successful remount.
const RECONNECT_WINDOW_MS = 10 * 60_000;
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { stopping = true; });
process.once('disconnect', () => process.kill(process.pid, 'SIGTERM'));
process.once('message', async ({ groupId, authentication }) => {
  const config = path.join(process.env.AGLIT_PROJECT_MOUNT_PROFILE, 'ipc/sdk-ipc.json');
  const invoke = (action, fields) => control(config, action, fields);
  let directory, lastMounted = 0, attempt = 0;
  try {
    for (;;) {
      try {
        const source = await invoke('projects-mount-source', { project_id: groupId });
        const result = await sshCommand(invoke, source.device_id, {
          'smb-project': groupId, 'smb-port': String(await availablePort()),
          ...(directory ? { 'smb-directory': directory } : {}),
        }, undefined, undefined, directory ? undefined : authentication);
        directory = result?.directory ?? directory;
        lastMounted = Date.now(); attempt = 0;
        if (stopping || result?.reason !== 'disconnected' || !directory) break;
        process.stderr.write('Project share ' + groupId + ' disconnected; reconnecting at ' + directory + '\n');
      } catch (error) {
        // Before the first mount, report the failure (and any confirmation challenge) to the app.
        if (!directory || stopping || error?.challengeId || Date.now() - lastMounted > RECONNECT_WINDOW_MS) throw error;
        process.stderr.write('Project share reconnect failed: ' + (error?.message || error) + '\n');
      }
      await delay(Math.min(30_000, 1000 * 2 ** attempt++));
      if (stopping) break;
    }
  } catch (error) {
    if (process.connected) process.send({ error: error.message, challengeId: error.challengeId, consoleUrl: error.consoleUrl });
    process.exitCode = 1;
  } finally {
    if (directory) await require('node:fs/promises').rmdir(directory).catch(() => {});
    if (process.connected) process.disconnect();
  }
});
