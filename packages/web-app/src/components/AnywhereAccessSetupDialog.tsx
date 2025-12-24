import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { APP_CHAT_BASE_URL } from '../config';
import {
  generateEncryptionKeyPair,
  storeEncryptionKeyPair,
} from '../utils/requestEncryption';
import {
  generateKeyPair,
  isEd25519Supported,
  storeKeyPair,
} from '../utils/requestSigning';
import {
  getRemoteSessionToken,
  setRemoteSessionId,
  setRemoteSessionToken,
} from '../utils/remoteSessionApi';
import { Loader2, Sparkles, X } from './icons';

interface TwoFactorChallengePayload {
  challengeId: string;
  deviceLabel: string;
  userAgentSummary: string | null;
  createdAt: string;
  expiresAt: string;
}

interface AnywhereAccessSetupDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onComplete: () => void;
  userEmail?: string | null;
  screenshotSrc?: string;
}

const CLIENT_INSTANCE_STORAGE_KEY = 'aglit.remoteSession.clientId';
const TWO_FACTOR_CODE_LENGTH = 6;

const buildDefaultDeviceLabel = (): string => {
  if (typeof navigator === 'undefined') {
    return 'Remote Device';
  }

  const userAgent = navigator.userAgent ?? '';
  const platformSource =
    (navigator as any).userAgentData?.platform ?? navigator.platform ?? navigator.userAgent ?? '';

  const mapPlatformLabel = (platform: string): string | null => {
    const value = platform.toLowerCase();
    if (value.includes('mac')) return 'Mac';
    if (value.includes('win')) return 'Windows';
    if (value.includes('iphone')) return 'iPhone';
    if (value.includes('ipad')) return 'iPad';
    if (value.includes('ipod')) return 'iOS';
    if (value.includes('android')) return 'Android';
    if (value.includes('linux')) return 'Linux';
    if (value.includes('cros')) return 'ChromeOS';
    return platform.trim() || null;
  };

  const detectBrowserLabel = (ua: string): string | null => {
    const value = ua.toLowerCase();
    if (value.includes('edg/')) return 'Edge';
    if (value.includes('crios/')) return 'Chrome iOS';
    if (value.includes('fxios/')) return 'Firefox iOS';
    if (value.includes('firefox/')) return 'Firefox';
    if (value.includes('chrome/')) return 'Chrome';
    if (value.includes('safari/')) return 'Safari';
    if (value.includes('opera') || value.includes('opr/')) return 'Opera';
    return null;
  };

  const platformLabel =
    typeof platformSource === 'string' && platformSource.trim().length > 0
      ? mapPlatformLabel(platformSource.trim())
      : null;
  const browserLabel = detectBrowserLabel(userAgent);

  const parts = [platformLabel, browserLabel].filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0
  );

  const unique = Array.from(new Set(parts));
  return unique.length > 0 ? unique.join(' · ') : 'Remote Device';
};

const getClientInstanceId = (): string => {
  if (typeof window === 'undefined') {
    return '';
  }
  try {
    const existing = window.localStorage.getItem(CLIENT_INSTANCE_STORAGE_KEY);
    if (existing && existing.trim().length > 0) {
      return existing.trim();
    }
  } catch {
    // ignore
  }
  const next = crypto.randomUUID();
  try {
    window.localStorage.setItem(CLIENT_INSTANCE_STORAGE_KEY, next);
  } catch {
    // ignore
  }
  return next;
};

const buildRemoteChatAuthUrl = (): string => {
  const base = APP_CHAT_BASE_URL.replace(/\/$/, '');
  return `${base}/remote-access/user/api/chats/auth`;
};

