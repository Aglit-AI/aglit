import { type ReactNode, memo, useCallback, useEffect, useId, useMemo, useState } from 'react';

import {
  RuntimeApiEndpoint,
  buildWorkspaceReferenceIconPath,
  requestRuntimeApi,
} from '@aglit-ai/types';
import { AlertTriangle } from 'lucide-react';

import analyticsService from '../analytics';
import {
  getRemoteDeviceId,
  getRemoteSessionClientId,
  getRemoteSessionToken,
  getRemoteUserAuthHeaders,
  getRemoteWorkspaceIdFromLocation,
  getScopedPackageResourceUrl,
  resolveWorkspaceBrandingUrl,
  setRemoteUserEmail,
} from '../config/api';
import { getVanityBrandingForHostname } from '../config/vanityBranding';
import {
  getPersistedWorkspaceAccess,
  useWorkspaceAccessStore,
} from '../stores/workspaceAccessStore';
import { applyRemoteResolvedContextPayload } from '../stores/remoteResolvedContextStore';
import { applyRemoteSessionBootstrapPayload } from '../utils/remoteSessionBootstrap';
import { generateEncryptionKeyPair, storeEncryptionKeyPair } from '../utils/requestEncryption';
import { generateKeyPair, storeKeyPair } from '../utils/requestSigning';
import { Dialog } from './Dialog';
import type { AglitWebsiteBranding } from './aglit/aglitWorkspaceModel';
import { OneTimeCodeField } from './shared/OneTimeCodeField';

interface CompanyEmailLoginDialogProps {
  isOpen: boolean;
  onSuccess: (payload?: CompanyEmailLoginSuccessPayload) => void;
  contextPanel?: ReactNode;
}

const resolveRemoteRuntimeRequestBaseUrl = (): string => {
  if (typeof window === 'undefined') {
    return '';
  }
  return window.location.origin;
};

interface WorkspaceAccessPayload {
  workspaceId: string;
  slug: string;
  displayName?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  remoteAccessAllowedEmailPatterns?: string[];
  websiteBranding?: AglitWebsiteBranding;
  primaryAssistantAgentId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
  bootstrapResources?: unknown;
}

export interface CompanyEmailLoginSuccessPayload {
  authenticated?: boolean;
  authenticatedEmail?: string;
  workspaceId?: string;
  resolvedAgentId?: string;
  resolvedAgentName?: string;
  resolvedAgentShortDescription?: string;
  deviceId?: string;
  deviceName?: string;
  availableDevices?: Array<{
    deviceId: string;
    deviceName?: string;
  }>;
  aglitAccess?: WorkspaceAccessPayload | null;
}

const isEmailAllowedByPattern = (email: string, pattern: string): boolean => {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedPattern = pattern.trim().toLowerCase();
  if (!normalizedEmail || !normalizedPattern) {
    return false;
  }
  if (normalizedPattern === '*') {
    return true;
  }
  if (normalizedPattern.startsWith('*@')) {
    return normalizedEmail.endsWith(normalizedPattern.slice(1));
  }
  return normalizedEmail === normalizedPattern;
};

