import { type ReactNode, memo, useCallback, useMemo } from 'react';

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
  getRemoteWorkspaceIdFromLocation,
  resolveWorkspaceIconUrl,
  setPublicChatAuthSessionId,
  setRemoteUserEmail,
} from '../config/api';
import { getVanityBrandingForHostname } from '../config/vanityBranding';
import { applyRemoteResolvedContextPayload } from '../stores/remoteResolvedContextStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import {
  getPersistedWorkspaceAccess,
  useWorkspaceAccessStore,
} from '../stores/workspaceAccessStore';
import { authenticateRemoteSurface } from '../utils/remoteSurfaceAuthApi';
import type { AglitWebsiteBranding } from './aglit/aglitWorkspaceModel';

const DEFAULT_REMOTE_COMPANY_NAME = 'Aglit AI';
const DEFAULT_REMOTE_COMPANY_LOGO_SRC = '/logo-icon.png';
const COMPANY_LOGIN_TEST_BYPASS_EMAILS = new Set(['allen@aglit.ai']);

interface CompanyEmailLoginDialogProps {
  isOpen: boolean;
  onSuccess: (payload?: CompanyEmailLoginSuccessPayload) => void;
  contextPanel?: ReactNode;
  /** Verify the account without bootstrapping a device the invitee cannot access yet. */
  userGlobal?: boolean;
}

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

