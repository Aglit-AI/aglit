import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { REMOTE_ACCESS_PREFIXES, RuntimeApiEndpoint, requestRuntimeApi } from '@aglit-ai/types';
import { Loader2, Smartphone } from 'lucide-react';

import App from '../App';
import analyticsService from '../analytics';
import { getRemoteUserAuthHeaders, setDesktopDirectUrl } from '../config/api';
import type { View } from '../stores/pageStore';
import { useSelectedWorkspaceStore } from '../stores/selectedWorkspaceStore';
import { useWorkspaceAccessStore } from '../stores/workspaceAccessStore';
import { logoutRemoteAuthSession } from '../utils/remoteAuthSession';
import {
  buildRemoteAuthenticatedAccountState,
  fetchRemoteAuthenticatedAccountEmail,
} from '../utils/remoteAuthenticatedAccount';

const IOS_APP_STORE_URL = 'https://apps.apple.com/us/app/aglit-ai/id6754395814';
const ANDROID_PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=ai.aglit.mobile';

const detectMobileEmbed = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const bridge = (window as any).ReactNativeWebView;
  if (typeof bridge?.postMessage === 'function') {
    return true;
  }
  if ((window as any).__AGLIT_MOBILE_CLIENT__ === true) {
    return true;
  }
  if (typeof (window as any).__AGLIT_MOBILE_SIGN_REQUEST__ === 'function') {
    return true;
  }
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('client') === 'mobile';
  } catch {
    return false;
  }
};

const detectMobileBrowser = (): boolean => {
  if (typeof window === 'undefined' || typeof navigator === 'undefined' || detectMobileEmbed()) {
    return false;
  }

  const userAgent = (navigator.userAgent || '').toLowerCase();
  const isMobileUserAgent = /(android|iphone|ipad|ipod|mobile|iemobile|blackberry|opera mini)/.test(
    userAgent
  );
  const hasCoarsePointer =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false;

  return isMobileUserAgent || (hasCoarsePointer && window.innerWidth <= 1024);
};

interface MobileAppDownloadHintProps {
  bestExperienceLabel: string;
  downloadAppLabel: string;
  downloadAndroidAppLabel: string;
  orLabel: string;
  onDownloadClick: (platform: 'ios' | 'android') => void;
}

