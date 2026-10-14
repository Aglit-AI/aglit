import {
  verifyDeviceIdentityProof,
  deviceIdentityFingerprint,
  normalizeDeviceFingerprint,
  getManagedDeviceIdentityFingerprint,
  type DeviceIdentityProof,
  type ExpectedDeviceIdentity,
} from '@aglit-ai/crypto/device-identity';

const PIN_PREFIX = 'aglit.verified-device-identity.v2:';
const inFlight = new Map<string, Promise<string>>();
export const pinKey = (deviceId: string, identityScope: string) => {
  if (!identityScope.trim() || !deviceId.trim())
    throw new Error('Account-scoped device identity is required');
  return PIN_PREFIX + encodeURIComponent(JSON.stringify([identityScope, deviceId]));
};
export const readVerifiedDeviceFingerprint = (
  deviceId: string,
  identityScope: string
): string | null => {
  const fingerprint = localStorage.getItem(pinKey(deviceId, identityScope));
  return fingerprint && /^[0-9a-f]{64}$/.test(fingerprint) ? fingerprint : null;
};

/** Require a fingerprint read from the target's local UI; never offer one-click TOFU. */
function enterLocalFingerprint(deviceId: string, scopeKey: string): Promise<string> {
  const active = inFlight.get(scopeKey);
  if (active) return active;
  const pending = new Promise<string>((resolve, reject) => {
    const dialog = document.createElement('dialog');
    dialog.style.cssText =
      'max-width:480px;width:calc(100% - 32px);padding:24px;border:1px solid #d1d5db;border-radius:16px;background:#fff;color:#111827;font:14px system-ui;';
    const title = document.createElement('h2');
    title.textContent = 'Verify this computer';
    const instructions = document.createElement('p');
    instructions.textContent =
      'On the computer you are connecting to, open Aglit Settings → Devices. Copy its device identity fingerprint here. Get this value directly from that computer or a trusted administrator.';
    const target = document.createElement('p');
    target.textContent = 'Computer: ' + deviceId;
    const form = document.createElement('form');
    const label = document.createElement('label');
    label.textContent = 'Fingerprint from the target computer';
    const input = document.createElement('input');
    input.type = 'text';
    input.autocomplete = 'off';
    input.required = true;
    input.style.cssText =
      'display:block;width:100%;box-sizing:border-box;margin:10px 0;padding:10px;border:1px solid #9ca3af;border-radius:8px;';
    const hint = document.createElement('p');
    hint.setAttribute('role', 'alert');
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.textContent = 'Verify fingerprint';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.style.marginLeft = '12px';
    const finish = (value?: string) => {
      dialog.close();
      dialog.remove();
      value ? resolve(value) : reject(new Error('Device identity verification cancelled'));
    };
    cancel.onclick = () => finish();
    dialog.oncancel = (event) => {
      event.preventDefault();
      finish();
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      const value = normalizeDeviceFingerprint(input.value);
      if (!/^[0-9a-f]{64}$/.test(value)) {
        hint.textContent = 'Enter the complete 64-character fingerprint from the target computer.';
        return;
      }
      finish(value);
    };
    label.append(input);
    form.append(label, hint, submit, cancel);
    dialog.append(title, instructions, target, form);
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
  }).finally(() => inFlight.delete(scopeKey));
  inFlight.set(scopeKey, pending);
  return pending;
}

export async function verifyRemoteBootstrapIdentity(
  payload: { deviceIdentityProof?: unknown },
  expected: ExpectedDeviceIdentity
): Promise<{ verifiedIdentityFingerprint: string; identityVerifiedByUser: boolean }> {
  const proof = payload.deviceIdentityProof as DeviceIdentityProof;
  if (!proof)
    throw new Error(
      'Remote device did not provide an identity proof. Update that computer before connecting.'
    );
  const scopeKey = pinKey(expected.deviceId, expected.identityScope ?? '');
  const stored = readVerifiedDeviceFingerprint(expected.deviceId, expected.identityScope ?? '');
  const managedFingerprint = getManagedDeviceIdentityFingerprint(expected.deviceId);
  if (managedFingerprint) {
    if (stored && stored !== managedFingerprint)
      throw new Error('Managed computer identity changed. Connection refused.');
    await verifyDeviceIdentityProof(proof, expected, managedFingerprint);
    if (!stored) localStorage.setItem(scopeKey, managedFingerprint);
    return { verifiedIdentityFingerprint: managedFingerprint, identityVerifiedByUser: false };
  }
  let explicitlyVerified = !stored;
  let fingerprint = stored;
  if (stored && (await deviceIdentityFingerprint(proof.identityPublicKey)) !== stored) {
    if (
      !window.confirm(
        'This computer’s identity has changed. Keep the existing identity unless you intentionally replaced or reinstalled the target computer. Verify a replacement using the fingerprint shown locally on that computer?'
      )
    ) {
      throw new Error('Remote device identity changed. Connection refused.');
    }
    fingerprint = null;
    explicitlyVerified = true;
  }
  fingerprint ??= await enterLocalFingerprint(expected.deviceId, scopeKey);
  await verifyDeviceIdentityProof(proof, expected, fingerprint);
  // Persist only after comparing the independently entered value and verifying the signature.
  if (explicitlyVerified) localStorage.setItem(scopeKey, fingerprint);
  return { verifiedIdentityFingerprint: fingerprint, identityVerifiedByUser: explicitlyVerified };
}