const isCompanyLoginTestBypassEmail = (email: string): boolean =>
  COMPANY_LOGIN_TEST_BYPASS_EMAILS.has(email.trim().toLowerCase());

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
}: CompanyEmailLoginDialogProps) {
  const activeWorkspaceAccess = useWorkspaceAccessStore(state => state.activeAccess);
  const setActiveWorkspaceAccess = useWorkspaceAccessStore(state => state.setActiveAccess);
  const clearActiveWorkspaceAccess = useWorkspaceAccessStore(state => state.clearActiveAccess);
  const publicApiClient = useMemo(
    () =>
      createPublicApiClient({
        baseUrl: resolveCanonicalPublicAppOrigin(),
        credentials: 'include',
      }),
    []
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

  const workspaceId = useMemo(() => {
    if (userGlobal || typeof window === 'undefined') {
      return null;
    }
    return getRemoteWorkspaceIdFromLocation();
  }, [userGlobal]);
  const deviceId = useMemo(() => {
    if (userGlobal || typeof window === 'undefined') {
      return null;
    }
    return getRemoteDeviceId();
  }, [userGlobal]);
  const remoteResolvedContext = useRemoteScopeStore(state => state.activeContext);
  const publicLoginHint = useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }
    const injected = (window as any).__AGLIT_PUBLIC_LOGIN_HINT__;
    return injected && typeof injected === 'object'
      ? (injected as Pick<
          WorkspaceAccessPayload,
          'companyLogoUrl' | 'remoteAccessAllowedEmailPatterns' | 'websiteBranding'
        >)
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
      remoteResolvedContext &&
      typeof remoteResolvedContext.workspaceId === 'string' &&
      remoteResolvedContext.workspaceId.trim() === workspaceId
        ? ({
            workspaceId: remoteResolvedContext.workspaceId,
            slug:
              remoteResolvedContext.slug ||
              remoteResolvedContext.displayName ||
              remoteResolvedContext.workspaceId,
            displayName: remoteResolvedContext.displayName,
            companyName: remoteResolvedContext.companyName,
            organizationName: remoteResolvedContext.organizationName,
            teamName: remoteResolvedContext.teamName,
            companyLogoUrl: remoteResolvedContext.companyLogoUrl,
            remoteAccessAllowedEmailPatterns:
              remoteResolvedContext.remoteAccessAllowedEmailPatterns,
            websiteBranding: remoteResolvedContext.websiteBranding,
            primaryAssistantAgentId: remoteResolvedContext.resolvedAgentId,
            primaryAssistantName: remoteResolvedContext.resolvedAgentName,
            primaryAssistantShortDescription: remoteResolvedContext.resolvedAgentShortDescription,
            primaryAssistantExamplePhrases: remoteResolvedContext.resolvedAgentExamplePhrases,
          } as Partial<WorkspaceAccessPayload>)
        : null;
    return activeAccess ?? fallbackAccess ?? persistedWorkspaceAccess;
  }, [activeWorkspaceAccess, persistedWorkspaceAccess, remoteResolvedContext, workspaceId]);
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
    return DEFAULT_REMOTE_COMPANY_NAME;
  }, [vanityBrandingHint, workspaceAccessHint]);
  const resolvedAllowedEmailPatterns = useMemo(() => {
    if (
      Array.isArray(vanityBrandingHint?.remoteAccessAllowedEmailPatterns) &&
      vanityBrandingHint.remoteAccessAllowedEmailPatterns.length > 0
    ) {
      return vanityBrandingHint.remoteAccessAllowedEmailPatterns;
    }
    if (Array.isArray(publicLoginHint?.remoteAccessAllowedEmailPatterns)) {
      const patterns = publicLoginHint.remoteAccessAllowedEmailPatterns.filter(
        (pattern): pattern is string => typeof pattern === 'string' && pattern.trim().length > 0
      );
      if (patterns.length > 0) {
        return patterns;
      }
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
  }, [publicLoginHint, vanityBrandingHint, workspaceAccessHint]);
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
      if (userGlobal) return null;
      const normalizedEmail = rawEmail.trim().toLowerCase();
      if (isCompanyLoginTestBypassEmail(normalizedEmail)) {
        return null;
      }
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
    [companyScopedEmailDomainHint, resolvedAllowedEmailPatterns, userGlobal]
  );
  const companyLogoSrc = useMemo(() => {
    let raw: string | null = null;
    if (
      typeof vanityBrandingHint?.companyLogoUrl === 'string' &&
      vanityBrandingHint.companyLogoUrl.trim().length > 0
    ) {
      raw = vanityBrandingHint.companyLogoUrl;
    } else if (
      typeof publicLoginHint?.companyLogoUrl === 'string' &&
      publicLoginHint.companyLogoUrl.trim().length > 0
    ) {
      raw = publicLoginHint.companyLogoUrl;
    } else if (
      typeof workspaceAccessHint?.companyLogoUrl === 'string' &&
      workspaceAccessHint.companyLogoUrl.trim().length > 0
    ) {
      raw = workspaceAccessHint.companyLogoUrl;
    }
    const normalizedWorkspaceId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      return DEFAULT_REMOTE_COMPANY_LOGO_SRC;
    }
    const trimmedRaw = raw.trim();
    if (
      trimmedRaw.startsWith('/api/workspace-branding') ||
      trimmedRaw.startsWith('/remote-access/api/workspace-branding')
    ) {
      return DEFAULT_REMOTE_COMPANY_LOGO_SRC;
    }
    if (
      normalizedWorkspaceId &&
      !/^https?:\/\//i.test(trimmedRaw) &&
      !trimmedRaw.startsWith('/') &&
      !trimmedRaw.startsWith('./') &&
      !trimmedRaw.startsWith('../')
    ) {
      return (
        resolveWorkspaceIconUrl(normalizedWorkspaceId, trimmedRaw) ??
        DEFAULT_REMOTE_COMPANY_LOGO_SRC
      );
    }
    if (/^https?:\/\//i.test(trimmedRaw)) {
      return trimmedRaw;
    }
    if (trimmedRaw.startsWith('/')) {
      return (
        resolveWorkspaceIconUrl(normalizedWorkspaceId || undefined, trimmedRaw) ??
        DEFAULT_REMOTE_COMPANY_LOGO_SRC
      );
    }
    if (normalizedWorkspaceId) {
      return (
        resolveWorkspaceIconUrl(normalizedWorkspaceId, trimmedRaw) ??
        DEFAULT_REMOTE_COMPANY_LOGO_SRC
      );
    }
    return DEFAULT_REMOTE_COMPANY_LOGO_SRC;
  }, [publicLoginHint, vanityBrandingHint, workspaceAccessHint, workspaceId]);

  const requestEmailCode = useCallback(
    async (rawEmail: string): Promise<EmailLoginDialogRequestCodeResult> => {
      const normalizedEmail = rawEmail.trim().toLowerCase();
      if (!normalizedEmail) {
        return { ok: false, message: 'Email is required.' };
      }
      const companyScopedError = validateCompanyScopedEmail(normalizedEmail);
      if (companyScopedError) {
        return { ok: false, message: companyScopedError };
      }

      try {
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
    [deviceId, validateCompanyScopedEmail, workspaceId]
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
      const companyScopedError = validateCompanyScopedEmail(normalizedEmail);
      if (companyScopedError) {
        return { ok: false, message: companyScopedError };
      }

      try {
        const verifyPayload = await publicApiClient.invoke('/auth/email/verify-code', {
          email: normalizedEmail,
          code,
        });
        writeCurrentOriginSessionCookies({
          sessionId: typeof verifyPayload.sessionId === 'string' ? verifyPayload.sessionId : null,
          csrfToken: typeof verifyPayload.csrfToken === 'string' ? verifyPayload.csrfToken : null,
        });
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

      if (!workspaceId && !deviceId) {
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
          request: async authBody => {
            const authenticateResult = await authenticateRemoteSurface({
              workspaceId,
              deviceId,
              includeRemoteSessionToken: false,
              headers: deviceId
                ? {
                    'X-Aglit-Device-Label': resolvedCompanyName || `remote-device:${deviceId}`,
                    'X-Aglit-User-Email': normalizedEmail,
                  }
                : { 'X-Aglit-User-Email': normalizedEmail },
              body: {
                ...authBody,
                ...(workspaceId ? { workspaceId } : {}),
                ...(deviceId ? { deviceId } : {}),
              },
            });
            if (!authenticateResult.ok || authenticateResult.payload?.authenticated !== true) {
              payload = authenticateResult.payload;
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
        const message =
          payload && typeof payload.message === 'string'
            ? payload.message
            : 'Invalid or expired verification code.';
        return { ok: false, message };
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

      const successPayload = {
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
      } satisfies CompanyEmailLoginSuccessPayload;

      return { ok: true, payload: successPayload };
    },
    [
      clearActiveWorkspaceAccess,
      deviceId,
      resolvedCompanyName,
      setActiveWorkspaceAccess,
      validateCompanyScopedEmail,
      workspaceId,
    ]
  );

  return (
    <SharedCompanyEmailLoginDialog
      isOpen={isOpen}
      title="Login"
      emailPromptText={emailPromptText}
      emailPlaceholder={emailPlaceholder}
      onRequestCode={requestEmailCode}
      onVerifyCode={verifyEmailCode}
      onSuccess={payload => {
        onSuccess(payload as CompanyEmailLoginSuccessPayload | undefined);
      }}
      onDialogShown={() => {
        trackEvent('remote_chat_email_login_prompt_shown');
      }}
      showHeader
      showCloseButton={false}
      companyLogoSrc={companyLogoSrc}
      companyName={resolvedCompanyName}
      contextPanel={contextPanel}
      className="w-full max-w-md"
      contentClassName="px-4 py-4 sm:px-6 sm:py-6"
      headerClassName="px-4 py-4 sm:px-6 sm:py-5"
    />
  );
});