function MobileAppDownloadHint({
  bestExperienceLabel,
  downloadAppLabel,
  downloadAndroidAppLabel,
  orLabel,
  onDownloadClick,
}: MobileAppDownloadHintProps) {
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-30 flex justify-center px-3 pb-3 pt-[calc(env(safe-area-inset-top,0px)+0.75rem)]">
      <div className="pointer-events-auto w-full max-w-xl rounded-2xl border border-sky-400/20 bg-slate-900/92 p-4 shadow-2xl shadow-slate-950/40 backdrop-blur">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full border border-sky-400/25 bg-sky-500/10 text-sky-300">
            <Smartphone className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-slate-50">
              Download the mobile app for the best mobile experience.
            </p>
            <p className="mt-1 text-xs leading-relaxed text-slate-300">
              <a
                href={IOS_APP_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-sky-300 underline underline-offset-2"
                onClick={() => onDownloadClick('ios')}
              >
                {downloadAppLabel}
              </a>
              <span className="mx-1.5">{orLabel}</span>
              <a
                href={ANDROID_PLAY_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-sky-300 underline underline-offset-2"
                onClick={() => onDownloadClick('android')}
              >
                {downloadAndroidAppLabel}
              </a>{' '}
              {bestExperienceLabel}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

const getInitialRemoteViewFromUrl = (): View => {
  if (typeof window === 'undefined') {
    return 'new-chat';
  }
  const params = new URLSearchParams(window.location.search);
  const sessionId = params.get('sessionId')?.trim();
  if (sessionId) {
    return 'chat';
  }
  const normalized = params.get('surface')?.trim().toLowerCase();
  if (normalized === 'home') {
    return 'home';
  }
  return 'new-chat';
};

export function RemoteDesktopPage() {
  const { t } = useTypedTranslation();
  const clearActiveWorkspaceAccess = useWorkspaceAccessStore(state => state.clearActiveAccess);
  const clearSelectedWorkspaceState = useSelectedWorkspaceStore(
    state => state.clearSelectedWorkspaceState
  );
  const shouldShowMobileAppHint = useMemo(() => detectMobileBrowser(), []);
  const initialView = useMemo(() => getInitialRemoteViewFromUrl(), []);
  const [isInitializing, setIsInitializing] = useState(true);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [authenticatedAccountLabel, setAuthenticatedAccountLabel] = useState<string | null>(null);
  const [authenticatedAccountSecondaryLabel, setAuthenticatedAccountSecondaryLabel] = useState<
    string | null
  >(null);
  const [authenticatedAccountUsesUserOauth, setAuthenticatedAccountUsesUserOauth] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    (window as any).__CHAT_MODE__ = 'user';
    (window as any).__REMOTE_CHAT_SCOPE__ = 'user';
    (window as any).__REMOTE_RUNTIME_API_BASE_PATH__ = REMOTE_ACCESS_PREFIXES.user;
    if (window.location?.origin) {
      (window as any).__API_BASE_URL__ = `${window.location.origin}${REMOTE_ACCESS_PREFIXES.user}`;
    }
  }, []);

  const runAuthCheck = useCallback(async () => {
    try {
      setIsInitializing(true);
      clearActiveWorkspaceAccess();
      clearSelectedWorkspaceState();

      const response = await requestRuntimeApi({
        baseUrl: `${window.location.origin}${REMOTE_ACCESS_PREFIXES.user}`,
        endpoint: RuntimeApiEndpoint.CHECK_AUTH,
        params: {},
        context: 'user',
        headers: { ...getRemoteUserAuthHeaders() },
        credentials: 'include',
      });
      setDesktopDirectUrl(response.headers.get('x-aglit-proxied-origin'));

      let payload: any = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }

      if (response.ok && payload?.authenticated === true) {
        const fetchedUserEmail = await fetchRemoteAuthenticatedAccountEmail();
        const accountState = buildRemoteAuthenticatedAccountState({
          authMode: payload?.authMode,
          authenticatedEmail: payload?.authenticatedEmail,
          fetchedUserEmail,
          apiKeyName: payload?.aglitAccess?.apiKeyName,
          apiKeyId: payload?.aglitAccess?.apiKeyId,
        });
        setAuthenticatedAccountLabel(accountState.label);
        setAuthenticatedAccountSecondaryLabel(accountState.secondaryLabel);
        setAuthenticatedAccountUsesUserOauth(accountState.includeUserOauth);
        setError(null);
        setIsAuthenticated(true);
        return;
      }

      setAuthenticatedAccountLabel(null);
      setAuthenticatedAccountSecondaryLabel(null);
      setAuthenticatedAccountUsesUserOauth(false);
      setIsAuthenticated(false);
      setError(
        typeof payload?.message === 'string'
          ? payload.message
          : 'Unable to validate remote desktop access.'
      );
    } catch (authError) {
      console.error('[RemoteDesktopPage] Auth check failed:', authError);
      setAuthenticatedAccountLabel(null);
      setAuthenticatedAccountSecondaryLabel(null);
      setAuthenticatedAccountUsesUserOauth(false);
      setIsAuthenticated(false);
      setError(t('dialogs.apiKeyLogin.connectionError'));
    } finally {
      setIsInitializing(false);
    }
  }, [clearActiveWorkspaceAccess, clearSelectedWorkspaceState, t]);

  useEffect(() => {
    void runAuthCheck();
  }, [runAuthCheck]);

  useEffect(() => {
    return () => {
      clearActiveWorkspaceAccess();
    };
  }, [clearActiveWorkspaceAccess]);

  const handleMobileAppDownloadClick = useCallback((platform: 'ios' | 'android') => {
    analyticsService.trackEvent('download_click', {
      platform,
      surface: 'remote_desktop_page',
      asset_type: 'mobile_app',
    });
  }, []);

  const handleAccountLogout = useCallback(async () => {
    await logoutRemoteAuthSession({ includeUserOauth: authenticatedAccountUsesUserOauth });
    setAuthenticatedAccountLabel(null);
    setAuthenticatedAccountSecondaryLabel(null);
    setAuthenticatedAccountUsesUserOauth(false);
    setIsAuthenticated(false);
    setError(null);
    void runAuthCheck();
  }, [authenticatedAccountUsesUserOauth, runAuthCheck]);

  if (error) {
    return (
      <div className="safe-area-container flex min-h-screen w-full items-center justify-center bg-slate-950 px-6 text-slate-100">
        {shouldShowMobileAppHint ? (
          <MobileAppDownloadHint
            bestExperienceLabel={t('home.anywhereAccess.bestExperience')}
            downloadAppLabel={t('home.anywhereAccess.downloadApp')}
            downloadAndroidAppLabel={t('home.anywhereAccess.downloadAndroidApp')}
            orLabel={t('home.anywhereAccess.or')}
            onDownloadClick={handleMobileAppDownloadClick}
          />
        ) : null}
        <div className="max-w-md rounded-xl border border-slate-700/70 bg-slate-900/80 p-6">
          <h2 className="text-lg font-semibold">Error</h2>
          <p className="mt-2 text-sm text-slate-300">{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="safe-area-container flex h-screen min-h-screen w-full flex-col bg-slate-950">
      {shouldShowMobileAppHint ? (
        <MobileAppDownloadHint
          bestExperienceLabel={t('home.anywhereAccess.bestExperience')}
          downloadAppLabel={t('home.anywhereAccess.downloadApp')}
          downloadAndroidAppLabel={t('home.anywhereAccess.downloadAndroidApp')}
          orLabel={t('home.anywhereAccess.or')}
          onDownloadClick={handleMobileAppDownloadClick}
        />
      ) : null}
      {isInitializing && !isAuthenticated ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="flex flex-col items-center gap-3 text-slate-300">
            <Loader2 className="h-7 w-7 animate-spin text-blue-400" />
            <p className="text-sm">Loading...</p>
          </div>
        </div>
      ) : isAuthenticated ? (
        <App
          remoteScoped={true}
          initialView={initialView}
          hideRemoteWorkspaceBanner={true}
          remoteAccountLabel={authenticatedAccountLabel}
          remoteAccountSecondaryLabel={authenticatedAccountSecondaryLabel}
          onRemoteAccountLogout={handleAccountLogout}
        />
      ) : null}
    </div>
  );
}
