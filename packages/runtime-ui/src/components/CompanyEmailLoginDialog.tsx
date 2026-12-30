import { isStandaloneServer } from '../config/standaloneServer';
import { browserAccountServerOrigin, saveBrowserAccountServerSession } from '../config/browserAccountServer';
import type { NativeAccountSession } from '../../../host-setup-shared/src/account-server/controller';
import { AccountServerSettings } from './settings/AccountServerSettings';
import { privateDevAccountValue } from '../../../types/src/private-dev-account';
import { type ReactNode, memo, useCallback, useMemo, useRef } from 'react';

import { createPublicApiClient } from '@aglit-ai/public-api-client';
import {
  type EmailLoginDialogRequestCodeResult,
  type EmailLoginDialogVerifyCodeResult,
  CompanyEmailLoginDialog as SharedCompanyEmailLoginDialog,
} from '@aglit-ai/shared-ui';
import {
  getLocalPublicApiOrigin,
  getProductionAppOrigin,
  isLocalDevHostname,
} from '@aglit-ai/types';

import analyticsService from '../analytics';
import { runtimeAPI } from '../api/runtime-api';
import {
  getRemoteDeviceId,
  getRemoteSessionClientId,
  setPublicChatAuthSessionId,
  setRemoteUserEmail,
} from '../config/api';
import { applyRemoteResolvedContextPayload } from '../stores/remoteResolvedContextStore';
import { authenticateRemoteSurface } from '../utils/remoteSurfaceAuthApi';

const DEFAULT_REMOTE_COMPANY_NAME = 'Aglit Labs';
const DEFAULT_REMOTE_COMPANY_LOGO_SRC = '/logo-icon.png';

type NativeEmailSignIn = (input: { email: string; code?: string; signupDeclaration?: string } | null) =>
  Promise<{ available: boolean; ok: boolean; message?: string }>;

interface CompanyEmailLoginDialogProps {
  isOpen: boolean;
  onSuccess: (payload?: CompanyEmailLoginSuccessPayload) => void;
  contextPanel?: ReactNode;
  /** Verify the account without bootstrapping a device the invitee cannot access yet. */
  userGlobal?: boolean;
  embedded?: boolean;
  onGoogleSignIn?: () => void;
}

export interface CompanyEmailLoginSuccessPayload {
  authenticated?: boolean;
  authenticatedEmail?: string;
  resolvedEmployeeId?: string;
  resolvedAgentName?: string;
  resolvedAgentShortDescription?: string;
  deviceId?: string;
  deviceName?: string;
  availableDevices?: Array<{
    deviceId: string;
    deviceName?: string;
  }>;
}


const isLocalHostLike = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized.endsWith('.localhost')
  );
};

const canWriteCurrentOriginSessionCookies = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return (
    isLocalHostLike(normalized) ||
    isLocalDevHostname(normalized) ||
    normalized === 'console.aglit.ai' ||
    normalized.endsWith('.aglit.ai')
  );
};

const getConfiguredPublicApiOriginOverride = (): string | null => {
  const privateDevOrigin = privateDevAccountValue('appOrigin', '');
  if (privateDevOrigin) return privateDevOrigin;
  const configured =
    typeof import.meta !== 'undefined' &&
    typeof import.meta.env?.VITE_PUBLIC_API_BASE_URL === 'string'
      ? import.meta.env.VITE_PUBLIC_API_BASE_URL.trim()
      : '';
  if (!configured) {
    return null;
  }
  try {
    const configuredUrl = new URL(configured, window.location.origin);
    const currentHost = window.location.hostname.trim().toLowerCase();
    const loopbackHosts = new Set(['localhost', '127.0.0.1']);
    if (loopbackHosts.has(configuredUrl.hostname) && !loopbackHosts.has(currentHost)) {
      return null;
    }
    if (
      loopbackHosts.has(configuredUrl.hostname) &&
      loopbackHosts.has(currentHost) &&
      configuredUrl.hostname !== currentHost
    ) {
      configuredUrl.hostname = currentHost;
    }
    return configuredUrl.origin;
  } catch {
    return null;
  }
};

const resolveCanonicalPublicAppOrigin = (): string => {
  if (typeof window === 'undefined' || typeof window.location?.origin !== 'string') {
    return getProductionAppOrigin();
  }

  const configuredOrigin = getConfiguredPublicApiOriginOverride();
  if (configuredOrigin) {
    return configuredOrigin;
  }

  const hostname = window.location.hostname.trim().toLowerCase();
  if (
    hostname === 'console.aglit.ai' ||
    hostname === 'console.aglit.test' ||
    hostname === 'console.aglit.app' ||
    hostname === 'app.localhost'
  ) {
    return window.location.origin;
  }
  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    return getLocalPublicApiOrigin(hostname);
  }
  if (
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.aglit.test') ||
    hostname.endsWith('.aglit.app') ||
    hostname.endsWith('.aglit.ai')
  ) {
    return window.location.origin;
  }
  return window.location.origin;
};

