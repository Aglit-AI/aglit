import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { deviceIdentityProofData, type DeviceIdentityProof } from './device-identity';

export type DevicePairingBinding = {
  deviceId: string;
  authenticatedEmail: string;
  challengeId: string;
  clientInstanceId: string;
  clientSigningPublicKey: string;
  clientEncryptionPublicKey: string;
  teamEnrollmentHash?: string;
};
export type DevicePairingRequest = {
  version: 1;
  stage: 'start' | 'finish';
  message: string;
  exchangeId?: string;
};

const invalid = () => new Error('Device pairing verification failed');
const opaqueMessage = (value: string) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,2048}$/.test(value)) throw invalid();
  return value;
};
export function devicePairingContext(binding: DevicePairingBinding): string {
  const fields = [binding.deviceId, binding.authenticatedEmail, binding.challengeId,
    binding.clientInstanceId, binding.clientSigningPublicKey, binding.clientEncryptionPublicKey];
  const limits = [128, 254, 128, 256, 16384, 16384];
  if (fields.some((value, index) => typeof value !== 'string' || !value.trim() || value.length > limits[index]) ||
      fields.slice(4).some(value => !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) ||
      binding.authenticatedEmail !== binding.authenticatedEmail.trim().toLowerCase()) throw invalid();
  if (binding.teamEnrollmentHash !== undefined && !/^[a-f0-9]{64}$/.test(binding.teamEnrollmentHash)) throw invalid();
  return JSON.stringify(['aglit-device-pairing-v1', ...fields,
    ...(binding.teamEnrollmentHash ? [binding.teamEnrollmentHash] : [])]);
}
const identifiers = (binding: DevicePairingBinding) => ({
  client: devicePairingContext(binding), server: binding.deviceId,
});
const library = async () => {
  const opaque = await import('@serenity-kit/opaque');
  await opaque.ready;
  return opaque;
};
const password = (code: string) => {
  if (!/^\d{6}$/.test(code)) throw invalid();
  return code;
};

/** PAKE messages reveal neither the code nor a verifier for offline code guessing. */
export async function startDevicePairingClient(code: string, binding: DevicePairingBinding) {
  const opaque = await library(), secret = password(code), ids = identifiers(binding);
  const start = opaque.client.startLogin({ password: secret });
  let consumed = false;
  return {
    message: start.startLoginRequest,
    finish(message: string) {
      if (consumed) throw invalid();
      consumed = true;
      const result = opaque.client.finishLogin({ password: secret, clientLoginState: start.clientLoginState,
        loginResponse: opaqueMessage(message), identifiers: ids, keyStretching: 'memory-constrained' });
      if (!result) throw invalid();
      return { message: result.finishLoginRequest, sessionKey: result.sessionKey };
    },
  };
}

/** Registration is entirely local on the target; no registration record crosses the relay. */
export async function startDevicePairingServer(code: string, binding: DevicePairingBinding, message: string) {
  opaqueMessage(message);
  const opaque = await library(), secret = password(code), ids = identifiers(binding);
  const serverSetup = opaque.server.createSetup();
  const registration = opaque.client.startRegistration({ password: secret });
  const response = opaque.server.createRegistrationResponse({ serverSetup,
    userIdentifier: ids.client, registrationRequest: registration.registrationRequest });
  const record = opaque.client.finishRegistration({ password: secret,
    clientRegistrationState: registration.clientRegistrationState,
    registrationResponse: response.registrationResponse, identifiers: ids, keyStretching: 'memory-constrained' });
  const login = opaque.server.startLogin({ serverSetup, userIdentifier: ids.client,
    registrationRecord: record.registrationRecord, startLoginRequest: message, identifiers: ids });
  let consumed = false;
  return {
    message: login.loginResponse,
    finish(message: string) {
      if (consumed) throw invalid();
      consumed = true;
      return opaque.server.finishLogin({ serverLoginState: login.serverLoginState,
        finishLoginRequest: opaqueMessage(message), identifiers: ids }).sessionKey;
    },
  };
}

/** Authenticate the exact identity and E2E/session transcript using the PAKE session key. */
export function devicePairingConfirmation(sessionKey: string, exchangeId: string, proof: DeviceIdentityProof): string {
  if (!/^[A-Za-z0-9_-]{86}$/.test(sessionKey) || !exchangeId || exchangeId.length > 128 || proof?.version !== 2) throw invalid();
  const key = Uint8Array.from(atob(sessionKey.replace(/-/g, '+').replace(/_/g, '/') + '=='), c => c.charCodeAt(0));
  const data = JSON.stringify(['aglit-device-pairing-identity-v1', exchangeId, proof.version,
    proof.identityPublicKey, proof.signature, deviceIdentityProofData(proof.transcript)]);
  return Array.from(hmac(sha256, key, new TextEncoder().encode(data)), byte => byte.toString(16).padStart(2, '0')).join('');
}
export function verifyDevicePairingConfirmation(sessionKey: string, exchangeId: string,
  proof: DeviceIdentityProof, confirmation: unknown): void {
  if (typeof confirmation !== 'string' || !/^[a-f0-9]{64}$/.test(confirmation)) throw invalid();
  const expected = devicePairingConfirmation(sessionKey, exchangeId, proof);
  let different = 0;
  for (let index = 0; index < expected.length; index++) different |= expected.charCodeAt(index) ^ confirmation.charCodeAt(index);
  if (different !== 0) throw invalid();
}
