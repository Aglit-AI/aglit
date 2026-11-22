'use strict';
const path = require('node:path');
const { control } = require('./control.cjs');
const { availablePort } = require('./smb-project-mount.cjs');
const { sshCommand } = require('./ssh.cjs');

process.once('disconnect', () => process.kill(process.pid, 'SIGTERM'));
process.once('message', async ({ groupId, authentication }) => {
  const config = path.join(process.env.AGLIT_PROJECT_MOUNT_PROFILE, 'ipc/sdk-ipc.json');
  const invoke = (action, fields) => control(config, action, fields);
  try {
    const source = await invoke('projects-mount-source', { project_id: groupId });
    await sshCommand(invoke, source.device_id, {
      'smb-project': groupId, 'smb-port': String(await availablePort()),
    }, undefined, undefined, authentication);
  } catch (error) {
    if (process.connected) process.send({ error: error.message, challengeId: error.challengeId, consoleUrl: error.consoleUrl });
    process.exitCode = 1;
  } finally {
    if (process.connected) process.disconnect();
  }
});
