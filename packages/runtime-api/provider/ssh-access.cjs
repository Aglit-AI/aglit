'use strict';

/** Read-only discovery contract shared by native/mobile and desktop agents.
 * These records are candidates, never proof that the target has opted in. */
function describeSshAccess(devices) {
  if (devices !== undefined && (!Array.isArray(devices) || devices.length > 256)) throw Error('Invalid SSH device inventory');
  return {
    action: 'get_ssh_access', success: true,
    protocol: 'OpenSSH', public_ssh_ingress: false,
    transports: { development: 'Tailscale operator-configured device route', production: 'Cloudflare private VPC binding' },
    setup: 'On each supported personal macOS computer, enable Anywhere Access in local user settings with OS authentication. This also enables private SSH. Disabling Anywhere Access closes private SSH sessions. Agents must not change Anywhere Access without user authorization.',
    connect: 'aglit ssh DEVICE_ID --fingerprint VERIFIED_DEVICE_SHA256 [--command COMMAND]',
    fingerprint: 'Obtain the device identity fingerprint from aglit ssh status on the target through a trusted channel. Never skip or invent the fingerprint.',
    requirements: ['Same signed-in account on both personal computers', 'Anywhere Access enabled', 'Compatible macOS runtime and CLI', 'Complete the existing Remote Access security-code challenge if requested'],
    mobile: 'Discovery is available on mobile. Native SSH execution on the phone is not implemented; run the command on an eligible desktop computer. Production mobile access does not require a VPN setting change.',
    inventory_status: devices === undefined ? 'unavailable_in_this_runtime' : 'account_personal_candidates',
    devices: (devices ?? []).filter(value => value && value.registrationType === 'personal' && value.enabled !== false && !value.localOnly &&
      typeof value.deviceId === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value.deviceId)).map(value => ({
        device_id: value.deviceId,
        name: typeof value.deviceName === 'string' ? value.deviceName.slice(0, 120) : value.deviceId,
        platform: typeof value.platform === 'string' ? value.platform.slice(0, 40) : 'unknown',
        ssh_opt_in: 'check_on_target',
      })),
    inventory_hint: 'Only the authenticated account device inventory may supply candidates. Shared/team visibility does not grant SSH. A candidate can still deny SSH.',
  };
}
module.exports = { describeSshAccess };
