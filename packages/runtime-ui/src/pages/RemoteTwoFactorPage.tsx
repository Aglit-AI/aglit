import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, CheckCircle2 } from 'lucide-react';
import { authenticateRemoteDevicePairing } from '@aglit-ai/public-api-client/browser-device-identity';
import { getNativeRemoteBootstrapKeys, isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { runtimeAPI } from '../api/runtime-api';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { OneTimeCodeField } from '../components/shared/OneTimeCodeField';
import { TwoFactorHeader } from '../components/shared/TwoFactorHeader';
import { getRemoteDeviceId, getRemoteSessionClientId, getRemoteUserEmail } from '../config/api';
import { fetchRemoteAuthenticatedAccountEmail } from '../utils/remoteAuthenticatedAccount';
import { authenticateRemoteSurface } from '../utils/remoteSurfaceAuthApi';
import { requestAccountDeviceApprovals, findAcceptedDevice, routeToAcceptedDevice,
  waitForAcceptedNativeScope, takePendingDeviceApproval, clearPendingDeviceApproval,
  type DeviceApprovalChallenge, type AcceptedDeviceApproval } from '../utils/accountDeviceApproval';

interface RemoteTwoFactorPageProps {
  targetDeviceName?: string; externalPublicKey?: string;
  onComplete?(result: { sessionToken: string; sessionId: string; publicKeyBase64?: string }): void;
  onCancel?(): void;
}
const postToMobile = (message: Record<string, unknown>) => {
  const bridge = (window as any).ReactNativeWebView;
  if (typeof bridge?.postMessage === 'function') bridge.postMessage(JSON.stringify(message));
};

/** The entered code identifies the accepting device; the old route cannot choose its issuer. */
export function RemoteTwoFactorPage({ onComplete, onCancel, externalPublicKey }: RemoteTwoFactorPageProps) {
  const [stage, setStage] = useState<'loading' | 'entry' | 'connecting' | 'complete' | 'error' | 'cancelled'>('loading');
  const [challenges, setChallenges] = useState<DeviceApprovalChallenge[]>([]);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const account = useRef<string | null>(null);
  const completed = useRef(onComplete); completed.current = onComplete;
  const cancelled = useRef(onCancel); cancelled.current = onCancel;
  const stageRef = useRef(stage); stageRef.current = stage;
  const initializedScope = useRef<string | null>(null);
  const destination = getRemoteDeviceId();
  const scope = JSON.stringify([destination, getRemoteUserEmail(), (window as any).__AGLIT_NATIVE_SESSION_SCOPE__]);

  const cancel = useCallback(() => {
    generation.current++; clearPendingDeviceApproval(); account.current = null;
    setCode(''); setChallenges([]); setError(''); setStage('cancelled');
    setBusy(false);
    // An explicit settings overlay owns its dismissal. Standalone and normal
    // bootstrap pages retain their existing route/native-back behavior below.
    if (cancelled.current) { cancelled.current(); return; }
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

  const finish = useCallback(async (approval: AcceptedDeviceApproval, current: () => boolean) => {
    await waitForAcceptedNativeScope(approval.deviceId, current);
    if (!current()) return;
    const nativeKeys = isNativeRemoteSessionContext() ? await getNativeRemoteBootstrapKeys() : null;
    if (!current()) return;
    if (getRemoteSessionClientId() !== approval.clientInstanceId)
      throw Error('The client identity changed. Request a new code.');
    const result = await runtimeAPI.authenticateAndCommitSecurityBootstrap({
      clientInstanceId: approval.clientInstanceId, authenticatedEmail: approval.account,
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
    void (async () => {
      const email = await fetchRemoteAuthenticatedAccountEmail({ isCurrent: current });
      if (!current()) return;
      if (!email) throw Error('Sign in to Aglit before approving this device.');
      account.current = email;
      const accepted = destination ? takePendingDeviceApproval(email, destination) : null;
      if (accepted) {
        setStage('connecting'); await finish(accepted, current); return;
      }
      const pending = await requestAccountDeviceApprovals(email, destination, current);
      if (current()) { setChallenges(pending); setStage('entry'); }
    })().catch(failure => {
      if (current()) { clearPendingDeviceApproval(); setError(failure instanceof Error ? failure.message : 'Unable to request approval.'); setStage('error'); }
    });
    return () => { controller.abort(); generation.current++; };
  }, [scope, destination, finish, retry]);

  const submit = async () => {
    if (busy || code.length !== 6 || !account.current) return;
    const epoch = generation.current; const current = () => generation.current === epoch;
    setBusy(true); setError('');
    try {
      const accepted = await findAcceptedDevice(account.current, challenges, code, current);
      if (!current()) return;
      setStage('connecting');
      if (accepted.deviceId !== destination) { routeToAcceptedDevice(accepted); return; }
      await finish(accepted, current);
    } catch (failure) {
      if (current()) { setStage('entry'); setError(failure instanceof Error ? failure.message : 'Unable to verify the code.'); }
    } finally { if (current()) setBusy(false); }
  };

  const teams = [...new Set(challenges.flatMap(challenge => challenge.teamLabel ? [challenge.teamLabel] : []))];
  const hasUnlabeledDevices = challenges.some(challenge => !challenge.teamLabel);

  return <div className="safe-area-container flex min-h-screen items-center justify-center bg-[#fbfbfc] px-4 py-8 text-neutral-950">
    <form data-aglit-auth-challenge={stage === 'entry' ? 'true' : undefined}
      className="w-full max-w-md space-y-6 rounded-3xl border border-neutral-200 bg-white p-8"
      onSubmit={event => { event.preventDefault(); void submit(); }}>
      <TwoFactorHeader title={stage === 'complete' ? 'Device verified' : 'Verify this device'}
        description="Approve sign-in on an available computer, then enter its security code. Aglit connects to the computer that approved." />
      {teams.length > 0 && <section className="space-y-1 text-sm text-neutral-600" aria-label="Teams receiving approval requests">
        <p className="font-medium text-neutral-950">{teams.length === 1 ? 'Team receiving the request' : 'Teams receiving the request'}</p>
        <ul className="space-y-1 break-words">
          {teams.map(team => <li key={team}>{team}</li>)}
          {hasUnlabeledDevices && <li>Other eligible computers</li>}
        </ul>
      </section>}
      {stage === 'entry' && <OneTimeCodeField inputId="device-approval-code" label="Security code" value={code}
        onChange={value => { setCode(value.replace(/\D/g, '').slice(0, 6)); setError(''); }}
        disabled={busy} resendDisabled={busy} resending={busy}
        resendLabel="Send new code" resendPendingLabel="Sending…"
        onResend={() => {
          if (!account.current || busy) return;
          const epoch = generation.current; const current = () => generation.current === epoch;
          setBusy(true); setCode('');
          void requestAccountDeviceApprovals(account.current, destination, current, true)
            .then(value => { if (current()) { setChallenges(value); setError(''); } })
            .catch(failure => { if (current()) setError(failure instanceof Error ? failure.message : 'Unable to request a new code.'); })
            .finally(() => { if (current()) setBusy(false); });
        }}
        labelClassName="text-neutral-500" resendClassName="text-neutral-600"
        inputClassName="border-neutral-200 bg-neutral-50 text-neutral-950" />}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {stage === 'cancelled' && <p role="status">Sign-in canceled.</p>}
      {stage === 'complete' && <CheckCircle2 className="mx-auto text-emerald-600" />}
      {(stage === 'loading' || stage === 'connecting') && <div role="status" className="flex items-center gap-3 text-sm text-neutral-600">
        <Loader2 className="h-5 w-5 animate-spin" />{stage === 'connecting' ? 'Verifying the accepting device…' : 'Requesting device approval…'}
      </div>}
      <div className="flex justify-end gap-3">
        {stage !== 'complete' && stage !== 'cancelled' && <button type="button" disabled={busy || stage === 'connecting'} onClick={cancel}
          className="rounded-full border border-neutral-200 px-5 py-3 text-sm disabled:opacity-50">Cancel</button>}
        {stage === 'entry' && <button type="submit" disabled={busy || code.length !== 6}
          className="rounded-full bg-neutral-950 px-5 py-3 text-sm text-white disabled:opacity-50">{busy ? 'Verifying…' : 'Verify and connect'}</button>}
        {stage === 'error' && <button type="button" onClick={() => setRetry(value => value + 1)}
          className="rounded-full bg-neutral-950 px-5 py-3 text-sm text-white">Try again</button>}
      </div>
    </form>
  </div>;
}
