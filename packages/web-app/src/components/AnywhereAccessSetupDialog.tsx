import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { APP_CHAT_BASE_URL } from '../config';
import { useTypedTranslation } from '../i18n';
import { buildTrackedExternalUrl, trackEvent, trackLinkClick } from '../utils/analytics';
import {
  getPinnedRemoteDeviceId,
  getRemoteSessionId,
  getRemoteSessionToken,
  setPinnedRemoteDeviceId,
  setRemoteSessionId,
  setRemoteSessionToken,
} from '../utils/remoteSessionApi';
import { getWebSpoofToken } from '../lib/spoofing';
import {
  generateEncryptionKeyPair,
  hasEncryptionKey,
  storeEncryptionKeyPair,
} from '../utils/requestEncryption';
import { generateKeyPair, getSigningKeyInfo, storeKeyPair } from '../utils/requestSigning';
import { Loader2, Monitor, Shield, Wifi, WifiOff, X } from './icons';

interface TwoFactorChallengePayload {
  challengeId: string;
  deviceLabel: string;
  userAgentSummary: string | null;
  createdAt: string;
  expiresAt: string;
  deviceId?: string;
  _challengeDeviceId?: string;
}

type DialogStep = 'connecting' | 'unreachable' | 'two-factor';

interface AnywhereAccessSetupDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onComplete: () => void;
  userEmail?: string | null;
  screenshotSrc?: string;
}

const CLIENT_INSTANCE_STORAGE_KEY = 'aglit.remoteSession.clientId';
const TWO_FACTOR_CODE_LENGTH = 6;

const normalizeDeviceId = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const extractDeviceIdFromPayload = (payload: unknown): string | null => {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const record = payload as {
    deviceId?: unknown;
    _challengeDeviceId?: unknown;
    challenge?: { deviceId?: unknown; _challengeDeviceId?: unknown } | null;
  };
  return (
    normalizeDeviceId(record.deviceId) ||
    normalizeDeviceId(record._challengeDeviceId) ||
    normalizeDeviceId(record.challenge?.deviceId) ||
    normalizeDeviceId(record.challenge?._challengeDeviceId)
  );
};

/** Read the remote session token from the cookie (set by server on 2FA completion) */
const readRemoteSessionCookie = (): string | null => {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)aglit_remote_session=([^;]*)/);
  return match ? decodeURIComponent(match[1]) : null;
};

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

const buildRemoteChatAuthUrl = (deviceId?: string | null): string => {
  const base = APP_CHAT_BASE_URL.replace(/\/$/, '');
  const url = new URL('/remote-access/user/api/chats/auth', `${base}/`);
  if (deviceId && deviceId.trim().length > 0) {
    url.searchParams.set('deviceId', deviceId.trim());
  }
  return url.toString();
};

const ANYWHERE_ACCESS_NOT_ENABLED_MESSAGE =
  'This agent does not have Anywhere Access enabled on your desktop app.';

