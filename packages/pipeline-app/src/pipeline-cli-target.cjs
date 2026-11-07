'use strict';
function assertBinding(binding) {
  if (!binding || binding.scopeKind !== 'owner-account' || !binding.ownerId ||
      !binding.authorizationId || !binding.targetDeviceId || !binding.sourceDeviceId ||
      !/^[a-f0-9]{64}$/.test(binding.targetKeyFingerprint || '') ||
      !/^[a-f0-9]{64}$/.test(binding.sourceKeyFingerprint || '') || binding.workspaceId)
    throw Error('Set up an enrolled CLI acceptance device and authorize this Pipeline node');
  return binding;
}
module.exports = {assertBinding};
