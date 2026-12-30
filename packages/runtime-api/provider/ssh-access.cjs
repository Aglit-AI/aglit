'use strict';

/** Read-only discovery contract shared by native/mobile and desktop agents.
 * These records are candidates, never proof that the target has opted in. */
function describeSshAccess(devices) {
  if (devices !== undefined && (!Array.isArray(devices) || devices.length > 256)) throw Error('Invalid SSH device inventory');
  return {
    action: 'get_ssh_access', success: true,
    protocol: 'OpenSSH', public_ssh_ingress: false,
    transports: { development: 'Direct private TLS or Tailscale Serve', production: 'Direct private TLS or Tailscale Serve' },
    setup: 'Enable Remote Control on the target computer with local owner approval. An enrolled personal client can connect with Remote Control off. Agents must not change Remote Control without user authorization.',
    connect: 'aglit ssh DEVICE_ID [--command COMMAND]',
    fingerprint: 'The native command resolves the target key from this account enrolled Personal devices. No manual fingerprint is needed. Missing enrollment or mismatched identity fails closed.',
    requirements: ['Same signed-in account on both personal computers', 'Remote Control enabled on the target', 'Compatible macOS runtime and CLI', 'Complete the existing Remote Access security-code challenge if requested'],
    mobile: 'Native Android SSH requires a paired device and a reachable private route. Project files on iOS and Android also require private connectivity.',
    inventory_status: devices === undefined ? 'unavailable_in_this_runtime' : 'account_personal_candidates',
    devices: (devices ?? []).filter(value => value && value.owned === true && value.enabled !== false && !value.localOnly &&
      typeof value.deviceId === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value.deviceId)).map(value => ({
        device_id: value.deviceId,
        name: typeof value.deviceName === 'string' ? value.deviceName.slice(0, 120) : value.deviceId,
        platform: typeof value.platform === 'string' ? value.platform.slice(0, 40) : 'unknown',
        ssh_opt_in: 'check_on_target',
      })),
    inventory_hint: 'Only the authenticated account device inventory may supply candidates. Shared/team visibility does not grant SSH. A candidate can still deny SSH.',
  };
}
// Only accept an endpoint inside the encrypted peer's tunnel-open response.
// Never pass the account token to this origin or retry the stream through the gateway.
async function verifiedStreamOrigin(hint, nonce, verify) {
  const {origin, publicKey} = hint || {};
  if (!hint) throw Error('No private device route. Enable private access on the source computer.');
  if (typeof origin !== 'string' || !/^https:\/\/[a-z0-9-]{1,63}\.[a-z0-9-]{1,63}\.ts\.net:(8446|9443)$/.test(origin) ||
      new URL(origin).origin !== origin || typeof publicKey !== 'string' ||
      !/^[A-Za-z0-9+/]{300,1400}={0,2}$/.test(publicKey) || !/^[A-Za-z0-9_-]{43}$/.test(nonce))
    throw Error('Invalid private stream route');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  const endpoint = origin + '/remote-access/api/device-route-proof';
  try {
    const response = await fetch(endpoint, {
      headers: { 'x-aglit-route-origin': origin, 'x-aglit-route-challenge': nonce },
      credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal,
    });
    const proof = response.headers.get('x-aglit-route-proof');
    if (response.status !== 204 || response.redirected || response.url !== endpoint ||
        !proof || proof.length > 1400 || !verify(publicKey, JSON.stringify(['aglit-device-route-v1', origin, nonce]), proof))
      throw Error('Private stream identity rejected');
    return origin;
  } catch {
    throw Error('Could not verify the private device connection. Check Tailscale on both devices.');
  } finally { clearTimeout(timer); }
}
module.exports = { describeSshAccess, verifiedStreamOrigin };
