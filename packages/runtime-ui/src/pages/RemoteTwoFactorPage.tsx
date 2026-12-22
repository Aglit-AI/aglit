import { declineDeviceVerification } from '../utils/declinedDeviceVerification';
import { TeamApprovalRecovery } from '../components/settings/TeamApprovalRecovery';
import { CompanyEmailLoginDialog } from '../components/CompanyEmailLoginDialog';
import { noApprovalDevicesMessage } from '@aglit-ai/runtime-api/provider/teams';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, CheckCircle2 } from 'lucide-react';
import { authenticateRemoteDevicePairing } from '@aglit-ai/public-api-client/browser-device-identity';
import { getNativeRemoteBootstrapKeys, isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { runtimeAPI } from '../api/runtime-api';
import { describeFailure } from '../lib/publicApiClient';
import { reportActionFailure, reportLoadFailure } from '../utils/failureLog';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { isConsoleViewerRequest, requestReference } from '../utils/remoteSignInDeviceLabel';
import { OneTimeCodeField } from '../components/shared/OneTimeCodeField';
import { MobilePairingComputerSelector } from '../components/aglit/MobileComputerEmployees';
import { TwoFactorHeader } from '../components/shared/TwoFactorHeader';
import { getPublicChatAuthSessionId, getRemoteDeviceId, getRemoteSessionClientId, getRemoteUserEmail, getRemoteUserToken } from '../config/api';
import { browserAccountServerHeaders, browserAccountServerOrigin } from '../config/browserAccountServer';
import { fetchRemoteAuthenticatedAccountEmail } from '../utils/remoteAuthenticatedAccount';
import { authenticateRemoteSurface } from '../utils/remoteSurfaceAuthApi';
import { requestAccountDeviceApprovals, findAcceptedDevice, routeToAcceptedDevice,
  waitForAcceptedNativeScope, takePendingDeviceApproval, clearPendingDeviceApproval,
  listAccountApprovalTeams, commitAccountTeamApproval,
  type AccountApprovalTeam, type DeviceApprovalChallenge, type AcceptedDeviceApproval } from '../utils/accountDeviceApproval';

function ViewerReferences({ challenges }: { challenges: DeviceApprovalChallenge[] }) {
  if (!isConsoleViewerRequest() || !challenges.length) return null;
  return <p className="break-words text-sm">
    Match the request on the computer before approving.{' '}
    <strong>{challenges.map(item => requestReference(item.challengeId)).join(' · ')}</strong>
  </p>;
}

interface RemoteTwoFactorPageProps {
  embedded?: boolean; externalPublicKey?: string;
  onComplete?(result?: { sessionToken: string; sessionId: string; publicKeyBase64?: string }): void;
  onCancel?(): void;
}
const postToMobile = (message: Record<string, unknown>) => {
  const bridge = (window as any).ReactNativeWebView;
  if (typeof bridge?.postMessage === 'function') bridge.postMessage(JSON.stringify(message));
};

async function lookupVerificationAccount(current: () => boolean) {
  let signedOut = false;
  const email = await fetchRemoteAuthenticatedAccountEmail({
    isCurrent: current,
    onUnauthenticated: () => { signedOut = true; },
  });
  const accountOrigin = browserAccountServerOrigin();
  const hasSession = accountOrigin
    ? Object.keys(browserAccountServerHeaders(accountOrigin)).length > 0
    : Boolean(getPublicChatAuthSessionId() || getRemoteUserToken());
  return { email, signedOut: !email && (signedOut || !hasSession) };
}

function VerificationSignIn({ embedded, onSuccess, onCancel }: {
  embedded?: boolean; onSuccess(): void; onCancel(): void;
}) {
  return <div className={`flex ${embedded ? 'w-full' : 'safe-area-container min-h-screen'} flex-col items-center justify-center gap-4 bg-[var(--aglit-color-canvas)] p-4`}>
    <CompanyEmailLoginDialog isOpen userGlobal onSuccess={onSuccess} />
    <button type="button" onClick={onCancel} className="rounded-full border border-[var(--aglit-line-soft)] px-5 py-3 text-sm">Cancel</button>
  </div>;
}

/** The entered code identifies the accepting device; the old route cannot choose its issuer. */
function SingleDeviceVerification({ onComplete, onCancel, externalPublicKey, embedded }: RemoteTwoFactorPageProps) {
  const [stage, setStage] = useState<'loading' | 'sign-in' | 'entry' | 'connecting' | 'complete' | 'error' | 'cancelled'>('loading');
  const [challenges, setChallenges] = useState<DeviceApprovalChallenge[]>([]);
  const [code, setCode] = useState('');
  const [replacementScope, setReplacementScope] = useState<string | null>(null);
  const [fingerprint, setFingerprint] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const verificationInFlight = useRef<number | null>(null);
  const account = useRef<string | null>(null);
  const completed = useRef(onComplete); completed.current = onComplete;
  const cancelled = useRef(onCancel); cancelled.current = onCancel;
  const stageRef = useRef(stage); stageRef.current = stage;
  const initializedScope = useRef<string | null>(null);
  const destination = getRemoteDeviceId();
  const scope = JSON.stringify([destination, getRemoteUserEmail(), (window as any).__AGLIT_NATIVE_SESSION_SCOPE__]);
  const replacingIdentity = replacementScope === scope;
  const replacementFingerprint = fingerprint.toLowerCase().replace(/\s/g, '');
  const fingerprintReady = /^[a-f0-9]{64}$/.test(replacementFingerprint);

  const cancel = useCallback(() => {
    generation.current++; clearPendingDeviceApproval(); account.current = null;
    setCode(''); setChallenges([]); setError(''); setStage('cancelled');
    setReplacementScope(null); setFingerprint('');
    setBusy(false);
    // An explicit settings overlay owns its dismissal. Standalone and normal
    // bootstrap pages retain their existing route/native-back behavior below.
    if (cancelled.current) { cancelled.current(); return; }
    declineDeviceVerification(getRemoteDeviceId());
    // History may be empty or point to another challenged device. Clear the
    // scoped route first so reopening the native surface cannot restore it.
    useRemoteRouteStore.getState().replaceRoute({
      deviceId: null, view: 'home', sessionId: null, employeeId: null,
      sessionInitEmployeeId: null, mode: 'text',
    });
    if (typeof (window as any).ReactNativeWebView?.postMessage === 'function') {
      postToMobile({ type: 'mobileBackTapped' });
      return;
    }
    // Standalone verification documents have no app-shell route subscriber.
    window.location.replace('/');
  }, []);

  const finish = useCallback(async (approval: AcceptedDeviceApproval, current: () => boolean, replacementFingerprint?: string) => {
    await waitForAcceptedNativeScope(approval.deviceId, current);
    if (!current()) return;
    const nativeKeys = isNativeRemoteSessionContext() ? await getNativeRemoteBootstrapKeys() : null;
    if (!current()) return;
    if (getRemoteSessionClientId() !== approval.clientInstanceId)
      throw Error('The client identity changed. Request a new code.');
    const result = await runtimeAPI.authenticateAndCommitSecurityBootstrap({
      clientInstanceId: approval.clientInstanceId, authenticatedEmail: approval.account, replacementFingerprint,
      useSharedClientIdentity: !isNativeRemoteSessionContext(),
      externalSigningPublicKey: nativeKeys?.signingKeyInfo.publicKeyBase64 ?? externalPublicKey ?? null,
      externalSigningKeyAlgorithm: nativeKeys?.signingKeyInfo.algorithm,
      logPrefix: '[RemoteTwoFactor accepted device]',
      request: async (body, { requestNonce }) => {
        if (!current() || body.signingPublicKey !== approval.signingPublicKey ||
            body.encryptionPublicKey !== approval.encryptionPublicKey) throw Error('Approval identity changed.');
        return authenticateRemoteDevicePairing({ code: '', prepared: approval.prepared,
          binding: { deviceId: approval.deviceId, authenticatedEmail: approval.account,
            challengeId: approval.challengeId, clientInstanceId: approval.clientInstanceId,
            clientSigningPublicKey: body.signingPublicKey, clientEncryptionPublicKey: body.encryptionPublicKey },
          request: async pairing => {
            if (!current()) throw Error('Approval canceled.');
            const response = await authenticateRemoteSurface({ deviceId: approval.deviceId,
              includeRemoteSessionToken: false, bootstrapNonce: requestNonce,
              body: { ...body, deviceId: approval.deviceId, challengeId: approval.challengeId, pairing } });
            if (!current()) throw Error('Approval canceled.');
            if (!response.ok) throw Error('The accepted device could not finish verification. Request a new code.');
            return response.payload;
          },
        });
      },
    });
    if (!current()) return;
    if (!result?.bootstrap?.sessionId || !result.bootstrap.sessionToken) throw Error('The device did not finish verification.');
    clearPendingDeviceApproval(); setCode(''); setStage('complete');
    const value = { sessionId: result.bootstrap.sessionId, sessionToken: result.bootstrap.sessionToken,
      publicKeyBase64: approval.signingPublicKey };
    completed.current?.(value);
    postToMobile({ type: 'TWO_FACTOR_COMPLETE', deviceId: approval.deviceId, payload: value });
  }, [externalPublicKey]);

  useEffect(() => {
    if (initializedScope.current === scope && ['entry', 'complete', 'cancelled'].includes(stageRef.current)) return;
    initializedScope.current = scope;
    const epoch = ++generation.current;
    const controller = new AbortController();
    const current = () => generation.current === epoch && !controller.signal.aborted;
    setStage('loading'); setChallenges([]); setError('');
    setReplacementScope(null); setFingerprint('');
    void (async () => {
      const { email, signedOut } = await lookupVerificationAccount(current);
      if (!current()) return;
      if (signedOut) { setStage('sign-in'); return; }
      if (!email) throw Error('Could not check your Aglit sign-in. Try again.');
      account.current = email;
      const accepted = destination ? takePendingDeviceApproval(email, destination) : null;
      if (accepted) {
        setStage('connecting'); await finish(accepted, current); return;
      }
      const pending = await requestAccountDeviceApprovals(email, destination, current);
      if (current()) { setChallenges(pending); setStage('entry'); }
    })().catch(failure => {
      if (!current()) return;
      reportLoadFailure({ what: 'device-verification', reason: describeFailure(failure), deviceId: destination });
      clearPendingDeviceApproval(); setError(failure instanceof Error ? failure.message : 'Unable to request approval.'); setStage('error');
    });
    return () => { controller.abort(); generation.current++; };
  }, [scope, destination, finish, retry]);

  const submit = async (submittedCode = code) => {
    const email = account.current;
    const epoch = generation.current; const current = () => generation.current === epoch;
    if (!email || stage !== 'entry' || busy || verificationInFlight.current === epoch ||
        submittedCode.length !== 6 || (replacingIdentity && !fingerprintReady)) return;
    verificationInFlight.current = epoch;
    setBusy(true); setError('');
    try {
      const candidates = replacingIdentity ? challenges.filter(challenge => challenge.deviceId === destination) : challenges;
      const accepted = await findAcceptedDevice(email, candidates, submittedCode, current);
      if (!current()) return;
      setStage('connecting');
      if (accepted.deviceId !== destination) { routeToAcceptedDevice(accepted); return; }
      await finish(accepted, current, replacingIdentity ? replacementFingerprint : undefined);
    } catch (failure) {
      if (current()) {
        reportActionFailure({ what: 'verify-device-code', reason: describeFailure(failure), deviceId: destination });
        setStage('entry');
        if ((failure as { code?: string } | null)?.code === 'device_identity_replacement_required') {
          setReplacementScope(scope); setCode('');
          setError('The saved computer identity changed. Check the original computer and request a new code.');
        } else {
          if (replacingIdentity) setCode('');
          setError(failure instanceof Error ? failure.message : 'Unable to verify the code.');
        }
      }
    } finally {
      if (verificationInFlight.current === epoch) verificationInFlight.current = null;
      if (current()) setBusy(false);
    }
  };

  const teams = [...new Set(challenges.flatMap(challenge => challenge.teamLabel ? [challenge.teamLabel] : []))];
  const hasUnlabeledDevices = challenges.some(challenge => !challenge.teamLabel);

  if (stage === 'sign-in') return <VerificationSignIn embedded={embedded} onSuccess={() => setRetry(value => value + 1)} onCancel={cancel} />;

  return <div className={`flex ${embedded ? 'w-full' : 'safe-area-container min-h-screen'} items-center justify-center bg-[var(--aglit-color-canvas)] px-4 py-8 text-[var(--aglit-color-text)]`}>
    <form data-aglit-auth-challenge={stage === 'entry' ? 'true' : undefined}
      className="w-full max-w-md space-y-6 rounded-3xl border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] p-8"
      onSubmit={event => { event.preventDefault(); void submit(); }}>
      <TwoFactorHeader title={stage === 'complete' ? 'Device verified' : 'Verify this device'}
        description="Approve sign-in on an available computer, then enter its security code. Aglit connects to the computer that approved." />
      {['loading', 'entry', 'error'].includes(stage) && !busy && <MobilePairingComputerSelector />}
      {window.location.hostname === 'console.dev.aglit.ai' && stage !== 'complete' && <p className="text-sm text-[var(--aglit-color-secondary)]">
        Using local Dev? Run <code>aglit-dev console</code> on your enrolled Dev computer to open Console with its Desktop sign-in in the agent Chrome profile.
      </p>}
      {teams.length > 0 && <section className="space-y-1 text-sm text-[var(--aglit-color-secondary)]" aria-label="Teams receiving approval requests">
        <p className="font-medium text-[var(--aglit-color-text)]">{teams.length === 1 ? 'Team receiving the request' : 'Teams receiving the request'}</p>
        <ul className="space-y-1 break-words">
          {teams.map(team => <li key={team}>{team}</li>)}
          {hasUnlabeledDevices && <li>Other eligible computers</li>}
        </ul>
      </section>}
      {stage === 'entry' && <ViewerReferences challenges={challenges} />}
      {stage === 'entry' && <OneTimeCodeField inputId="device-approval-code" label="Security code" value={code}
        onChange={value => {
          const nextCode = value.replace(/\D/g, '').slice(0, 6);
          if (nextCode === code) return;
          setCode(nextCode); setError('');
          if (nextCode.length === 6 && isNativeRemoteSessionContext() && !replacingIdentity) void submit(nextCode);
        }}
        disabled={busy} resendDisabled={busy} resending={busy}
        resendLabel="Send new code" resendPendingLabel="Sending…"
        onResend={() => {
          if (!account.current || busy || verificationInFlight.current === generation.current) return;
          const epoch = generation.current; const current = () => generation.current === epoch;
          setBusy(true); setCode('');
          void requestAccountDeviceApprovals(account.current, destination, current, true,
            replacingIdentity && destination ? [destination] : undefined)
            .then(value => { if (current()) { setChallenges(value); setError(''); } })
            .catch(failure => {
              if (!current()) return;
              reportActionFailure({ what: 'request-device-code', reason: describeFailure(failure), deviceId: destination });
              setError(failure instanceof Error ? failure.message : 'Unable to request a new code.');
            })
            .finally(() => { if (current()) setBusy(false); });
        }} />}
      {stage === 'entry' && replacingIdentity && <label className="block space-y-2 text-sm text-[var(--aglit-color-text)]">
        <span className="font-medium">Computer fingerprint</span>
        <span className="block text-xs text-[var(--aglit-color-secondary)]">Copy the fingerprint from Anywhere Access on the original computer.</span>
        <input type="text" aria-label="Computer fingerprint" value={fingerprint} onChange={event => setFingerprint(event.target.value)}
          disabled={busy} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={100}
          className="w-full rounded-lg border border-[var(--aglit-line-soft)] p-2 font-mono text-sm" />
      </label>}
      {error && <p role="alert" className="text-sm text-[var(--aglit-color-danger)]">{error}</p>}
      {error === noApprovalDevicesMessage && account.current && <TeamApprovalRecovery account={account.current} onDeleted={() => setRetry(value => value + 1)} />}
      {stage === 'cancelled' && <p role="status">Sign-in canceled.</p>}
      {stage === 'complete' && <CheckCircle2 className="mx-auto text-[var(--aglit-color-success)]" />}
      {(stage === 'loading' || stage === 'connecting') && <div role="status" className="flex items-center gap-3 text-sm text-[var(--aglit-color-secondary)]">
        <Loader2 className="h-5 w-5 animate-spin" />{stage === 'connecting' ? 'Verifying the accepting device…' : 'Requesting device approval…'}
      </div>}
      <div className="flex justify-end gap-3">
        {stage !== 'complete' && stage !== 'cancelled' && <button type="button" disabled={busy || stage === 'connecting'} onClick={cancel}
          className="rounded-full border border-[var(--aglit-line-soft)] px-5 py-3 text-sm disabled:opacity-50">Cancel</button>}
        {stage === 'entry' && <button type="submit" disabled={busy || code.length !== 6 || (replacingIdentity && !fingerprintReady)}
          className="rounded-full bg-[var(--aglit-color-primary)] px-5 py-3 text-sm text-[var(--aglit-color-on-primary)] disabled:opacity-50">{busy ? 'Verifying…' : replacingIdentity ? 'Verify replacement' : 'Verify and connect'}</button>}
        {stage === 'error' && <button type="button" onClick={() => setRetry(value => value + 1)}
          className="rounded-full bg-[var(--aglit-color-primary)] px-5 py-3 text-sm text-[var(--aglit-color-on-primary)]">Try again</button>}
      </div>
    </form>
  </div>;
}

type PendingTeam = AccountApprovalTeam & { pendingDevices: string[] };
type SavedApproval = Awaited<ReturnType<typeof commitAccountTeamApproval>>;
type TeamPrompt = { team: PendingTeam; challenges: DeviceApprovalChallenge[] };

function AccountTeamVerification({ onComplete, onCancel, embedded }: RemoteTwoFactorPageProps) {
  const [prompt, setPrompt] = useState<TeamPrompt | null>(null);
  const [stage, setStage] = useState<'loading' | 'sign-in' | 'requesting' | 'entry' | 'opening' | 'error' | 'cancelled'>('loading');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const account = useRef<string | null>(null);
  const remaining = useRef<PendingTeam[]>([]);
  const approvals = useRef<SavedApproval[]>([]);
  const verifyingNow = useRef(false);
  const completed = useRef(onComplete); completed.current = onComplete;
  const destination = getRemoteDeviceId();
  const scope = JSON.stringify([destination, getRemoteUserEmail(), (window as any).__AGLIT_NATIVE_SESSION_SCOPE__]);

  const openApp = useCallback(async (current: () => boolean) => {
    const preferred = approvals.current.find(approval => approval.deviceId === destination)
      ?? approvals.current.find(approval => destination && approval.enrolledDeviceIds.has(destination))
      ?? approvals.current[0];
    setStage('opening');
    await preferred?.activate?.();
    if (!current()) return;
    clearPendingDeviceApproval();
    const result = preferred && { sessionId: preferred.sessionId, sessionToken: preferred.sessionToken,
      publicKeyBase64: preferred.publicKeyBase64 };
    if (completed.current) completed.current(result);
    else window.location.replace('/');
    if (preferred) postToMobile({ type: 'TWO_FACTOR_COMPLETE', deviceId: preferred.deviceId, payload: result });
  }, [destination]);

  const requestTeam = useCallback(async (email: string, team: PendingTeam, current: () => boolean, reset = false) => {
    setStage('requesting'); setPrompt({ team, challenges: [] }); setCode(''); setError('');
    try {
      const challenges = await requestAccountDeviceApprovals(email, destination, current, reset, team.pendingDevices);
      if (!current()) return;
      setPrompt({ team, challenges });
    } catch (failure) {
      if (!current()) return;
      reportActionFailure({ what: 'request-team-code', reason: `team ${team.teamId}: ${describeFailure(failure)}`, deviceId: destination });
      setError(failure instanceof Error ? failure.message : 'Could not request a security code.');
    }
    if (current()) setStage('entry');
  }, [destination]);

  useEffect(() => {
    const epoch = ++generation.current;
    const current = () => generation.current === epoch;
    account.current = null; approvals.current = []; remaining.current = []; verifyingNow.current = false;
    setPrompt(null); setStage('loading'); setCode(''); setError(''); setVerifying(false);
    void (async () => {
      const { email, signedOut } = await lookupVerificationAccount(current);
      if (!current()) return;
      if (signedOut) { setStage('sign-in'); return; }
      if (!email) throw Error('Could not check your Aglit sign-in. Try again.');
      account.current = email;
      const teams = await listAccountApprovalTeams(email, destination, current);
      if (!current()) return;
      if (!teams.length) throw Error(noApprovalDevicesMessage);
      remaining.current = teams.filter(team => !team.verified)
        .sort((a, b) => Number(Boolean(destination && b.deviceIds.includes(destination))) -
          Number(Boolean(destination && a.deviceIds.includes(destination))))
        .map(team => ({ ...team, pendingDevices: team.deviceIds }));
      const next = remaining.current[0];
      if (next) await requestTeam(email, next, current);
      else await openApp(current);
    })().catch(failure => {
      if (!current()) return;
      reportLoadFailure({ what: 'team-verification', reason: describeFailure(failure), deviceId: destination });
      setStage('error'); setError(failure instanceof Error ? failure.message : 'Could not load your teams.');
    });
    return () => { generation.current++; };
  }, [scope, destination, requestTeam, openApp, retry]);

  const verify = async (submittedCode = code) => {
    const email = account.current;
    if (!email || stage !== 'entry' || verifyingNow.current || submittedCode.length !== 6 || !prompt?.challenges.length) return;
    const epoch = generation.current;
    const current = () => generation.current === epoch;
    verifyingNow.current = true;
    setVerifying(true); setError('');
    try {
      const accepted = await findAcceptedDevice(email, prompt.challenges, submittedCode, current);
      const saved = await commitAccountTeamApproval(accepted, prompt.team.teamId, current);
      if (!current()) return;
      approvals.current.push(saved);
      window.dispatchEvent(new Event('aglit:team-device-verified'));
      // A scoped visit can open its verified destination without waiting for
      // other computers in the account to approve this browser as well.
      if (destination && saved.enrolledDeviceIds.has(destination)) {
        await openApp(current);
        return;
      }
      // Only computers that issued a challenge can still need a code in this round.
      // The signed enrollment may already cover other computers in the team.
      const pendingDevices = [...new Set(prompt.challenges.map(challenge => challenge.deviceId))]
        .filter(id => !saved.enrolledDeviceIds.has(id));
      if (pendingDevices.length) remaining.current[0] = { ...prompt.team, pendingDevices };
      else {
        remaining.current.shift();
        if (destination && prompt.team.deviceIds.includes(destination)) {
          remaining.current = [];
          throw Error('The selected computer could not be verified. Bring it online and try again.');
        }
      }
      const next = remaining.current[0];
      if (next) await requestTeam(email, next, current);
      else await openApp(current);
    } catch (failure) {
      if (current()) {
        reportActionFailure({ what: 'verify-team-code', reason: `team ${prompt.team.teamId}: ${describeFailure(failure)}`, deviceId: destination });
        setStage(remaining.current.length ? 'entry' : 'error');
        setError(failure instanceof Error ? failure.message : 'Could not verify this team.');
      }
    } finally {
      if (current()) { verifyingNow.current = false; setVerifying(false); }
    }
  };

  const cancel = () => {
    const epoch = ++generation.current;
    const current = () => generation.current === epoch;
    clearPendingDeviceApproval(); setCode(''); setPrompt(null); setError(''); setStage('cancelled');
    if (onCancel) { onCancel(); return; }
    if (approvals.current.some(approval => !destination || approval.enrolledDeviceIds.has(destination))) {
      void openApp(current).catch(failure => {
        if (!current()) return;
        reportActionFailure({ what: 'open-verified-computer', reason: describeFailure(failure), deviceId: destination });
        setStage('error'); setError(failure instanceof Error ? failure.message : 'Could not open the verified computer.');
      });
      return;
    }
    declineDeviceVerification(destination);
    useRemoteRouteStore.getState().replaceRoute({
      deviceId: null, view: 'home', sessionId: null, employeeId: null, sessionInitEmployeeId: null, mode: 'text',
    });
    if (isNativeRemoteSessionContext()) postToMobile({ type: 'mobileBackTapped' });
    else window.location.replace('/');
  };

  if (stage === 'sign-in') return <VerificationSignIn embedded={embedded} onSuccess={() => setRetry(value => value + 1)} onCancel={cancel} />;

  const waiting = stage === 'loading' || stage === 'requesting' || stage === 'opening';
  return <div className={`flex ${embedded ? 'w-full' : 'safe-area-container min-h-screen'} items-center justify-center bg-[var(--aglit-color-canvas)] px-4 py-8 text-[var(--aglit-color-text)]`}>
    <form data-aglit-auth-challenge={stage === 'entry' ? 'true' : undefined}
      className="w-full max-w-md space-y-6 rounded-3xl border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-surface)] p-8"
      onSubmit={event => { event.preventDefault(); void verify(); }}>
      <TwoFactorHeader title="Verify this device"
        description="Approve sign-in on a computer from this team, then enter its security code." />
      {stage !== 'opening' && stage !== 'cancelled' && !verifying && <MobilePairingComputerSelector />}
      {prompt && <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 break-words text-sm text-[var(--aglit-color-secondary)]">
        <span className="min-w-0">Team: <strong className="font-medium text-[var(--aglit-color-text)]">{prompt.team.label}</strong></span>
        {prompt.team.ownerEmail && <span className="min-w-0">Admin: <strong className="font-medium text-[var(--aglit-color-text)]">{prompt.team.ownerEmail}</strong></span>}
      </p>}
      {stage === 'entry' && prompt && <ViewerReferences challenges={prompt.challenges} />}
      {stage === 'entry' && prompt && <OneTimeCodeField inputId="team-approval-code" label="Security code" value={code}
        onChange={value => {
          const nextCode = value.replace(/\D/g, '').slice(0, 6);
          if (nextCode === code) return;
          setCode(nextCode); setError('');
          if (nextCode.length === 6) void verify(nextCode);
        }}
        disabled={verifying || !prompt.challenges.length} resendDisabled={verifying}
        resendLabel={prompt.challenges.length ? 'Send new code' : 'Request code'}
        resendPendingLabel="Sending…"
        onResend={() => {
          const email = account.current, epoch = generation.current;
          if (email && !verifyingNow.current) void requestTeam(email, prompt.team, () => generation.current === epoch, true);
        }} />}
      {waiting && <div role="status" className="flex items-center gap-3 text-sm text-[var(--aglit-color-secondary)]">
        <Loader2 className="h-5 w-5 animate-spin" />
        {stage === 'loading' ? 'Loading teams…' : stage === 'requesting' ? 'Requesting device approval…' : 'Opening Aglit…'}
      </div>}
      {error && <p role="alert" className="text-sm text-[var(--aglit-color-danger)]">{error}</p>}
      {error === noApprovalDevicesMessage && account.current && <TeamApprovalRecovery account={account.current} teamId={prompt?.team.teamId} onDeleted={() => setRetry(value => value + 1)} />}
      {stage === 'cancelled' && <p role="status">Sign-in canceled.</p>}
      {stage !== 'cancelled' && <div className="flex justify-end gap-3">
        <button type="button" disabled={verifying || stage === 'opening'} onClick={cancel}
          className="rounded-full border border-[var(--aglit-line-soft)] px-5 py-3 text-sm disabled:opacity-50">Cancel</button>
        {stage === 'entry' && <button type="submit" disabled={verifying || code.length !== 6 || !prompt?.challenges.length}
          className="rounded-full bg-[var(--aglit-color-primary)] px-5 py-3 text-sm text-[var(--aglit-color-on-primary)] disabled:opacity-50">{verifying ? 'Verifying…' : 'Verify'}</button>}
        {stage === 'error' && <button type="button" onClick={() => setRetry(value => value + 1)}
          className="rounded-full bg-[var(--aglit-color-primary)] px-5 py-3 text-sm text-[var(--aglit-color-on-primary)]">Try again</button>}
      </div>}
    </form>
  </div>;
}

export function RemoteTwoFactorPage(props: RemoteTwoFactorPageProps) {
  // While this phone waits for a code it must not reveal sign-in codes itself.
  useEffect(() => {
    const post = (active: boolean) => postToMobile({ type: 'deviceVerificationActive', active });
    post(true);
    const renew = setInterval(() => post(true), 60_000);
    return () => { clearInterval(renew); post(false); };
  }, []);
  // Older installed WebViews can finish their original selected-device pairing.
  return !isNativeRemoteSessionContext() || (window as any).__AGLIT_NATIVE_TEAM_APPROVAL_VERSION__ === 1
    ? <AccountTeamVerification {...props} />
    : <SingleDeviceVerification {...props} />;
}
