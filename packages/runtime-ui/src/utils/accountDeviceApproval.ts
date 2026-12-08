import {
  prepareRemoteDevicePairing, getOrCreateRemoteEnrollmentKeys, authenticateRemoteDevicePairing,
  hasVerifiedTeamEnrollment, verifyRemoteBootstrapIdentity, type PreparedRemoteDevicePairing,
} from '@aglit-ai/public-api-client/browser-device-identity';
import { commitNativeRemoteBootstrap, getNativeRemoteBootstrapKeys, getNativeRemoteDeviceId, isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { createRemoteBootstrapNonce, openPublicApiSecurityBootstrapResponse, readPublicApiSecurityBootstrapPayload } from '@aglit-ai/public-api-client/browser-remote-session-manager';
import { formatTeamDisplayName, noApprovalDevicesMessage } from '@aglit-ai/runtime-api/provider/teams';
import { MOBILE_REMOTE_ROUTE_CHANGED_MESSAGE_TYPE } from '@aglit-ai/types';
import { getRemoteDeviceId, getRemoteSessionClientId, getRemoteUserEmail } from '../config/api';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { loadRemoteDeviceInventory } from '../stores/remoteDeviceInventory';
import { deriveScopedConnectionAesKey } from '../api/scoped-remote-connection-cache';
import { rememberVerifiedTeamConnection } from '../api/scoped-remote-request';
import { verifyClientEnrollment, type RemoteClientEnrollment } from '@aglit-ai/crypto/remote-client-enrollment';
import { authenticateRemoteSurface, checkRemoteSurfaceAuth } from './remoteSurfaceAuthApi';
import { buildRemoteWorkspaceHomepageLoginUrl } from './remoteWorkspaceAuthRedirect';
import { detectMobileEmbed } from './mobileEmbed';

export type DeviceApprovalChallenge = { deviceId: string; challengeId: string; clientInstanceId: string; expiresAt?: number; teamLabel?: string };
export type AccountApprovalTeam = {
  id: string;
  label: string;
  deviceIds: string[];
  teamId?: string;
  ownerEmail?: string;
  verified: boolean;
};
export type AcceptedDeviceApproval = {
  account: string; deviceId: string; challengeId: string; clientInstanceId: string;
  signingPublicKey: string; encryptionPublicKey: string;
  prepared: PreparedRemoteDevicePairing; expiresAt: number;
};
let pendingApproval: AcceptedDeviceApproval | null = null;
let approvalRequestEpoch = 0;
const approvalRequests = new Map<string, { reset: boolean; promise: Promise<DeviceApprovalChallenge[]> }>();
const pendingChallengeSets = new Map<string, { expiresAt: number; challenges: DeviceApprovalChallenge[] }>();
export const clearPendingDeviceApproval = () => {
  pendingApproval = null;
  approvalRequestEpoch++;
  approvalRequests.clear();
  pendingChallengeSets.clear();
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

/** A refused account session cannot be repaired by a device code: the account must sign in again.
 * The mobile app owns its own sign-in screen and detects the same refusal natively. */
async function loadApprovalInventory(force: boolean) {
  try {
    return await loadRemoteDeviceInventory(undefined, { force });
  } catch (error) {
    if ((error as { status?: unknown } | null)?.status !== 401) return null;
    if (typeof window !== 'undefined' && !detectMobileEmbed())
      window.location.assign(buildRemoteWorkspaceHomepageLoginUrl(window.location.href));
    throw Error('Your session expired. Sign in again to continue.');
  }
}

export async function requestAccountDeviceApprovals(account: string, currentDeviceId: string | null,
  current: () => boolean, reset = false, only?: readonly string[]): Promise<DeviceApprovalChallenge[]> {
  account = account.trim().toLowerCase();
  const identity = await approvalIdentity(account);
  if (!current()) return [];
  // An approval retry must see devices that have just connected.
  const inventory = await loadApprovalInventory(!only || reset);
  if (!current()) return [];
  const devices = Array.isArray(inventory?.devices) ? inventory.devices : [];
  // Ask every enabled account computer. A stale heartbeat does not mean the computer
  // cannot answer, so those get a shorter wait instead of being skipped.
  const candidates = devices.filter(device => device.enabled !== false && !device.localOnly);
  const staleHeartbeat = new Set(candidates.filter(device => device.isHealthy === false).map(device => device.deviceId));
  const ids = [...new Set([currentDeviceId, ...candidates.map(device => device.deviceId)]
    .filter((id): id is string => typeof id === 'string' && !!id.trim() && (!only || only.includes(id))))];
  const teamLabels = new Map(devices.flatMap(device => {
    const team = device.employeeTeam;
    return typeof team?.name === 'string' && team.name.trim() ? [[device.deviceId, formatTeamDisplayName(team.name, team.ownerEmail)] as const] : [];
  }));
  const labelChallenges = (challenges: DeviceApprovalChallenge[]) =>
    challenges.map(challenge => ({ ...challenge, teamLabel: teamLabels.get(challenge.deviceId) }));
  const key = JSON.stringify([account, identity.clientInstanceId, identity.signingPublicKey,
    identity.encryptionPublicKey, [...ids].sort()]);
  const existing = approvalRequests.get(key);
  if (existing) {
    const pending = await existing.promise;
    if (!current()) return [];
    // A normal read can join a resend. A resend must still rotate a normal read's
    // pending challenges, but concurrent resends must perform that rotation once.
    if (reset && !existing.reset) return requestAccountDeviceApprovals(account, currentDeviceId, current, true, only);
    return current() ? labelChallenges(pending) : [];
  }
  const cached = pendingChallengeSets.get(key);
  if (!reset && cached && cached.expiresAt > Date.now()) return labelChallenges(cached.challenges);
  pendingChallengeSets.delete(key);
  const epoch = approvalRequestEpoch;
  const scopeCurrent = () => epoch === approvalRequestEpoch &&
    getRemoteUserEmail()?.trim().toLowerCase() === account &&
    getRemoteSessionClientId() === identity.clientInstanceId;
  const request = { reset, promise: Promise.resolve<DeviceApprovalChallenge[]>([]) };
  request.promise = (async () => {
    const allowedIds = new Set(ids);
    const challenges: DeviceApprovalChallenge[] = reset && cached && cached.expiresAt > Date.now()
      ? [...cached.challenges] : [];
    const issuers = new Set<string>();
    const readChallenge = async (deviceId: string, resetChallenge: boolean) => {
      if (!scopeCurrent()) return null;
      const result = await checkRemoteSurfaceAuth({ deviceId, pairDevice: true, resetChallenge,
        includeRemoteSessionToken: false, timeoutMs: staleHeartbeat.has(deviceId) ? 10000 : 30000,
        headers: { ...headers(), 'X-Aglit-Client-Instance': identity.clientInstanceId } });
      const challenge = result.payload?.challenge as { challengeId?: unknown; issuerDeviceId?: unknown; expiresAt?: unknown } | undefined;
      if (!scopeCurrent() || !result.ok || typeof challenge?.challengeId !== 'string' || !challenge.challengeId) return null;
      // A relay hint cannot add a destination to the authenticated account roster.
      const issuer = typeof challenge.issuerDeviceId === 'string' && allowedIds.has(challenge.issuerDeviceId)
        ? challenge.issuerDeviceId : deviceId;
      issuers.add(issuer);
      return { deviceId: issuer, challengeId: challenge.challengeId, clientInstanceId: identity.clientInstanceId,
        expiresAt: typeof challenge.expiresAt === 'string' ? Date.parse(challenge.expiresAt) : 0 };
    };
    const discover = async (deviceId: string) => {
      if (issuers.has(deviceId)) return;
      try {
        const challenge = await readChallenge(deviceId, false);
        if (challenge && scopeCurrent()) challenges.push(challenge);
      } catch { /* Another available account device can approve. */ }
    };
    // Resolve the selected alias before querying its canonical issuer in parallel.
    // Resending an unexpired set already knows its issuers; rotate only those.
    if (!challenges.length) {
      if (currentDeviceId && ids.includes(currentDeviceId)) await discover(currentDeviceId);
      await eachBounded(ids.filter(id => id !== currentDeviceId), discover, () => !scopeCurrent());
    }
    if (!scopeCurrent()) return [];
    // Several aliases can still resolve to one runtime. Never reset that issuer twice.
    const grouped = [...new Map(challenges.map(challenge => [challenge.challengeId, challenge])).values()];
    const unavailable = inventory ? noApprovalDevicesMessage : 'Could not load your Aglit devices. Try again.';
    if (!grouped.length) throw Error(unavailable);
    if (!reset) return grouped;
    const refreshed: DeviceApprovalChallenge[] = [];
    await eachBounded(grouped, async challenge => {
      let next: DeviceApprovalChallenge | null = null;
      try { next = await readChallenge(challenge.deviceId, true); }
      catch {
        // A reset timeout has an unknown outcome. Read without replaying the reset.
        try { next = await readChallenge(challenge.deviceId, false); } catch { /* Keep other issuers available. */ }
      }
      if (next && scopeCurrent()) refreshed.push(next);
    }, () => !scopeCurrent());
    if (!scopeCurrent()) return [];
    if (!refreshed.length) throw Error(unavailable);
    return [...new Map(refreshed.map(challenge => [challenge.challengeId, challenge])).values()];
  })().then(challenges => {
    const expiresAt = Math.min(...challenges.map(challenge => challenge.expiresAt ?? 0));
    if (scopeCurrent() && challenges.length && Number.isFinite(expiresAt) && expiresAt > Date.now()) {
      pendingChallengeSets.set(key, { expiresAt, challenges });
      while (pendingChallengeSets.size > 8) pendingChallengeSets.delete(pendingChallengeSets.keys().next().value!);
    }
    return challenges;
  }).finally(() => {
    if (approvalRequests.get(key) === request) approvalRequests.delete(key);
  });
  approvalRequests.set(key, request);
  const result = await request.promise;
  return current() ? labelChallenges(result) : [];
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
  // The first computer that proves the code decides. Slow or unreachable computers
  // must not hold up a code that was already accepted.
  let acceptedFirst = () => {};
  const firstAccepted = new Promise<void>(resolve => { acceptedFirst = resolve; });
  const attempts = eachBounded(uniqueChallenges, async challenge => {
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
      if (current() && !accepted) {
        accepted = { ...challenge, account, prepared,
          signingPublicKey: identity.signingPublicKey, encryptionPublicKey: identity.encryptionPublicKey,
          expiresAt: Date.now() + 120000 };
        acceptedFirst();
      }
    } catch {
      // A failed transport or crypto startup does not establish a wrong code.
      if (!receivedPairing && !rejectedChallenge) technicalFailure = true;
    }
  }, () => !current() || accepted !== null);
  await Promise.race([firstAccepted, attempts]);
  if (!current()) throw Error('Approval canceled.');
  if (!accepted) {
    if (technicalFailure) throw Error('Device verification could not complete. Keep the approving device online and try again.');
    if (staleChallenge) throw Error('The approval has expired or was replaced. Request a new code.');
    throw Error('That code does not match a pending approval. Request a new code.');
  }
  return accepted;
}

export async function listAccountApprovalTeams(account: string, destination: string | null, current: () => boolean,
  requireDestination = true): Promise<AccountApprovalTeam[]> {
  const inventory = await loadApprovalInventory(true);
  if (!current()) return [];
  const teams = new Map<string, AccountApprovalTeam>();
  for (const device of inventory?.devices ?? []) {
    if (device.enabled === false || device.localOnly ||
        (device.isHealthy === false && device.deviceId !== destination)) continue;
    const team = device.employeeTeam;
    const teamId = typeof team?.id === 'string' && team.id && typeof team.name === 'string' ? team.id : undefined;
    const id = teamId ?? device.deviceId;
    const row: AccountApprovalTeam = teams.get(id) ?? { id, teamId, label: teamId && team ? team.name.trim() : device.deviceName,
      deviceIds: [], verified: false };
    if (teamId && !row.ownerEmail) {
      row.ownerEmail = team?.ownerEmail?.trim() || (device.registrationType === 'personal' ? account : undefined);
    }
    if (!row.deviceIds.includes(device.deviceId)) row.deviceIds.push(device.deviceId);
    teams.set(id, row);
  }
  if (destination && ![...teams.values()].some(team => team.deviceIds.includes(destination)))
    teams.set(destination, { id: destination, label: 'Selected computer', deviceIds: [destination], verified: false });
  if (!teams.size && !inventory) throw Error('Could not load your Aglit devices. Try again.');
  const identity = await approvalIdentity(account);
  const rows = [...teams.values()];
  await eachBounded(rows, async row => {
    if (row.teamId && (!requireDestination || !destination || !row.deviceIds.includes(destination))) {
      row.verified = await hasVerifiedTeamEnrollment(account, row.teamId, row.deviceIds, identity);
    }
  }, () => !current());
  return current() ? rows : [];
}

/** Finalize an approval in its own device scope without changing the current route. */
export async function commitAccountTeamApproval(approval: AcceptedDeviceApproval, teamId: string | undefined, current: () => boolean) {
  const { account, deviceId, clientInstanceId, challengeId } = approval;
  const nativeKeys = await getNativeRemoteBootstrapKeys();
  const browserKeys = nativeKeys ? null : await getOrCreateRemoteEnrollmentKeys(account, clientInstanceId);
  const encryption = nativeKeys?.encryptionKeyPair ?? browserKeys!.encryption;
  const signing = nativeKeys?.signingKeyInfo ?? browserKeys!.signing;
  const assertCurrent = () => {
    if (!current() || getRemoteUserEmail()?.trim().toLowerCase() !== account || getRemoteSessionClientId() !== clientInstanceId)
      throw Error('Approval account or client changed.');
  };
  assertCurrent();
  if (signing.publicKeyBase64 !== approval.signingPublicKey || encryption.publicKeyBase64 !== approval.encryptionPublicKey)
    throw Error('Approval keys changed. Request a new code.');
  const body = { deviceId, challengeId, clientInstanceId, signingPublicKey: signing.publicKeyBase64,
    signingKeyAlgorithm: signing.algorithm, encryptionPublicKey: encryption.publicKeyBase64, encryptionKeyAlgorithm: 'ECDH-P256' };
  const requestNonce = createRemoteBootstrapNonce();
  const outer = await authenticateRemoteDevicePairing({ code: '', prepared: approval.prepared,
    binding: { deviceId, authenticatedEmail: account, challengeId, clientInstanceId,
      clientSigningPublicKey: body.signingPublicKey, clientEncryptionPublicKey: body.encryptionPublicKey },
    request: async pairing => {
      assertCurrent();
      const response = await authenticateRemoteSurface({ deviceId, includeRemoteSessionToken: false, bootstrapNonce: requestNonce,
        body: { ...body, pairing }, headers: headers() });
      assertCurrent();
      if (!response.ok) throw Error('The approving computer could not finish verification. Request a new code.');
      return response.payload;
    },
  });
  const payload = await openPublicApiSecurityBootstrapResponse(outer, {
    requestNonce, httpStatus: 200, path: '/remote-access/api/auth', deviceId, authenticatedEmail: account,
    clientSigningPublicKey: body.signingPublicKey, clientEncryptionPublicKey: body.encryptionPublicKey,
  }, encryption);
  assertCurrent();
  const { sessionId, sessionToken, serverEncryptionPublicKey, clientEnrollment, authenticatedEmail } =
    readPublicApiSecurityBootstrapPayload(payload);
  if (!sessionId || !sessionToken || !serverEncryptionPublicKey || payload.authenticated !== true ||
      authenticatedEmail !== account ||
      (teamId && clientEnrollment && (clientEnrollment as RemoteClientEnrollment).teamId !== teamId))
    throw Error('The computer returned a different approval. Refresh the team list.');
  const identityScope = JSON.stringify([account, deviceId]);
  const identity = await verifyRemoteBootstrapIdentity(payload, { deviceId, identityScope, authenticatedEmail: account,
    sessionId, sessionToken, serverEncryptionPublicKey, clientSigningPublicKey: signing.publicKeyBase64,
    clientEncryptionPublicKey: encryption.publicKeyBase64 });
  assertCurrent();
  const certificate = clientEnrollment as RemoteClientEnrollment | undefined;
  if (certificate) {
    if (certificate.issuerDeviceId !== deviceId || certificate.clientInstanceId !== clientInstanceId)
      throw Error('The team approval does not match this viewer.');
    await verifyClientEnrollment(certificate, { account, targetDeviceId: deviceId,
      signingPublicKey: signing.publicKeyBase64, encryptionPublicKey: encryption.publicKeyBase64,
      issuerFingerprint: identity.verifiedIdentityFingerprint });
  }
  assertCurrent();
  const bootstrap = { authenticatedEmail: account, sessionId, sessionToken, serverEncryptionPublicKey,
    clientEnrollment, deviceIdentityProof: payload.deviceIdentityProof, ...identity };
  if (nativeKeys) {
    await commitNativeRemoteBootstrap(bootstrap, encryption.publicKeyBase64, { deviceId, accountId: account, detached: true });
  } else if (browserKeys) {
    const aesKey = await deriveScopedConnectionAesKey(browserKeys.encryption.privateKey, serverEncryptionPublicKey);
    assertCurrent();
    await rememberVerifiedTeamConnection(account, { deviceId, identityScope, token: sessionToken, clientInstanceId,
      verifiedIdentityFingerprint: identity.verifiedIdentityFingerprint, signingKey: browserKeys.signing.privateKey, aesKey,
      cacheMaterial: { encryptionKey: browserKeys.encryption.privateKey, serverPublicKey: serverEncryptionPublicKey } });
  }
  return { deviceId, sessionId, sessionToken, publicKeyBase64: signing.publicKeyBase64,
    enrolledDeviceIds: new Set([deviceId, ...(certificate?.computers ?? [])
      .map(computer => computer.deviceId)]),
    activate: nativeKeys && getNativeRemoteDeviceId() === deviceId ? () =>
      commitNativeRemoteBootstrap(bootstrap, encryption.publicKeyBase64, { deviceId, accountId: account })
      : browserKeys && getRemoteDeviceId() === deviceId ? async () => {
        assertCurrent();
        if (getRemoteDeviceId() !== deviceId) throw Error('Approval device changed.');
        const { runtimeAPI } = await import('../api/runtime-api');
        // Publish the exact PAKE-verified session through the normal security manager.
        // Detached team connections alone do not install the selected page's keys.
        await runtimeAPI.commitAuthenticatedSecurityBootstrap(payload, {
          authenticatedEmail: account, encryptionKeyPair: browserKeys.encryption,
          signingKeyPair: browserKeys.signing, clientSigningPublicKey: signing.publicKeyBase64,
          logPrefix: '[DeviceApproval]',
        });
        assertCurrent();
      } : undefined };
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