export const CompanyEmailLoginDialog = memo(function CompanyEmailLoginDialog({
  isOpen,
  onSuccess,
  contextPanel = null,
}: CompanyEmailLoginDialogProps) {
  const activeWorkspaceAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const setActiveWorkspaceAccess = useWorkspaceAccessStore(state => state.setActiveAccess);
  const clearActiveWorkspaceAccess = useWorkspaceAccessStore(state => state.clearActiveAccess);
  const [validating, setValidating] = useState(false);
  const [email, setEmail] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [requestingCode, setRequestingCode] = useState(false);
  const [codeSent, setCodeSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const verificationCodeInputId = useId();
  const trackEvent = useCallback((eventName: string, payload?: Record<string, unknown>) => {
    analyticsService.trackEvent(eventName, {
      current_domain: typeof window !== 'undefined' ? window.location.hostname : undefined,
      page_path:
        typeof window !== 'undefined'
          ? `${window.location.pathname}${window.location.search}`
          : '/remote-chat',
      ...payload,
    });
  }, []);

  const remoteContext = useMemo<'remote'>(() => 'remote', []);

  const workspaceId = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    return getRemoteWorkspaceIdFromLocation();
  }, []);
  const deviceId = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    return getRemoteDeviceId();
  }, []);
  const bootstrappedWorkspaceAccess = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    const injected = (window as any).__AGLIT_ACCESS__;
    return injected && typeof injected === 'object'
      ? (injected as Partial<WorkspaceAccessPayload>)
      : null;
  }, []);
  const persistedWorkspaceAccess = useMemo(
    () => getPersistedWorkspaceAccess(workspaceId),
    [workspaceId]
  );
  const workspaceAccessHint = useMemo(() => {
    const activeAccess =
      activeWorkspaceAccess && activeWorkspaceAccess.workspaceId === workspaceId
        ? activeWorkspaceAccess
        : null;
    const fallbackAccess =
      bootstrappedWorkspaceAccess &&
      typeof bootstrappedWorkspaceAccess.workspaceId === 'string' &&
      bootstrappedWorkspaceAccess.workspaceId.trim() === workspaceId
        ? bootstrappedWorkspaceAccess
        : null;
    return activeAccess ?? fallbackAccess ?? persistedWorkspaceAccess;
  }, [activeWorkspaceAccess, bootstrappedWorkspaceAccess, persistedWorkspaceAccess, workspaceId]);
  const vanityBrandingHint = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    return getVanityBrandingForHostname(window.location.hostname);
  }, []);
  const resolvedCompanyName = useMemo(() => {
    if (typeof vanityBrandingHint?.companyName === 'string' && vanityBrandingHint.companyName) {
      return vanityBrandingHint.companyName;
    }
    const accessCompanyName =
      typeof workspaceAccessHint?.companyName === 'string'
        ? workspaceAccessHint.companyName.trim()
        : typeof workspaceAccessHint?.displayName === 'string'
          ? workspaceAccessHint.displayName.trim()
          : '';
    if (accessCompanyName) {
      return accessCompanyName;
    }
    return '';
  }, [vanityBrandingHint, workspaceAccessHint]);
  const resolvedAllowedEmailPatterns = useMemo(() => {
    if (
      Array.isArray(vanityBrandingHint?.remoteAccessAllowedEmailPatterns) &&
      vanityBrandingHint.remoteAccessAllowedEmailPatterns.length > 0
    ) {
      return vanityBrandingHint.remoteAccessAllowedEmailPatterns;
    }
    if (Array.isArray(workspaceAccessHint?.remoteAccessAllowedEmailPatterns)) {
      const patterns = workspaceAccessHint.remoteAccessAllowedEmailPatterns.filter(
        (pattern): pattern is string => typeof pattern === 'string' && pattern.trim().length > 0
      );
      if (patterns.length > 0) {
        return patterns;
      }
    }
    return [];
  }, [vanityBrandingHint, workspaceAccessHint]);
  const isRemoteScopedLink = useMemo(
    () => Boolean(workspaceId || vanityBrandingHint),
    [vanityBrandingHint, workspaceId]
  );
  const companyScopedEmailDomainHint = useMemo(() => {
    const explicitDomainPattern = resolvedAllowedEmailPatterns
      .map(pattern => (typeof pattern === 'string' ? pattern.trim().toLowerCase() : ''))
      .find(pattern => /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i.test(pattern));
    if (explicitDomainPattern) {
      return explicitDomainPattern.slice(2);
    }
    return null;
  }, [resolvedAllowedEmailPatterns]);
  const emailPromptText = useMemo(() => {
    if (isRemoteScopedLink && companyScopedEmailDomainHint) {
      return `Use your company email (@${companyScopedEmailDomainHint}) to access this app. We will send a one-time verification code.`;
    }
    return isRemoteScopedLink
      ? 'Use your workplace email to access this app. We will send a one-time verification code.'
      : 'Use your email to continue. We will send a one-time verification code.';
  }, [companyScopedEmailDomainHint, isRemoteScopedLink]);
  const emailPlaceholder = useMemo(() => {
    if (companyScopedEmailDomainHint) {
      return `name@${companyScopedEmailDomainHint}`;
    }
    return isRemoteScopedLink ? 'allen@aglit.ai' : 'name@example.com';
  }, [companyScopedEmailDomainHint, isRemoteScopedLink]);
  const validateCompanyScopedEmail = useCallback(
    (rawEmail: string): string | null => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      if (
        resolvedAllowedEmailPatterns.some(pattern =>
          isEmailAllowedByPattern(normalizedEmail, pattern)
        )
      ) {
        return null;
      }
      if (!companyScopedEmailDomainHint) {
        return null;
      }
      const requiredSuffix = `@${companyScopedEmailDomainHint}`;
      if (normalizedEmail.endsWith(requiredSuffix)) {
        return null;
      }
      return `Use your @${companyScopedEmailDomainHint} email to access this app.`;
    },
    [companyScopedEmailDomainHint, resolvedAllowedEmailPatterns]
  );
  const companyLogoSrc = useMemo(() => {
    const raw =
      typeof vanityBrandingHint?.companyLogoUrl === 'string' &&
      vanityBrandingHint.companyLogoUrl.trim().length > 0
        ? vanityBrandingHint.companyLogoUrl
        : typeof workspaceAccessHint?.companyLogoUrl === 'string' &&
            workspaceAccessHint.companyLogoUrl.trim().length > 0
          ? workspaceAccessHint.companyLogoUrl
          : null;
    const normalizedWorkspaceId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
    const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      if (!normalizedWorkspaceId) {
        return null;
      }
      const params = new URLSearchParams({ workspaceId: normalizedWorkspaceId });
      if (normalizedDeviceId) {
        params.set('deviceId', normalizedDeviceId);
      }
      return resolveWorkspaceBrandingUrl(
        `/api/workspace-branding/logo?${params.toString()}`,
        normalizedWorkspaceId
      );
    }
    const trimmedRaw = raw.trim();
    if (
      normalizedWorkspaceId &&
      !/^https?:\/\//i.test(trimmedRaw) &&
      !trimmedRaw.startsWith('/') &&
      !trimmedRaw.startsWith('./') &&
      !trimmedRaw.startsWith('../')
    ) {
      return getScopedPackageResourceUrl(
        buildWorkspaceReferenceIconPath(normalizedWorkspaceId),
        normalizedWorkspaceId
      );
    }
    if (/^https?:\/\//i.test(trimmedRaw)) {
      return trimmedRaw;
    }
    if (trimmedRaw.startsWith('/')) {
      return resolveWorkspaceBrandingUrl(trimmedRaw, normalizedWorkspaceId || undefined);
    }
    if (trimmedRaw.startsWith('./') || trimmedRaw.startsWith('../')) {
      return trimmedRaw;
    }
    if (normalizedWorkspaceId) {
      return getScopedPackageResourceUrl(
        buildWorkspaceReferenceIconPath(normalizedWorkspaceId),
        normalizedWorkspaceId
      );
    }
    return trimmedRaw;
  }, [deviceId, vanityBrandingHint, workspaceAccessHint, workspaceId]);
  const requestEmailCode = useCallback(
    async (rawEmail: string) => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      if (!normalizedEmail) {
        setError('Email is required.');
        return;
      }
      const companyScopedError = validateCompanyScopedEmail(normalizedEmail);
      if (companyScopedError) {
        setError(companyScopedError);
        return;
      }
      setRequestingCode(true);
      setError(null);
      try {
        const resolvedBaseUrl = resolveRemoteRuntimeRequestBaseUrl();
        const response = await requestRuntimeApi({
          baseUrl: resolvedBaseUrl,
          endpoint: RuntimeApiEndpoint.AUTHENTICATE,
          params: {},
          query:
            workspaceId || deviceId
              ? { workspaceId: workspaceId || undefined, deviceId: deviceId || undefined }
              : undefined,
          context: remoteContext,
          headers: {
            ...getRemoteUserAuthHeaders(),
          },
          body: {
            email: normalizedEmail,
            requestCode: true,
            ...(workspaceId ? { workspaceId } : {}),
            ...(deviceId ? { deviceId } : {}),
          },
          credentials: 'include',
        });
        let payload: any = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        if (!response.ok) {
          const message =
            payload && typeof payload.message === 'string'
              ? payload.message
              : 'Unable to send verification code.';
          setError(message);
          return;
        }
        setCodeSent(true);
      } catch (requestError) {
        setError(requestError instanceof Error ? requestError.message : 'Unable to send code.');
      } finally {
        setRequestingCode(false);
      }
    },
    [deviceId, remoteContext, validateCompanyScopedEmail, workspaceId]
  );

  const verifyEmailCode = useCallback(async () => {
    const normalizedEmail = email.trim().toLowerCase();
    const code = verificationCode.trim();
    if (!normalizedEmail || !code) {
      setError('Email and code are required.');
      return;
    }
    const companyScopedError = validateCompanyScopedEmail(normalizedEmail);
    if (companyScopedError) {
      setError(companyScopedError);
      return;
    }

    setValidating(true);
    setError(null);
    try {
      let signingKeyPair:
        | {
            privateKey: CryptoKey;
            publicKeyBase64: string;
            algorithm: 'Ed25519' | 'RSA-SHA256';
          }
        | undefined;
      try {
        signingKeyPair = await generateKeyPair();
      } catch (signingError) {
        console.warn('[CompanyEmailLoginDialog] Failed to generate signing keypair:', signingError);
      }

      let encryptionKeyPair: { privateKey: CryptoKey; publicKeyBase64: string };
      try {
        encryptionKeyPair = await generateEncryptionKeyPair();
      } catch (encryptionError) {
        setError(
          encryptionError instanceof Error
            ? encryptionError.message
            : 'Encryption support is required to continue.'
        );
        return;
      }

      const resolvedBaseUrl = resolveRemoteRuntimeRequestBaseUrl();
      const clientInstanceId = getRemoteSessionClientId();
      const existingRemoteSessionToken = getRemoteSessionToken();
      const headers: Record<string, string> = {
        ...getRemoteUserAuthHeaders(),
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (clientInstanceId) {
        headers['X-Aglit-Client-Instance'] = clientInstanceId;
      }
      if (deviceId) {
        headers['X-Aglit-Device-Label'] = resolvedCompanyName || `remote-device:${deviceId}`;
      }
      if (existingRemoteSessionToken) {
        headers['X-Aglit-Remote-Session'] = existingRemoteSessionToken;
      }
      const response = await requestRuntimeApi({
        baseUrl: resolvedBaseUrl,
        endpoint: RuntimeApiEndpoint.AUTHENTICATE,
        params: {},
        query:
          workspaceId || deviceId
            ? { workspaceId: workspaceId || undefined, deviceId: deviceId || undefined }
            : undefined,
        context: remoteContext,
        headers,
        body: {
          email: normalizedEmail,
          code,
          clientInstanceId,
          signingPublicKey: signingKeyPair?.publicKeyBase64,
          signingKeyAlgorithm: signingKeyPair?.algorithm,
          encryptionPublicKey: encryptionKeyPair.publicKeyBase64,
          ...(workspaceId ? { workspaceId } : {}),
          ...(deviceId ? { deviceId } : {}),
        },
        credentials: 'include',
      });
      let payload: any = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (!response.ok || payload?.authenticated !== true) {
        const message =
          payload && typeof payload.message === 'string'
            ? payload.message
            : 'Invalid or expired verification code.';
        setError(message);
        return;
      }

      if (signingKeyPair) {
        try {
          await storeKeyPair(
            normalizedEmail,
            signingKeyPair.privateKey,
            signingKeyPair.publicKeyBase64,
            signingKeyPair.algorithm
          );
        } catch (storeError) {
          console.warn('[CompanyEmailLoginDialog] Failed to store signing keypair:', storeError);
        }
      }

      const serverPublicKey =
        typeof payload?.serverEncryptionPublicKey === 'string'
          ? payload.serverEncryptionPublicKey
          : null;
      if (serverPublicKey) {
        try {
          await storeEncryptionKeyPair(
            normalizedEmail,
            encryptionKeyPair.privateKey,
            encryptionKeyPair.publicKeyBase64,
            { serverPublicKeyBase64: serverPublicKey }
          );
        } catch (storeError) {
          setError(
            storeError instanceof Error
              ? storeError.message
              : 'Unable to store encryption keys for this session.'
          );
          return;
        }

        await applyRemoteSessionBootstrapPayload(payload, {
          logPrefix: '[CompanyEmailLoginDialog]',
        });
      }
      setRemoteUserEmail(normalizedEmail);
      applyRemoteResolvedContextPayload(payload);
      const aglitAccess = payload?.aglitAccess as WorkspaceAccessPayload | null | undefined;
      if (aglitAccess?.workspaceId && aglitAccess?.slug) {
        setActiveWorkspaceAccess({
          workspaceId: aglitAccess.workspaceId,
          slug: aglitAccess.slug,
          displayName: aglitAccess.displayName,
          companyId: aglitAccess.companyId,
          organizationId: aglitAccess.organizationId,
          teamId: aglitAccess.teamId,
          companyName: aglitAccess.companyName,
          organizationName: aglitAccess.organizationName,
          teamName: aglitAccess.teamName,
          companyLogoUrl: aglitAccess.companyLogoUrl,
          remoteAccessAllowedEmailPatterns: aglitAccess.remoteAccessAllowedEmailPatterns,
          websiteBranding: aglitAccess.websiteBranding,
          primaryAssistantAgentId: aglitAccess.primaryAssistantAgentId,
          primaryAssistantName: aglitAccess.primaryAssistantName,
          primaryAssistantShortDescription: aglitAccess.primaryAssistantShortDescription,
          primaryAssistantExamplePhrases: aglitAccess.primaryAssistantExamplePhrases,
          bootstrapResources: aglitAccess.bootstrapResources,
        });
      } else {
        clearActiveWorkspaceAccess();
      }
      setVerificationCode('');
      onSuccess({
        authenticated: payload?.authenticated === true,
        authenticatedEmail:
          typeof payload?.authenticatedEmail === 'string' ? payload.authenticatedEmail : undefined,
        workspaceId: typeof payload?.workspaceId === 'string' ? payload.workspaceId : undefined,
        resolvedAgentId:
          typeof payload?.resolvedAgentId === 'string' ? payload.resolvedAgentId : undefined,
        resolvedAgentName:
          typeof payload?.resolvedAgentName === 'string' ? payload.resolvedAgentName : undefined,
        resolvedAgentShortDescription:
          typeof payload?.resolvedAgentShortDescription === 'string'
            ? payload.resolvedAgentShortDescription
            : undefined,
        deviceId: typeof payload?.deviceId === 'string' ? payload.deviceId : undefined,
        deviceName: typeof payload?.deviceName === 'string' ? payload.deviceName : undefined,
        availableDevices: Array.isArray(payload?.availableDevices)
          ? payload.availableDevices
          : undefined,
        aglitAccess,
      });
    } catch (verifyError) {
      setError(verifyError instanceof Error ? verifyError.message : 'Unable to verify code.');
    } finally {
      setValidating(false);
    }
  }, [
    clearActiveWorkspaceAccess,
    email,
    onSuccess,
    remoteContext,
    validateCompanyScopedEmail,
    verificationCode,
    deviceId,
    workspaceId,
    workspaceAccessHint,
    resolvedCompanyName,
  ]);

  useEffect(() => {
    if (isOpen) {
      trackEvent('remote_chat_email_login_prompt_shown');
    }
  }, [isOpen, trackEvent]);

  useEffect(() => {
    if (!isOpen) {
      setCodeSent(false);
      setVerificationCode('');
      setEmail('');
      setError(null);
    }
  }, [isOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!codeSent) {
      void requestEmailCode(email);
      return;
    }
    void verifyEmailCode();
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={() => {}}
      title="Email Verification"
      showCloseButton={false}
      showHeaderIcon={false}
      headerContent={
        <div className="flex flex-shrink-0 items-center justify-between border-b border-slate-800/80 px-4 py-4 sm:px-6 sm:py-5">
          <div className="flex items-center gap-3">
            {companyLogoSrc ? (
              <span className="inline-flex h-10 w-10 flex-none items-center justify-center overflow-hidden rounded-xl border border-slate-700/70 shadow-[0_8px_24px_rgba(15,23,42,0.35)]">
                <img
                  src={companyLogoSrc}
                  alt={resolvedCompanyName || 'Company logo'}
                  className="h-full w-full object-cover"
                />
              </span>
            ) : null}
            <div className="flex flex-col gap-1">
              <h2 className="text-sm font-semibold leading-tight text-slate-50 sm:text-lg">
                Email Verification
              </h2>
            </div>
          </div>
        </div>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {contextPanel ? <div className="space-y-3">{contextPanel}</div> : null}

        <p className="text-sm text-blue-100/80 leading-relaxed">{emailPromptText}</p>

        {error && (
          <div className="bg-red-900/30 border border-red-700/50 rounded-lg p-3">
            <div className="flex items-center gap-2 text-red-300">
              <AlertTriangle size={16} />
              <span className="text-sm font-medium">{error}</span>
            </div>
          </div>
        )}

        <div className="space-y-3">
          <div className="space-y-2">
            <label className="block text-sm font-medium text-blue-200">Email</label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="email"
                placeholder={emailPlaceholder}
                value={email}
                onChange={e => setEmail(e.target.value)}
                className="min-w-0 flex-1 px-3 py-2 bg-slate-800/50 border border-slate-600/60 rounded-lg text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500/50 text-sm"
                autoFocus
                disabled={validating || requestingCode}
              />
              <button
                type="button"
                onClick={() => void requestEmailCode(email)}
                disabled={!email.trim() || validating || requestingCode}
                className="inline-flex h-10 items-center justify-center rounded-lg border border-blue-500/40 bg-blue-500/15 px-4 text-sm font-semibold text-white transition hover:bg-blue-500/25 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {requestingCode ? 'Sending...' : codeSent ? 'Resend Code' : 'Send Code'}
              </button>
            </div>
          </div>
          {codeSent ? (
            <OneTimeCodeField
              inputId={verificationCodeInputId}
              label="Verification Code"
              value={verificationCode}
              onChange={setVerificationCode}
              resendLabel="Resend Code"
              resendPendingLabel="Sending code..."
              onResend={() => void requestEmailCode(email)}
              resendDisabled={!email.trim() || validating || requestingCode}
              resending={requestingCode}
              disabled={validating}
              placeholder="123456"
              maxLength={6}
              labelClassName="text-blue-200"
              resendClassName="text-slate-200 hover:text-white"
              inputClassName="border-slate-600/60 bg-slate-800/50 text-slate-100 focus:border-blue-500/50 focus:ring-blue-500/50"
            />
          ) : null}
        </div>

        {codeSent ? (
          <div className="flex justify-end pt-4 border-t border-blue-400/20">
            <button
              type="submit"
              disabled={!email.trim() || validating || !verificationCode.trim()}
              className="group relative inline-flex items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 px-6 py-3 font-bold text-white shadow-[0_0_40px_rgba(59,130,246,0.4)] hover:shadow-[0_0_60px_rgba(59,130,246,0.8)] hover:scale-105 transition-all duration-300 border border-cyan-400/40 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
            >
              <span>{validating ? 'Verifying...' : 'Verify & Access'}</span>
            </button>
          </div>
        ) : null}
      </form>
    </Dialog>
  );
});
