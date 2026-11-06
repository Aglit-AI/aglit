import {
  prepareRemoteDevicePairing, getOrCreateRemoteEnrollmentKeys,
  type PreparedRemoteDevicePairing,
} from '@aglit-ai/public-api-client/browser-device-identity';
import { getNativeRemoteBootstrapKeys, getNativeRemoteDeviceId, isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { createRemoteBootstrapNonce } from '@aglit-ai/public-api-client/browser-remote-session-manager';
import { MOBILE_REMOTE_ROUTE_CHANGED_MESSAGE_TYPE } from '@aglit-ai/types';
import { getRemoteSessionClientId } from '../config/api';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { loadRemoteDeviceInventory } from '../stores/remoteDeviceInventory';
import { authenticateRemoteSurface, checkRemoteSurfaceAuth } from './remoteSurfaceAuthApi';

export type DeviceApprovalChallenge = { deviceId: string; challengeId: string; clientInstanceId: string };
export type AcceptedDeviceApproval = {
  account: string; deviceId: string; challengeId: string; clientInstanceId: string;
  signingPublicKey: string; encryptionPublicKey: string;
  prepared: PreparedRemoteDevicePairing; expiresAt: number;
};
let pendingApproval: AcceptedDeviceApproval | null = null;
export const clearPendingDeviceApproval = () => {
  pendingApproval = null;
  useRemoteBootstrapStore.getState().setBootstrapState({ pendingDeviceApprovalId: null });
};
export function takePendingDeviceApproval(account: string, deviceId: string) {
  const value = pendingApproval;
  if (!value || value.account !== account || value.deviceId !== deviceId || value.expiresAt <= Date.now()) return null;
  return value;
}
const headers = (): Record<string, string> => isNativeRemoteSessionContext() ? { 'X-Aglit-Device-Label': 'Aglit mobile' } : {};

export async function approvalIdentity(account: string) {
  const native = isNativeRemoteSessionContext() ? await getNativeRemoteBootstrapKeys() : null;
  const clientInstanceId = getRemoteSessionClientId();
  if (isNativeRemoteSessionContext() && !native) throw Error('The native identity is not ready.');
  const browser = native ? null : await getOrCreateRemoteEnrollmentKeys(account, clientInstanceId);
  return { clientInstanceId,
    signingPublicKey: native?.signingKeyInfo.publicKeyBase64 ?? browser!.signing.publicKeyBase64,
    signingKeyAlgorithm: native?.signingKeyInfo.algorithm ?? browser!.signing.algorithm,
    encryptionPublicKey: native?.encryptionKeyPair.publicKeyBase64 ?? browser!.encryption.publicKeyBase64 };
}

async function eachBounded<T>(items: T[], run: (item: T) => Promise<void>, done: () => boolean) {
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, async () => {
    while (cursor < items.length && !done()) await run(items[cursor++]);
  }));
}

export async function requestAccountDeviceApprovals(account: string, currentDeviceId: string | null,
  current: () => boolean, reset = false): Promise<DeviceApprovalChallenge[]> {
  const identity = await approvalIdentity(account);
  if (!current()) return [];
  const inventory = await loadRemoteDeviceInventory().catch(() => null);
  if (!current()) return [];
  const devices = Array.isArray(inventory?.devices) ? inventory.devices : [];
  const ids = [...new Set([currentDeviceId, ...devices.map(device => device.deviceId)]
    .filter((id): id is string => typeof id === 'string' && !!id.trim()))];
  const allowedIds = new Set(ids);
  const challenges: DeviceApprovalChallenge[] = [];
  const readChallenge = async (deviceId: string, resetChallenge: boolean) => {
    const result = await checkRemoteSurfaceAuth({ deviceId, pairDevice: true, resetChallenge,
      includeRemoteSessionToken: false, timeoutMs: 30000,
      headers: { ...headers(), 'X-Aglit-Client-Instance': identity.clientInstanceId } });
    const challenge = result.payload?.challenge as { challengeId?: unknown; issuerDeviceId?: unknown } | undefined;
    if (!result.ok || typeof challenge?.challengeId !== 'string' || !challenge.challengeId) return null;
    // A relay hint cannot add a destination to the authenticated account roster.
    const issuer = typeof challenge.issuerDeviceId === 'string' && allowedIds.has(challenge.issuerDeviceId)
      ? challenge.issuerDeviceId : deviceId;
    return { deviceId: issuer, challengeId: challenge.challengeId, clientInstanceId: identity.clientInstanceId };
  };
  await eachBounded(ids, async deviceId => {
    try {
      const challenge = await readChallenge(deviceId, false);
      if (challenge && current()) challenges.push(challenge);
    } catch { /* Another available account device can approve. */ }
  }, () => !current());
  if (!current()) return [];
  if (getRemoteSessionClientId() !== identity.clientInstanceId)
    throw Error('The device identity changed. Request a new approval.');
  // A runtime may expose several account device aliases for the same challenge.
  // Resetting each alias independently revokes the code another alias just displayed.
  const grouped = [...new Map(challenges.map(challenge => [challenge.challengeId, challenge])).values()];
  if (!grouped.length) throw Error('No devices could receive the approval request. Try again.');
  if (!reset) return grouped;
  const refreshed: DeviceApprovalChallenge[] = [];
  await eachBounded(grouped, async challenge => {
    let next: DeviceApprovalChallenge | null = null;
    try { next = await readChallenge(challenge.deviceId, true); }
    catch {
      // A reset timeout has an unknown outcome. Read its result without replaying it.
      try { next = await readChallenge(challenge.deviceId, false); } catch { /* Keep other issuers available. */ }
    }
    if (next && current()) refreshed.push(next);
  }, () => !current());
  if (!current()) return [];
  if (getRemoteSessionClientId() !== identity.clientInstanceId)
    throw Error('The device identity changed. Request a new approval.');
  if (!refreshed.length) throw Error('Unable to request a new approval. Keep an approving device online and try again.');
  return [...new Map(refreshed.map(challenge => [challenge.challengeId, challenge])).values()];
}