export function AnywhereAccessSetupDialog({
  isOpen,
  onClose,
  onComplete,
  userEmail,
  screenshotSrc,
}: AnywhereAccessSetupDialogProps) {
  const [showTwoFactor, setShowTwoFactor] = useState(false);
  const [challenge, setChallenge] = useState<TwoFactorChallengePayload | null>(null);
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [twoFactorDeviceLabel, setTwoFactorDeviceLabel] = useState(buildDefaultDeviceLabel);
  const [twoFactorError, setTwoFactorError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [isRequestingNewCode, setIsRequestingNewCode] = useState(false);
  const deviceLabelRef = useRef(twoFactorDeviceLabel);
  const clientInstanceId = useMemo(() => getClientInstanceId(), []);

  useEffect(() => {
    if (!isOpen) {
      setShowTwoFactor(false);
      setChallenge(null);
      setTwoFactorCode('');
      setTwoFactorError(null);
      setIsLoading(false);
      setIsVerifying(false);
      setIsRequestingNewCode(false);
      return;
    }
    setTwoFactorDeviceLabel(buildDefaultDeviceLabel());
  }, [isOpen]);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    if (isOpen) {
      document.body.style.overflow = 'hidden';
      return;
    }
    document.body.style.overflow = '';
  }, [isOpen]);

  const requestChallenge = useCallback(async () => {
    try {
      setIsLoading(true);
      setTwoFactorError(null);

      const headers: Record<string, string> = {
        'X-Requested-With': 'XMLHttpRequest',
        'Cache-Control': 'no-cache',
      };

      if (clientInstanceId) {
        headers['X-Aglit-Client-Instance'] = clientInstanceId;
      }

      const label = (deviceLabelRef.current || '').trim();
      headers['X-Aglit-Device-Label'] = label.length > 0 ? label : buildDefaultDeviceLabel();

      const existingToken = getRemoteSessionToken();
      if (existingToken) {
        headers['X-Aglit-Remote-Session'] = existingToken;
      }

      const response = await fetch(buildRemoteChatAuthUrl(), {
        method: 'GET',
        credentials: 'include',
        headers,
      });

      const payload = await response.json().catch(() => null);

      if (payload?.authenticated) {
        setChallenge(null);
        setTwoFactorError(null);
        onComplete();
        onClose();
        return;
      }

      if (payload?.requiresTwoFactor && payload?.challenge) {
        setChallenge(payload.challenge as TwoFactorChallengePayload);
        if (payload.challenge?.deviceLabel) {
          setTwoFactorDeviceLabel(payload.challenge.deviceLabel);
          deviceLabelRef.current = payload.challenge.deviceLabel;
        }
        return;
      }

      setTwoFactorError('Unable to start verification. Please try again.');
    } catch (error) {
      console.warn('[AnywhereAccess] Failed to request 2FA challenge:', error);
      setTwoFactorError('Failed to connect. Check your desktop app and try again.');
    } finally {
      setIsLoading(false);
    }
  }, [clientInstanceId, onClose, onComplete]);

  useEffect(() => {
    if (isOpen) {
      void requestChallenge();
    }
  }, [isOpen, requestChallenge]);

  const handleOpenTwoFactor = useCallback(() => {
    if (!showTwoFactor) {
      setShowTwoFactor(true);
      void requestChallenge();
      return;
    }
    if (!challenge) {
      void requestChallenge();
    }
  }, [challenge, requestChallenge, showTwoFactor]);

  const handleTwoFactorCodeChange = useCallback((value: string) => {
    const digits = value.replace(/\D/g, '').slice(0, TWO_FACTOR_CODE_LENGTH);
    setTwoFactorCode(digits);
    setTwoFactorError(null);
  }, []);

  const handleTwoFactorDeviceLabelChange = useCallback((value: string) => {
    setTwoFactorDeviceLabel(value);
    deviceLabelRef.current = value;
  }, []);

  const handleResend = useCallback(async () => {
    setIsRequestingNewCode(true);
    setTwoFactorCode('');
    setTwoFactorError(null);
    await requestChallenge();
    setIsRequestingNewCode(false);
  }, [requestChallenge]);

  const handleSubmit = useCallback(async () => {
    if (!challenge?.challengeId) {
      setTwoFactorError('Request a verification code first.');
      return;
    }
    if (twoFactorCode.trim().length !== TWO_FACTOR_CODE_LENGTH) {
      setTwoFactorError('Enter the 6-digit code shown on your desktop.');
      return;
    }
    if (!userEmail) {
      setTwoFactorError('Sign in to complete verification.');
      return;
    }

    try {
      setIsVerifying(true);
      setTwoFactorError(null);

      const resolvedLabel =
        deviceLabelRef.current?.trim().length > 0
          ? deviceLabelRef.current.trim()
          : buildDefaultDeviceLabel();

      const encryptionKeys = await generateEncryptionKeyPair();

      const signingSupported = await isEd25519Supported();
      if (!signingSupported) {
        setTwoFactorError('Request signing is required in this browser.');
        setIsVerifying(false);
        return;
      }

      const signingKeys = await generateKeyPair();
      const signingPublicKey = signingKeys.publicKeyBase64;
      const signingPrivateKey = signingKeys.privateKey;

      const response = await fetch(buildRemoteChatAuthUrl(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        credentials: 'include',
        body: JSON.stringify({
          challengeId: challenge.challengeId,
          code: twoFactorCode.trim(),
          deviceLabel: resolvedLabel,
          clientInstanceId,
          signingPublicKey,
          encryptionPublicKey: encryptionKeys.publicKeyBase64,
        }),
      });

      const payload = await response.json().catch(() => null);

      if (!payload?.authenticated || !payload?.sessionId || !payload?.sessionToken) {
        const errorMessage =
          payload?.message ||
          payload?.error ||
          'Unable to verify the code. Please try again.';
        setTwoFactorError(errorMessage);
        setIsVerifying(false);
        return;
      }

      const sessionId = String(payload.sessionId);
      const sessionToken = String(payload.sessionToken);
      setRemoteSessionId(sessionId);
      setRemoteSessionToken(sessionToken);

      await storeKeyPair(sessionId, userEmail, signingPrivateKey, signingPublicKey);

      if (!payload.serverEncryptionPublicKey) {
        setTwoFactorError('Server did not provide encryption key material.');
        setIsVerifying(false);
        return;
      }

      await storeEncryptionKeyPair(
        sessionId,
        userEmail,
        encryptionKeys.privateKey,
        encryptionKeys.publicKeyBase64,
        { serverPublicKeyBase64: payload.serverEncryptionPublicKey }
      );

      setTwoFactorCode('');
      setTwoFactorError(null);
      onComplete();
      onClose();
    } catch (error) {
      console.warn('[AnywhereAccess] 2FA verification failed:', error);
      setTwoFactorError('Unable to verify the code. Check your connection and try again.');
    } finally {
      setIsVerifying(false);
    }
  }, [challenge, clientInstanceId, onClose, onComplete, twoFactorCode, userEmail]);

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 backdrop-blur-sm px-4 py-8"
      role="dialog"
      aria-modal="true"
    >
      <div className="relative w-full max-w-4xl overflow-hidden rounded-3xl border border-slate-800/70 bg-slate-950 text-slate-100 shadow-[0_30px_80px_rgba(0,0,0,0.45)]">
        <div className="flex items-center justify-between border-b border-slate-800/70 px-6 py-4">
          <div className="flex items-center gap-3">
            <Sparkles className="h-4 w-4 text-sky-300" />
            <div>
              <h2 className="text-lg font-semibold">Enable Anywhere Access</h2>
              <p className="text-xs text-slate-400">
                Finish setup on your desktop, then verify this device.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-slate-700/70 bg-slate-900/70 p-2 text-slate-400 transition hover:border-slate-500 hover:text-slate-200"
            aria-label="Close dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid gap-6 px-6 py-6 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <div className="space-y-4">
            <p className="text-sm text-slate-300">
              Open the desktop app, go to Settings → Anywhere Access, and enable the toggle.
              Confirm that 2FA is required so web and mobile can authenticate securely.
            </p>
            <div>
              <a
                href="https://aglit.ai/download"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 rounded-full border border-sky-400/40 bg-sky-500/20 px-4 py-2 text-xs font-semibold text-sky-100 transition hover:border-sky-300/70 hover:bg-sky-500/30"
              >
                Download desktop app
              </a>
            </div>
            {screenshotSrc ? (
              <div className="overflow-hidden rounded-2xl border border-slate-800/70 bg-slate-900/60">
                <img
                  src={screenshotSrc}
                  alt="Anywhere Access settings"
                  className="h-auto w-full"
                />
              </div>
            ) : (
              <div className="flex h-56 items-center justify-center rounded-2xl border border-dashed border-slate-800/80 bg-slate-900/40 text-xs text-slate-500">
                Screenshot pending
              </div>
            )}
          </div>

          <div className="space-y-4 rounded-2xl border border-slate-800/70 bg-slate-900/60 p-5">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.3em] text-slate-500">
                Verify device
              </p>
              <p className="mt-2 text-sm text-slate-300">
                Enter the 6-digit code shown in the desktop app once you enable Anywhere Access.
              </p>
            </div>

            {showTwoFactor && (
              <div className="space-y-4">
                <div>
                  <label className="text-xs font-semibold text-slate-300">
                    Verification code
                  </label>
                  <input
                    value={twoFactorCode}
                    onChange={event => handleTwoFactorCodeChange(event.target.value)}
                    placeholder="6-digit code"
                    inputMode="numeric"
                    className="mt-2 w-full rounded-xl border border-slate-700/70 bg-slate-950 px-4 py-2 text-sm text-slate-100 focus:border-sky-400/70 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-300">Device name</label>
                  <input
                    value={twoFactorDeviceLabel}
                    onChange={event => handleTwoFactorDeviceLabelChange(event.target.value)}
                    placeholder="Friendly name for this device"
                    className="mt-2 w-full rounded-xl border border-slate-700/70 bg-slate-950 px-4 py-2 text-sm text-slate-100 focus:border-sky-400/70 focus:outline-none"
                  />
                  <p className="mt-1 text-xs text-slate-500">
                    This name appears in the desktop app when approving devices.
                  </p>
                </div>
                {twoFactorError && (
                  <p className="rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                    {twoFactorError}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={handleSubmit}
                    disabled={isVerifying || isLoading}
                    className="inline-flex items-center gap-2 rounded-full border border-sky-400/40 bg-sky-500/20 px-4 py-2 text-xs font-semibold text-sky-100 transition hover:border-sky-300/70 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isVerifying ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Sparkles className="h-4 w-4" />
                    )}
                    Verify device
                  </button>
                  <button
                    type="button"
                    onClick={handleResend}
                    disabled={isRequestingNewCode || isLoading}
                    className="text-xs font-semibold text-slate-300 transition hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isRequestingNewCode ? 'Resending...' : 'Resend code'}
                  </button>
                </div>
              </div>
            )}

            {!showTwoFactor && (
              <p className="text-xs text-slate-500">
                Click “Complete 2FA” to request a verification code.
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/70 bg-slate-950/80 px-6 py-4">
          <p className="text-xs text-slate-500">
            You can close this and reopen once the desktop app is ready.
          </p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-full border border-slate-700/70 px-4 py-2 text-xs font-semibold text-slate-300 transition hover:border-slate-500 hover:text-slate-100"
            >
              Close
            </button>
            <button
              type="button"
              onClick={handleOpenTwoFactor}
              disabled={isLoading}
              className="inline-flex items-center gap-2 rounded-full border border-emerald-400/40 bg-emerald-500/20 px-4 py-2 text-xs font-semibold text-emerald-100 transition hover:border-emerald-300/60 hover:bg-emerald-500/30 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Complete 2FA
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