export function AnywhereAccessSetupDialog({
  isOpen,
  onClose,
  onComplete,
  userEmail,
  screenshotSrc,
}: AnywhereAccessSetupDialogProps) {
  const { t } = useTypedTranslation();
  const [step, setStep] = useState<DialogStep>('connecting');
  const [challenge, setChallenge] = useState<TwoFactorChallengePayload | null>(null);
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [twoFactorDeviceLabel, setTwoFactorDeviceLabel] = useState(buildDefaultDeviceLabel);
  const [twoFactorError, setTwoFactorError] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [isRequestingNewCode, setIsRequestingNewCode] = useState(false);
  const desktopDownloadUrl = useMemo(
    () =>
      buildTrackedExternalUrl('https://aglit.ai/download', {
        campaign: 'desktop_download',
        content: 'anywhere_access_dialog',
      }),
    []
  );
  const deviceLabelRef = useRef(twoFactorDeviceLabel);
  const pinnedDeviceIdRef = useRef<string | null>(getPinnedRemoteDeviceId());
  const clientInstanceId = useMemo(() => getClientInstanceId(), []);

  useEffect(() => {
    if (!isOpen) {
      setStep('connecting');
      setChallenge(null);
      setTwoFactorCode('');
      setTwoFactorError(null);
      setConnectionError(null);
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
    trackEvent('two_factor_challenge_request', {
      source: 'anywhere_access_dialog',
    });
    try {
      setIsLoading(true);
      setTwoFactorError(null);
      setConnectionError(null);
      setStep('connecting');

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
      const spoofToken = getWebSpoofToken();
      if (spoofToken) {
        headers.Authorization = `Bearer ${spoofToken}`;
        headers['X-Aglit-Authorization'] = `Bearer ${spoofToken}`;
      }

      const response = await fetch(buildRemoteChatAuthUrl(pinnedDeviceIdRef.current), {
        method: 'GET',
        credentials: 'include',
        headers,
      });

      // Check for connection errors (tunnel not available)
      if (
        !response.ok &&
        (response.status === 502 || response.status === 504 || response.status === 404)
      ) {
        const errorPayload = await response.json().catch(() => null);
        console.warn('[AnywhereAccess] Desktop unreachable:', errorPayload);
        setConnectionError(
          errorPayload?.message ||
            'Could not connect to your desktop app. Make sure the Aglit desktop app is running with Anywhere Access enabled.'
        );
        trackEvent('two_factor_challenge_unreachable', {
          source: 'anywhere_access_dialog',
          status: response.status,
        });
        setStep('unreachable');
        return;
      }

      const payload = await response.json().catch(() => null);
      console.log('[AnywhereAccess] Initial auth response:', payload);

      if (payload?.authenticated) {
        trackEvent('two_factor_challenge_authenticated', {
          source: 'anywhere_access_dialog',
        });
        const payloadDeviceId = extractDeviceIdFromPayload(payload);
        if (payloadDeviceId) {
          pinnedDeviceIdRef.current = payloadDeviceId;
          setPinnedRemoteDeviceId(payloadDeviceId);
        }
        // Before closing, verify we have both session credentials and signing keys locally
        const serverSessionId = payload.sessionId;
        let localSessionId = getRemoteSessionId();
        let localSessionToken = getRemoteSessionToken();

        console.log('[AnywhereAccess] Checking local credentials:', {
          serverSessionId,
          localSessionId,
          hasLocalToken: !!localSessionToken,
        });

        // Check if we need to re-authenticate
        let needsReauth =
          !localSessionId || // No session ID in localStorage
          !localSessionToken || // No session token in localStorage
          (serverSessionId && serverSessionId !== localSessionId); // Session ID mismatch

        // If localStorage is missing but we have valid session via cookie and valid crypto keys,
        // try to restore localStorage from cookie instead of forcing 2FA
        if (needsReauth && serverSessionId) {
          const signingKeyInfo = await getSigningKeyInfo();
          const hasEncryption = await hasEncryptionKey();

          if (signingKeyInfo && hasEncryption) {
            // Try to read the session token from the cookie
            const cookieToken = readRemoteSessionCookie();
            if (cookieToken) {
              console.log(
                '[AnywhereAccess] Restoring localStorage from cookie (session valid, crypto keys present)'
              );
              // Restore localStorage from server response and cookie
              setRemoteSessionId(serverSessionId);
              setRemoteSessionToken(cookieToken);
              localSessionId = serverSessionId;
              localSessionToken = cookieToken;
              needsReauth = false;
            }
          }
        }

        if (needsReauth) {
          console.warn(
            '[AnywhereAccess] Session credentials missing or mismatched, forcing re-auth'
          );
          // Request a new challenge
          const resetHeaders: Record<string, string> = {
            ...headers,
            'X-Aglit-Force-Challenge-Reset': '1',
          };
          // Remove existing token to get a fresh challenge
          delete resetHeaders['X-Aglit-Remote-Session'];
          console.log(
            '[AnywhereAccess] Sending reset request with headers:',
            Object.keys(resetHeaders)
          );
          const resetResponse = await fetch(buildRemoteChatAuthUrl(pinnedDeviceIdRef.current), {
            method: 'GET',
            credentials: 'include',
            headers: resetHeaders,
          });
          const resetPayload = await resetResponse.json().catch(() => null);
          console.log('[AnywhereAccess] Reset response:', resetPayload);
          if (resetPayload?.challenge) {
            trackEvent('two_factor_challenge_required', {
              source: 'anywhere_access_dialog',
              reason: 'session_mismatch_or_missing',
            });
            const payloadDeviceId = extractDeviceIdFromPayload(resetPayload);
            if (payloadDeviceId) {
              pinnedDeviceIdRef.current = payloadDeviceId;
              setPinnedRemoteDeviceId(payloadDeviceId);
            }
            setChallenge(resetPayload.challenge as TwoFactorChallengePayload);
            setTwoFactorError('Please verify this device to continue.');
            setStep('two-factor');
            return;
          }
          setConnectionError('Unable to start verification. Please try again.');
          trackEvent('two_factor_challenge_failed', {
            source: 'anywhere_access_dialog',
            reason: 'unable_to_start_verification',
          });
          setStep('unreachable');
          return;
        }

        // Check signing keys
        const signingKeyInfo = await getSigningKeyInfo();
        if (!signingKeyInfo) {
          console.warn(
            '[AnywhereAccess] Session valid but local signing keys missing, forcing re-auth'
          );
          const resetHeaders: Record<string, string> = {
            ...headers,
            'X-Aglit-Force-Challenge-Reset': '1',
          };
          // Remove existing token to get a fresh challenge
          delete resetHeaders['X-Aglit-Remote-Session'];
          console.log(
            '[AnywhereAccess] Sending reset request with headers:',
            Object.keys(resetHeaders)
          );
          const resetResponse = await fetch(buildRemoteChatAuthUrl(pinnedDeviceIdRef.current), {
            method: 'GET',
            credentials: 'include',
            headers: resetHeaders,
          });
          const resetPayload = await resetResponse.json().catch(() => null);
          console.log('[AnywhereAccess] Reset response:', resetPayload);
          if (resetPayload?.challenge) {
            trackEvent('two_factor_challenge_required', {
              source: 'anywhere_access_dialog',
              reason: 'missing_signing_keys',
            });
            const payloadDeviceId = extractDeviceIdFromPayload(resetPayload);
            if (payloadDeviceId) {
              pinnedDeviceIdRef.current = payloadDeviceId;
              setPinnedRemoteDeviceId(payloadDeviceId);
            }
            setChallenge(resetPayload.challenge as TwoFactorChallengePayload);
            setTwoFactorError('Your signing keys need to be refreshed. Please verify again.');
            setStep('two-factor');
            return;
          }
          setConnectionError('Unable to refresh keys. Please try again.');
          trackEvent('two_factor_challenge_failed', {
            source: 'anywhere_access_dialog',
            reason: 'unable_to_refresh_keys',
          });
          setStep('unreachable');
          return;
        }

        setChallenge(null);
        setTwoFactorError(null);
        onComplete();
        onClose();
        return;
      }

      if (payload?.requiresTwoFactor && payload?.challenge) {
        trackEvent('two_factor_challenge_required', {
          source: 'anywhere_access_dialog',
          reason: 'requires_two_factor',
        });
        const payloadDeviceId = extractDeviceIdFromPayload(payload);
        if (payloadDeviceId) {
          pinnedDeviceIdRef.current = payloadDeviceId;
          setPinnedRemoteDeviceId(payloadDeviceId);
        }
        setChallenge(payload.challenge as TwoFactorChallengePayload);
        setStep('two-factor');
        if (payload.challenge?.deviceLabel) {
          setTwoFactorDeviceLabel(payload.challenge.deviceLabel);
          deviceLabelRef.current = payload.challenge.deviceLabel;
        }
        return;
      }

      // If we get here, something unexpected happened
      setConnectionError(
        'Unable to connect. Make sure your desktop app is running with Anywhere Access enabled.'
      );
      trackEvent('two_factor_challenge_failed', {
        source: 'anywhere_access_dialog',
        reason: 'unexpected_auth_response',
      });
      setStep('unreachable');
    } catch (error) {
      console.warn('[AnywhereAccess] Failed to request 2FA challenge:', error);
      trackEvent('two_factor_challenge_failed', {
        source: 'anywhere_access_dialog',
      });
      setConnectionError('Failed to connect. Check your desktop app and try again.');
      setStep('unreachable');
    } finally {
      setIsLoading(false);
    }
  }, [clientInstanceId, onClose, onComplete]);

  useEffect(() => {
    if (isOpen) {
      void requestChallenge();
    }
  }, [isOpen, requestChallenge]);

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
    trackEvent('two_factor_code_resend_click', {
      source: 'anywhere_access_dialog',
    });
    setIsRequestingNewCode(true);
    setTwoFactorCode('');
    setTwoFactorError(null);
    await requestChallenge();
    setIsRequestingNewCode(false);
  }, [requestChallenge]);

  const handleSubmit = useCallback(async () => {
    if (!challenge?.challengeId) {
      trackEvent('two_factor_verify_failed', {
        source: 'anywhere_access_dialog',
        reason: 'missing_challenge',
      });
      setTwoFactorError('Request a verification code first.');
      return;
    }
    if (twoFactorCode.trim().length !== TWO_FACTOR_CODE_LENGTH) {
      trackEvent('two_factor_verify_failed', {
        source: 'anywhere_access_dialog',
        reason: 'invalid_code_length',
      });
      setTwoFactorError(t('webApp.setupInstructions.enterCode'));
      return;
    }
    if (!userEmail) {
      trackEvent('two_factor_verify_failed', {
        source: 'anywhere_access_dialog',
        reason: 'missing_user_email',
      });
      setTwoFactorError('Sign in to complete verification.');
      return;
    }

    try {
      trackEvent('two_factor_verify_submit', {
        source: 'anywhere_access_dialog',
      });
      setIsVerifying(true);
      setTwoFactorError(null);

      const resolvedLabel =
        deviceLabelRef.current?.trim().length > 0
          ? deviceLabelRef.current.trim()
          : buildDefaultDeviceLabel();

      const encryptionKeys = await generateEncryptionKeyPair();

      let signingKeys: {
        privateKey: CryptoKey;
        publicKey: CryptoKey;
        publicKeyBase64: string;
        algorithm: 'Ed25519' | 'RSA-SHA256';
      } | null = null;
      try {
        signingKeys = await generateKeyPair();
      } catch (error) {
        trackEvent('two_factor_verify_failed', {
          source: 'anywhere_access_dialog',
          reason: 'signing_key_generation_failed',
        });
        setTwoFactorError('Request signing is required in this browser.');
        setIsVerifying(false);
        return;
      }

      const signingPublicKey = signingKeys.publicKeyBase64;
      const signingPrivateKey = signingKeys.privateKey;
      const signingKeyAlgorithm = signingKeys.algorithm;

      const targetDeviceId =
        extractDeviceIdFromPayload(challenge) ??
        extractDeviceIdFromPayload({ challenge }) ??
        pinnedDeviceIdRef.current;

      const response = await fetch(buildRemoteChatAuthUrl(targetDeviceId), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(getWebSpoofToken()
            ? {
                Authorization: `Bearer ${getWebSpoofToken()}`,
                'X-Aglit-Authorization': `Bearer ${getWebSpoofToken()}`,
              }
            : {}),
        },
        credentials: 'include',
        body: JSON.stringify({
          challengeId: challenge.challengeId,
          code: twoFactorCode.trim(),
          deviceLabel: resolvedLabel,
          clientInstanceId,
          signingPublicKey,
          signingKeyAlgorithm,
          encryptionPublicKey: encryptionKeys.publicKeyBase64,
        }),
      });

      const payload = await response.json().catch(() => null);

      if (!payload?.authenticated || !payload?.sessionId || !payload?.sessionToken) {
        const errorMessage =
          payload?.message || payload?.error || 'Unable to verify the code. Please try again.';
        trackEvent('two_factor_verify_failed', {
          source: 'anywhere_access_dialog',
          reason: 'verification_rejected',
        });
        setTwoFactorError(errorMessage);
        setIsVerifying(false);
        return;
      }

      const sessionId = String(payload.sessionId);
      const sessionToken = String(payload.sessionToken);
      setRemoteSessionId(sessionId);
      setRemoteSessionToken(sessionToken);

      const payloadDeviceId = extractDeviceIdFromPayload(payload) ?? targetDeviceId;
      if (payloadDeviceId) {
        pinnedDeviceIdRef.current = payloadDeviceId;
        setPinnedRemoteDeviceId(payloadDeviceId);
      }

      await storeKeyPair(userEmail, signingPrivateKey, signingPublicKey, signingKeyAlgorithm);

      if (!payload.serverEncryptionPublicKey) {
        trackEvent('two_factor_verify_failed', {
          source: 'anywhere_access_dialog',
          reason: 'missing_server_encryption_key',
        });
        setTwoFactorError('Server did not provide encryption key material.');
        setIsVerifying(false);
        return;
      }

      await storeEncryptionKeyPair(
        userEmail,
        encryptionKeys.privateKey,
        encryptionKeys.publicKeyBase64,
        { serverPublicKeyBase64: payload.serverEncryptionPublicKey }
      );

      setTwoFactorCode('');
      setTwoFactorError(null);

      // Notify mobile WebView of completion (keys stay in IndexedDB, session token for auth)
      if (typeof window !== 'undefined' && (window as any).ReactNativeWebView?.postMessage) {
        (window as any).ReactNativeWebView.postMessage(
          JSON.stringify({
            type: 'anywhereAccessComplete',
            sessionId,
            sessionToken,
          })
        );
      }

      trackEvent('two_factor_verify_success', {
        source: 'anywhere_access_dialog',
      });
      onComplete();
      onClose();
    } catch (error) {
      console.warn('[AnywhereAccess] 2FA verification failed:', error);
      trackEvent('two_factor_verify_failed', {
        source: 'anywhere_access_dialog',
        reason: 'request_error',
      });
      setTwoFactorError('Unable to verify the code. Check your connection and try again.');
    } finally {
      setIsVerifying(false);
    }
  }, [challenge, clientInstanceId, onClose, onComplete, twoFactorCode, userEmail]);

  if (!isOpen) {
    return null;
  }

  // Dialog 1: Connecting / Desktop Unreachable
  if (step === 'connecting' || step === 'unreachable') {
    return (
      <div
        className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 backdrop-blur-sm px-4 py-8"
        role="dialog"
        aria-modal="true"
      >
        <div className="relative w-full max-w-md overflow-hidden rounded-3xl border border-slate-800/70 bg-slate-950 text-slate-100 shadow-[0_30px_80px_rgba(0,0,0,0.45)]">
          <div className="flex items-center justify-between border-b border-slate-800/70 px-6 py-4">
            <div className="flex items-center gap-3">
              {step === 'connecting' ? (
                <Wifi className="h-5 w-5 text-sky-400" />
              ) : (
                <WifiOff className="h-5 w-5 text-amber-400" />
              )}
              <h2 className="text-lg font-semibold">
                {step === 'connecting' ? 'Connecting...' : 'Desktop Unreachable'}
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-full border border-slate-700/70 bg-slate-900/70 p-2 text-slate-400 transition hover:border-slate-500 hover:text-slate-200"
              aria-label={t('webApp.setupInstructions.closeDialog')}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-5 px-6 py-6">
            {step === 'connecting' ? (
              <div className="flex flex-col items-center gap-4 py-8">
                <div className="relative">
                  <Monitor className="h-16 w-16 text-slate-600" />
                  <div className="absolute -bottom-1 -right-1 rounded-full bg-slate-950 p-1">
                    <Loader2 className="h-5 w-5 animate-spin text-sky-400" />
                  </div>
                </div>
                <p className="text-center text-sm text-slate-400">
                  Looking for your desktop app...
                </p>
              </div>
            ) : (
              <>
                {connectionError !== ANYWHERE_ACCESS_NOT_ENABLED_MESSAGE && (
                  <>
                    <div className="flex flex-col items-center gap-3 py-4">
                      <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4">
                        <Monitor className="h-12 w-12 text-amber-400" />
                      </div>
                    </div>

                    {connectionError && (
                      <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-center text-sm text-amber-200">
                        {connectionError}
                      </p>
                    )}
                  </>
                )}

                <div className="space-y-3 rounded-2xl border border-slate-800/70 bg-slate-900/60 p-4">
                  <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    To enable Anywhere Access:
                  </p>
                  <ol className="space-y-2 text-sm text-slate-300">
                    <li className="flex items-start gap-2">
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-800 text-xs font-semibold text-slate-400">
                        1
                      </span>
                      <span>{t('webApp.setupInstructions.openDesktopApp')}</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-800 text-xs font-semibold text-slate-400">
                        2
                      </span>
                      <span>{t('webApp.setupInstructions.goToSettings')}</span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-800 text-xs font-semibold text-slate-400">
                        3
                      </span>
                      <span>{t('webApp.setupInstructions.enableAnywhereAccess')}</span>
                    </li>
                  </ol>
                  {connectionError === ANYWHERE_ACCESS_NOT_ENABLED_MESSAGE && screenshotSrc && (
                    <div className="relative mt-2 overflow-hidden rounded-xl border-2 border-sky-500/40 shadow-[0_0_20px_rgba(56,189,248,0.15)]">
                      <img
                        src={screenshotSrc}
                        alt={t('webApp.setupInstructions.howToEnable')}
                        className="w-full"
                      />
                      <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-sky-500/10 via-transparent to-indigo-500/10" />
                    </div>
                  )}
                </div>

                <div className="flex flex-row gap-3">
                  <button
                    type="button"
                    onClick={requestChallenge}
                    disabled={isLoading}
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-full border border-sky-400/40 bg-sky-500/20 px-4 py-3 text-sm font-semibold text-sky-100 transition hover:border-sky-300/70 hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Wifi className="h-4 w-4" />
                    )}
                    Try Again
                  </button>
                  <a
                    href={desktopDownloadUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      trackEvent('download_click', {
                        platform: 'desktop',
                        surface: 'anywhere_access_dialog',
                        asset_type: 'desktop_app',
                      });
                      trackLinkClick('download_navigate', desktopDownloadUrl, {
                        platform: 'desktop',
                        source: 'download_landing_page',
                      });
                    }}
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-full border border-slate-700/70 bg-slate-900/70 px-4 py-3 text-sm font-semibold text-slate-300 transition hover:border-slate-500 hover:text-slate-100"
                  >
                    Download App
                  </a>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Dialog 2: Two-Factor Verification (styled to match RemoteTwoFactorPage)
  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-gradient-to-br from-slate-950 via-slate-900 to-black px-4 py-8"
      role="dialog"
      aria-modal="true"
    >
      <div className="relative w-full max-w-md space-y-6 rounded-3xl border border-blue-500/30 bg-slate-900/75 p-8 text-blue-100 shadow-xl backdrop-blur-2xl">
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 rounded-full border border-blue-400/30 bg-slate-900/70 p-2 text-blue-200/60 transition hover:border-blue-400/60 hover:text-blue-100"
          aria-label={t('webApp.setupInstructions.closeDialog')}
        >
          <X className="h-4 w-4" />
        </button>

        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-blue-500/20 text-blue-200">
            <Shield className="h-5 w-5" />
          </span>
          <div className="space-y-1">
            <h1 className="text-xl font-semibold text-blue-50">
              {t('webApp.setupInstructions.verifyDevice')}
            </h1>
            <p className="text-xs text-blue-200/70">
              {t('webApp.setupInstructions.enterOneTimeCode')}
            </p>
          </div>
        </div>

        <div className="space-y-6">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="text-xs font-semibold uppercase tracking-[0.15em] text-blue-200/70">
                6-digit code
              </label>
              <button
                type="button"
                onClick={handleResend}
                disabled={isRequestingNewCode || isLoading}
                className="whitespace-nowrap text-[11px] font-semibold uppercase tracking-[0.2em] text-blue-200/80 transition hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isRequestingNewCode ? 'Sending...' : 'Send new code'}
              </button>
            </div>
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="one-time-code"
              placeholder="000000"
              value={twoFactorCode}
              onChange={event => handleTwoFactorCodeChange(event.target.value)}
              maxLength={TWO_FACTOR_CODE_LENGTH}
              disabled={isVerifying}
              autoFocus
              className="w-full rounded-2xl border border-blue-400/40 bg-slate-950/80 px-4 py-3 text-center text-2xl font-semibold tracking-[0.4em] text-blue-50 shadow-inner focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:opacity-60"
            />
          </div>

          <div className="space-y-2">
            <label className="text-xs font-semibold uppercase tracking-[0.15em] text-blue-200/70">
              Device name
            </label>
            <input
              type="text"
              placeholder={t('security.twoFactor.deviceNamePlaceholder')}
              value={twoFactorDeviceLabel}
              onChange={event => handleTwoFactorDeviceLabelChange(event.target.value)}
              disabled={isVerifying}
              className="w-full rounded-2xl border border-blue-400/30 bg-slate-950/60 px-4 py-2.5 text-sm text-blue-100 shadow-inner focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-500/30 disabled:opacity-60"
            />
            <p className="text-[11px] text-blue-200/60">
              This name appears in the desktop app when approving remote devices.
            </p>
          </div>

          {twoFactorError && (
            <div className="rounded-2xl border border-red-500/40 bg-red-500/10 px-4 py-2 text-xs text-red-200">
              {twoFactorError}
            </div>
          )}

          <button
            type="button"
            onClick={handleSubmit}
            disabled={isVerifying || twoFactorCode.length !== TWO_FACTOR_CODE_LENGTH}
            className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-blue-600 via-sky-500 to-cyan-500 px-4 py-3 text-sm font-semibold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] transition hover:shadow-[0_0_60px_rgba(59,130,246,0.7)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isVerifying ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Verifying...
              </>
            ) : (
              'Verify & Connect'
            )}
          </button>
        </div>

        <p className="text-[11px] text-blue-200/60">
          Need the code? Open the Aglit desktop app and look for the Anywhere Access approval
          dialog.
        </p>
      </div>
    </div>
  );
}
