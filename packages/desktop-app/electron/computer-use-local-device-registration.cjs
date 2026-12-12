"use strict";
const { randomUUID } = require('node:crypto');

// Native enrollment only: never enable remote access, publish a device, create
// a tunnel, or adopt a different signed-in owner. The dispatcher authenticates
// the original installation before supplying these capabilities.
async function registerLocalDevice({ account, settings, storage, status, verifyIdentity }) {
  const actor = await account();
  const config = await settings.getSettings();
  const saved = await storage.get('computer-use', 'registration-owner');
  if (saved) {
    if (saved.userId !== actor.userId || saved.deviceId !== config.remoteAccessDeviceId)
      throw Error('Original registered Computer Use owner required');
    verifyIdentity(saved.deviceId);
    return status();
  }
  const pending = await storage.get('computer-use', 'local-registration-pending');
  if (pending && (pending.userId !== actor.userId ||
      typeof pending.deviceId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(pending.deviceId)))
    throw Error('Original local registration owner required');
  if (config.remoteAccessDeviceId && config.remoteAccessDeviceId !== pending?.deviceId)
    throw Error('Revalidate this existing remote registration through its original owner');
  if (config.enableAnywhereAccess === true)
    throw Error('Existing remote access enrollment must be preserved');
  const registration = pending || { userId: actor.userId, deviceId: randomUUID() };
  // Retain exact custody across interruption between settings and owner writes.
  if (!pending) await storage.put('computer-use', 'local-registration-pending', registration);
  verifyIdentity(registration.deviceId);
  await settings.updateSettings({ remoteAccessDeviceId: registration.deviceId });
  await storage.put('computer-use', 'registration-owner', registration);
  await storage.delete('computer-use', 'local-registration-pending');
  return status();
}
module.exports = { registerLocalDevice };
