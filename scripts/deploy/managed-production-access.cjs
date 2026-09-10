// Provisioning destination policy, not authentication: cloud IAM and managed-host
// access controls must independently restrict production authority to Agle.
function assertProductionSigningRecipients(targets) {
  if (!Array.isArray(targets) || targets.length !== 1 ||
      !targets[0]?.deviceId || targets[0]?.productionDeployment !== true ||
      targets[0]?.sourceAccess === 'demo-only') {
    throw new Error('Production signing credentials may be provisioned only to the sole Agle deployment device; select that device explicitly.');
  }
}

function requiresPresignedMacPayload(hosts) {
  return hosts.some(host => host.platform === 'mac' &&
    (!host.devices?.length || host.devices.some(device => device.productionDeployment !== true)));
}

module.exports = { assertProductionSigningRecipients, requiresPresignedMacPayload };