const writeCurrentOriginSessionCookies = (payload: {
  sessionId?: string | null;
  csrfToken?: string | null;
}) => {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return;
  }
  if (!canWriteCurrentOriginSessionCookies(window.location.hostname)) {
    return;
  }

  const attributes = ['path=/', 'SameSite=Lax'];
  if (payload.sessionId) {
    document.cookie = `aglit_session_id=${encodeURIComponent(payload.sessionId)}; ${attributes.join('; ')}`;
  }
  if (payload.csrfToken) {
    document.cookie = `aglit_csrf_token=${encodeURIComponent(payload.csrfToken)}; ${attributes.join('; ')}`;
  }
};

export const CompanyEmailLoginDialog = memo(function CompanyEmailLoginDialog({
  isOpen,
  onSuccess,
  contextPanel = null,
  userGlobal = false,
  embedded = false,
  onGoogleSignIn,
}: CompanyEmailLoginDialogProps) {
  const selectedAccountOrigin = useMemo(() => browserAccountServerOrigin(), []);
  const publicApiOrigin = useMemo(() => selectedAccountOrigin ?? resolveCanonicalPublicAppOrigin(), [selectedAccountOrigin]);
  const publicApiClient = useMemo(
    () => createPublicApiClient({baseUrl: publicApiOrigin, credentials: selectedAccountOrigin ? 'omit' : 'include'}),
    [publicApiOrigin, selectedAccountOrigin]
  );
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

  const deviceId = useMemo(() => {
    if (userGlobal || typeof window === 'undefined') {
      return null;
    }
    return getRemoteDeviceId();
  }, [userGlobal]);
  // Pin the account-bootstrap transport when requesting a code. A browser
  // cookie does not establish the original native profile's account owner.
  const nativeEmailSignIn = useRef<NativeEmailSignIn>(undefined);
  const resolvedCompanyName = DEFAULT_REMOTE_COMPANY_NAME;
  const emailPromptText = 'Use your email to continue. We will send a one-time verification code.';
  const emailPlaceholder = 'Email address';
  const companyLogoSrc = userGlobal ? '/favicon.png' : DEFAULT_REMOTE_COMPANY_LOGO_SRC;

  const requestEmailCode = useCallback(
    async (rawEmail: string): Promise<EmailLoginDialogRequestCodeResult> => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      if (!normalizedEmail) {
        return { ok: false, message: 'Email is required.' };
      }


      try {
        if (selectedAccountOrigin && browserAccountServerOrigin() !== selectedAccountOrigin) throw Error('Account server changed.');
        const native = (window as Window & {
          electronAPI?: { devEmailSignIn?: NativeEmailSignIn };
        }).electronAPI?.devEmailSignIn;
        if (native && (await native(null)).available) {
          nativeEmailSignIn.current = native;
          const result = await native({ email: normalizedEmail });
          return result.ok
            ? { ok: true }
            : { ok: false, message: result.message || 'Native account sign-in failed.' };
        }
        nativeEmailSignIn.current = undefined;
        await publicApiClient.invoke('/auth/email/request-code', {
          email: normalizedEmail,
        });
        return { ok: true };
      } catch (requestError) {
        return {
          ok: false,
          message: requestError instanceof Error ? requestError.message : 'Unable to send code.',
        };
      }
    },
    [publicApiClient, selectedAccountOrigin]
  );

  const verifyEmailCode = useCallback(
    async (
      rawEmail: string,
      rawCode: string
    ): Promise<EmailLoginDialogVerifyCodeResult<CompanyEmailLoginSuccessPayload>> => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      const code = rawCode.trim();
      if (!normalizedEmail || !code) {
        return { ok: false, message: 'Email and code are required.' };
      }


      try {
        if (selectedAccountOrigin && browserAccountServerOrigin() !== selectedAccountOrigin) throw Error('Account server changed.');
        const native = nativeEmailSignIn.current;
        if (native) {
          const result = await native({ email: normalizedEmail, code, signupDeclaration: 'age-and-terms-2026-12-14' });
          if (!result.available || !result.ok) return { ok: false, message: result.message || 'Native account sign-in failed.' };
          // This establishes the local account only. Normal bootstrap must still
          // verify device access; never manufacture pairing or browser cookies.
          return { ok: true, payload: { authenticated: false, authenticatedEmail: normalizedEmail } };
        }
        const verifyPayload = await publicApiClient.invoke('/auth/email/verify-code', {
          signupDeclaration: 'age-and-terms-2026-12-14',
          email: normalizedEmail,
          code,
        });
        if (selectedAccountOrigin) {
          const accountSession = verifyPayload as unknown as NativeAccountSession;
          if (accountSession.user?.email !== normalizedEmail) throw Error('Account response did not match the verified email.');
          saveBrowserAccountServerSession(selectedAccountOrigin, accountSession);
        } else {
          writeCurrentOriginSessionCookies({
            sessionId: typeof verifyPayload.sessionId === 'string' ? verifyPayload.sessionId : null,
            csrfToken: typeof verifyPayload.csrfToken === 'string' ? verifyPayload.csrfToken : null,
          });
        }
        if (typeof verifyPayload.sessionId === 'string') {
          setPublicChatAuthSessionId(verifyPayload.sessionId);
        }
        setRemoteUserEmail(normalizedEmail);
      } catch (verifyError) {
        return {
          ok: false,
          message:
            verifyError instanceof Error && verifyError.message.trim().length > 0
              ? verifyError.message
              : 'Invalid or expired verification code.',
        };
      }

      if (!deviceId) {
        setRemoteUserEmail(normalizedEmail);
        return {
          ok: true,
          payload: {
            authenticated: false,
            authenticatedEmail: normalizedEmail,
          },
        };
      }

      const clientInstanceId = getRemoteSessionClientId();
      let payload: any = null;
      try {
        const result = await runtimeAPI.authenticateAndCommitSecurityBootstrap({
          clientInstanceId,
          logPrefix: '[CompanyEmailLoginDialog]',
          request: async (authBody, { requestNonce }) => {
            const authenticateResult = await authenticateRemoteSurface({
              deviceId,
              bootstrapNonce: requestNonce,
              includeRemoteSessionToken: false,
              headers: deviceId
                ? {
                    'X-Aglit-Device-Label': resolvedCompanyName || `remote-device:${deviceId}`,
                    'X-Aglit-User-Email': normalizedEmail,
                  }
                : { 'X-Aglit-User-Email': normalizedEmail },
              body: {
                ...authBody,
                ...(deviceId ? { deviceId } : {}),
              },
            });
            payload = authenticateResult.payload;
            if (!authenticateResult.ok) {
              return null;
            }
            return authenticateResult.payload;
          },
        });
        payload = result?.payload ?? payload;
      } catch (storeError) {
        return {
          ok: false,
          message:
            storeError instanceof Error
              ? storeError.message
              : 'Unable to store encryption keys for this session.',
        };
      }

      if (payload?.authenticated !== true) {
        // The account code was already verified by the public API. A device
        // challenge is a separate step and must not be reported as a bad code.
        // The caller rechecks this device and opens its existing pairing flow.
        return { ok: true, payload: { authenticated: false, authenticatedEmail: normalizedEmail } };
      }

      setRemoteUserEmail(normalizedEmail);
      applyRemoteResolvedContextPayload(payload);
      const successPayload = {
        authenticated: payload?.authenticated === true,
        authenticatedEmail:
          typeof payload?.authenticatedEmail === 'string' ? payload.authenticatedEmail : undefined,
        resolvedEmployeeId:
          typeof payload?.resolvedEmployeeId === 'string' ? payload.resolvedEmployeeId : undefined,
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
      } satisfies CompanyEmailLoginSuccessPayload;

      return { ok: true, payload: successPayload };
    },
    [
      deviceId,
      resolvedCompanyName,
      publicApiClient,
      selectedAccountOrigin,
    ]
  );

  if (isStandaloneServer()) {
    return isOpen && embedded ? <AccountServerSettings loginOnly onSignedIn={email => onSuccess({authenticatedEmail:email})}/> : isOpen ? <main className="flex min-h-screen items-center justify-center bg-[#fbfbfc] p-5"><div className="w-full max-w-md"><AccountServerSettings loginOnly onSignedIn={email => onSuccess({authenticatedEmail:email})}/></div></main> : null;
  }

  return (
    <SharedCompanyEmailLoginDialog
      isOpen={isOpen}
      title="Login"
      emailPromptText={embedded ? '' : emailPromptText}
      emailPlaceholder={emailPlaceholder}
      onRequestCode={requestEmailCode}
      onGoogleSignIn={onGoogleSignIn}
      onVerifyCode={verifyEmailCode}
      onSuccess={payload => {
        onSuccess(payload as CompanyEmailLoginSuccessPayload | undefined);
      }}
      onDialogShown={() => {
        trackEvent('remote_chat_email_login_prompt_shown');
      }}
      showHeader={!embedded}
      showCloseButton={false}
      companyLogoSrc={companyLogoSrc}
      companyName={resolvedCompanyName}
      contextPanel={contextPanel}
      className={embedded ? "invitation-email-form" : "w-full max-w-md"}
      contentClassName={embedded ? "p-0" : "px-4 py-4 sm:px-6 sm:py-6"}
      headerClassName="px-4 py-4 sm:px-6 sm:py-5"
    />
  );
});