export async function findAcceptedDevice(account: string, challenges: DeviceApprovalChallenge[], code: string,
  current: () => boolean): Promise<AcceptedDeviceApproval> {
  if (!/^\d{6}$/.test(code)) throw Error('Enter the six-digit security code.');
  const identity = await approvalIdentity(account);
  if (!challenges.length || challenges.some(challenge => challenge.clientInstanceId !== identity.clientInstanceId))
    throw Error('The device identity changed. Request a new approval.');
  const uniqueChallenges = [...new Map(challenges.map(challenge => [challenge.challengeId, challenge])).values()];
  let accepted: AcceptedDeviceApproval | null = null;
  let technicalFailure = false;
  let staleChallenge = false;
  await eachBounded(uniqueChallenges, async challenge => {
    let receivedPairing = false;
    let rejectedChallenge = false;
    try {
      const prepared = await prepareRemoteDevicePairing({ code,
        binding: { deviceId: challenge.deviceId, authenticatedEmail: account, challengeId: challenge.challengeId,
          clientInstanceId: identity.clientInstanceId, clientSigningPublicKey: identity.signingPublicKey,
          clientEncryptionPublicKey: identity.encryptionPublicKey },
        request: async pairing => {
          if (!current()) throw Error('Approval canceled.');
          const response = await authenticateRemoteSurface({ deviceId: challenge.deviceId,
            includeRemoteSessionToken: false, timeoutMs: 10000, bootstrapNonce: createRemoteBootstrapNonce(), headers: headers(),
            body: { ...identity, encryptionKeyAlgorithm: 'ECDH-P256', deviceId: challenge.deviceId,
              challengeId: challenge.challengeId, pairing } });
          if (!response.ok) {
            rejectedChallenge = response.status === 401 && response.payload?.reason === 'pairing_failed';
            staleChallenge ||= rejectedChallenge;
            throw Error('Device approval request failed.');
          }
          receivedPairing = Boolean(response.payload?.pairing);
          return response.payload;
        },
      });
      if (current() && !accepted) accepted = { ...challenge, account, prepared,
        signingPublicKey: identity.signingPublicKey, encryptionPublicKey: identity.encryptionPublicKey,
        expiresAt: Date.now() + 120000 };
    } catch {
      // A failed transport or crypto startup does not establish a wrong code.
      if (!receivedPairing && !rejectedChallenge) technicalFailure = true;
    }
  }, () => !current() || accepted !== null);
  if (!current()) throw Error('Approval canceled.');
  if (!accepted) {
    if (technicalFailure) throw Error('Device verification could not complete. Keep the approving device online and try again.');
    if (staleChallenge) throw Error('The approval has expired or was replaced. Request a new code.');
    throw Error('That code does not match a pending approval. Request a new code.');
  }
  return accepted;
}

/** Only a successful code proof can choose the destination of this sign-in. */
export function routeToAcceptedDevice(approval: AcceptedDeviceApproval) {
  pendingApproval = approval;
  useRemoteBootstrapStore.getState().setBootstrapState({ pendingDeviceApprovalId: approval.deviceId });
  const route = { deviceId: approval.deviceId, view: 'new-chat' as const, mode: 'text' as const,
    sessionId: null, employeeId: null, sessionInitEmployeeId: null };
  const bridge = (window as any).ReactNativeWebView;
  if (typeof bridge?.postMessage === 'function')
    bridge.postMessage(JSON.stringify({ type: MOBILE_REMOTE_ROUTE_CHANGED_MESSAGE_TYPE, route }));
  const selectDevice = useRemoteBootstrapStore.getState().onSelectRemoteHeaderDevice;
  if (selectDevice) selectDevice(approval.deviceId);
  else {
    useRemoteBootstrapStore.getState().setBootstrapState({ remoteHeaderSelectedDeviceId: approval.deviceId });
    useRemoteRouteStore.getState().pushRoute(route);
  }
}

export async function waitForAcceptedNativeScope(deviceId: string, current: () => boolean) {
  if (!isNativeRemoteSessionContext()) return;
  const deadline = Date.now() + 15000;
  while (current() && Date.now() < deadline) {
    if (getNativeRemoteDeviceId() === deviceId) {
      try { await getNativeRemoteBootstrapKeys(); if (getNativeRemoteDeviceId() === deviceId) return; }
      catch { /* The existing native bridge is rebinding to the accepted device. */ }
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error('The accepted device could not be selected. Reopen Aglit and try again.');
}
