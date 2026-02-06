import {
  LANGUAGE_METADATA,
  type LanguagePreference,
  type PrimaryLanguageCode,
  SYSTEM_LANGUAGE,
  getLanguageOptions,
  getLanguagePreference,
  getSystemLanguage,
  setLanguagePreference,
  useTypedTranslation,
} from '@/i18n';
import { type ProviderSetupStatus, fetchProviderSetupStatus } from '@/utils/setupChecks';

import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';

import {
  type AggregatedBugReport,
  ChatApiEndpoint,
  type Provider,
  type User as UserType,
  getProviderLogoFile,
  normalizeProviderInput,
  providerDisplayLabel,
  requestChatApi,
} from '@aglit-ai/types';
import {
  AlertOctagon,
  Bot,
  BrainCircuit,
  Check,
  CheckCircle,
  ChevronDown,
  Crown,
  Download,
  Earth,
  Eye,
  Fingerprint,
  FlaskConical,
  Globe,
  Mic,
  Speaker,
  Square,
  Trash2,
} from 'lucide-react';

import { typedApi } from '../../api/desktop-api';
import { getApiUrl } from '../../config/api';
import { p1_chatTools, p1_systemTools } from '../../generated/tool-client';
import { useAutoUpdater } from '../../hooks/useAutoUpdater';
import { useUserContext } from '../../hooks/useUser';
import { useProviderSettingsStore } from '../../stores/providerSettingsStore';
import { useSessionStreamingStore } from '../../stores/sessionStreamingStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { getAssetPath } from '../../utils/assets';
import { requireTouchId, shouldRequireTouchId } from '../../utils/touchId';
import { Dialog } from '../Dialog';
import { UpgradePlanDialog } from '../UpgradePlanDialog';
import { VoiceProviderSetupDialog } from '../setup/VoiceProviderSetupDialog';
import { SttCorrectionsCard } from './SttCorrectionsCard';

type SystemBugReportRow = AggregatedBugReport;

interface SettingsDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export const SettingsDialog = memo(function SettingsDialog({
  isOpen,
  onClose,
}: SettingsDialogProps) {
  const { t } = useTypedTranslation();
  const { defaultTab } = useSettingsStore();
  const { checkForUpdates, updateStatus, isElectron } = useAutoUpdater();
  const { subscription } = useUserContext();
  const {
    toolApprovalMode,
    setToolApprovalMode,
    proactiveAgentModeEnabled,
    setProactiveAgentModeEnabled,
    wakeWordSummonEnabled,
    setWakeWordSummonEnabled,
    wakeWordSummonMode,
    setWakeWordSummonMode,
    interactiveLearningEnabled,
    setInteractiveLearningEnabled,
    interactiveLearningDiarizationEnabled,
    setInteractiveLearningDiarizationEnabled,
    showHiddenChats,
    setShowHiddenChats,
    showEnterpriseExtensionSetup,
    setShowEnterpriseExtensionSetup,
    biometricToolApprovalEnabled,
    setBiometricToolApprovalEnabled,
    speakReasoningEnabled,
    setSpeakReasoningEnabled,
    ttsModel,
  } = useProviderSettingsStore();

  // Local state
  const [user, setUser] = useState<UserType | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [systemBugReports, setSystemBugReports] = useState<SystemBugReportRow[]>([]);
  const [systemBugLoading, setSystemBugLoading] = useState(false);
  const [systemBugError, setSystemBugError] = useState<string | null>(null);
  const [isBugDialogOpen, setIsBugDialogOpen] = useState(false);
  const [apiHint, setApiHint] = useState<string | null>(null);

  const [settingsTab, setSettingsTab] = useState<
    'account' | 'preferences' | 'accessibility' | 'ai' | 'system' | 'developer'
  >(
    defaultTab === 'account' ||
      defaultTab === 'preferences' ||
      defaultTab === 'accessibility' ||
      defaultTab === 'system' ||
      defaultTab === 'developer'
      ? defaultTab
      : 'account'
  );
  const [developerUnlockKeypressCount, setDeveloperUnlockKeypressCount] = useState(0);
  const [voiceSettingsMode, setVoiceSettingsMode] = useState<'tts' | 'stt' | 'avatar' | null>(null);
  const developerTabUnlocked = developerUnlockKeypressCount >= 7;
  const settingsTabs = useMemo(() => {
    const tabs: Array<{
      id: 'account' | 'preferences' | 'accessibility' | 'ai' | 'system' | 'developer';
      label: string;
    }> = [
      { id: 'account', label: 'Account' },
      { id: 'ai', label: 'AI Providers' },
      { id: 'preferences', label: 'Preferences' },
      { id: 'accessibility', label: 'Accessibility' },
      { id: 'system', label: 'System' },
    ];

    if (developerTabUnlocked) {
      tabs.push({ id: 'developer', label: 'Developer' });
    }

    return tabs;
  }, [developerTabUnlocked]);

  const [_canonicalProvider, setProvider] = useState<Provider>('claude');
  const [builderAccessEnabled, setBuilderAccessEnabled] = useState(false);
  const [builderAccessTwoFactorEnabled, setBuilderAccessTwoFactorEnabled] = useState(true);
  const [isSavingBuilderAccess, setIsSavingBuilderAccess] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [isStoppingAllSessions, setIsStoppingAllSessions] = useState(false);

  // Active sessions from store
  const activeSessions = useSessionStreamingStore(state => state.activeSessions);
  const activeSessionCount = useMemo(() => Object.keys(activeSessions).length, [activeSessions]);

  // Language preference state
  const [languagePreference, setLanguagePref] = useState<LanguagePreference>(SYSTEM_LANGUAGE);
  const [showLanguageDropdown, setShowLanguageDropdown] = useState(false);
  const languageOptions = useMemo(() => getLanguageOptions(), []);
  const systemLanguage = useMemo(() => getSystemLanguage(), []);

  // Provider setup state
  const [providerSetupStatus, setProviderSetupStatus] = useState<ProviderSetupStatus | null>(null);
  const providerSetupStatusRef = React.useRef<ProviderSetupStatus | null>(null);

  const chatProvider = providerSetupStatus?.providerSettings?.chatProvider;
  const chatModel = providerSetupStatus?.providerSettings?.chatModel;
  const visionProvider = providerSetupStatus?.providerSettings?.visionProvider;
  const visionModel = providerSetupStatus?.providerSettings?.visionModel;

  // Sync settings tab when modal opens with a specific tab
  useEffect(() => {
    if (isOpen) {
      if (
        defaultTab === 'account' ||
        defaultTab === 'preferences' ||
        defaultTab === 'accessibility' ||
        defaultTab === 'ai' ||
        defaultTab === 'system'
      ) {
        setSettingsTab(defaultTab);
      } else if (defaultTab === 'developer' && developerTabUnlocked) {
        setSettingsTab('developer');
      } else {
        setSettingsTab('account');
      }
    }
  }, [isOpen, defaultTab, developerTabUnlocked]);

  useEffect(() => {
    if (!isOpen) {
      setDeveloperUnlockKeypressCount(0);
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.repeat
      ) {
        return;
      }

      if (event.key.toLowerCase() !== 'd') {
        return;
      }

      setDeveloperUnlockKeypressCount(previous => Math.min(previous + 1, 7));
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!developerTabUnlocked && settingsTab === 'developer') {
      setSettingsTab('account');
    }
  }, [developerTabUnlocked, settingsTab]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    if (window.electronAPI?.focusApp) {
      window.electronAPI.focusApp().catch(() => {});
    }
  }, [isOpen]);

  // Load language preference on mount
  useEffect(() => {
    setLanguagePref(getLanguagePreference());
  }, []);

  // Reset bug dialog when settings close
  useEffect(() => {
    if (!isOpen) {
      setIsBugDialogOpen(false);
    }
  }, [isOpen]);

  // API hint auto-dismiss
  useEffect(() => {
    if (!apiHint) return;
    const timer = window.setTimeout(() => setApiHint(null), 4000);
    return () => window.clearTimeout(timer);
  }, [apiHint]);

  // Refresh bug reports when dialog opens
  const refreshSystemBugReports = useCallback(async () => {
    setSystemBugLoading(true);
    setSystemBugError(null);
    try {
      setSystemBugReports([]);
    } catch (error: any) {
      const message =
        typeof error?.message === 'string' ? error.message : 'Failed to load bug reports';
      setSystemBugError(message);
    } finally {
      setSystemBugLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isBugDialogOpen) {
      void refreshSystemBugReports();
    } else {
      setApiHint(null);
    }
  }, [isBugDialogOpen, refreshSystemBugReports]);

  // Refresh setup status
  const refreshSetupStatus = useCallback(async () => {
    try {
      const providerStatus = await fetchProviderSetupStatus();
      setProviderSetupStatus(providerStatus);
      providerSetupStatusRef.current = providerStatus;

      const chatProvider = providerStatus?.providerSettings?.chatProvider;
      if (chatProvider) {
        setProvider(chatProvider);
      }
    } catch (error) {
      console.error('Failed to refresh setup status:', error);
    }
  }, []);

  // Fetch user settings on mount
  useEffect(() => {
    const fetchUserSettings = async () => {
      try {
        const response = await typedApi.get('/system/settings');

        if (response.success && response.settings) {
          const rawProvider =
            typeof response.settings.chatProvider === 'string' &&
            response.settings.chatProvider.trim().length > 0
              ? response.settings.chatProvider.trim()
              : 'claude';
          const normalized = normalizeProviderInput(rawProvider) ?? 'claude';
          setProvider(normalized);

          if (typeof response.settings.enableAnywhereAccess === 'boolean') {
            setBuilderAccessEnabled(response.settings.enableAnywhereAccess);
          }

          if (typeof response.settings.requireTwoFactor === 'boolean') {
            setBuilderAccessTwoFactorEnabled(response.settings.requireTwoFactor);
          } else {
            setBuilderAccessTwoFactorEnabled(true);
          }
        }
      } catch (error) {
        console.error('Failed to fetch user settings:', error);
      }
    };

    fetchUserSettings();
    void refreshSetupStatus();
  }, [refreshSetupStatus]);

  // Listen for provider setup updates
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleProviderSetupUpdated = (event: Event) => {
      const detail = (event as CustomEvent<ProviderSetupStatus | null>).detail;
      if (!detail) return;

      setProviderSetupStatus(detail);
      providerSetupStatusRef.current = detail;
      const chatProvider = detail.providerSettings?.chatProvider;
      if (chatProvider) {
        setProvider(chatProvider);
      }
    };

    window.addEventListener('aglit-provider-setup-updated', handleProviderSetupUpdated);
    return () => {
      window.removeEventListener('aglit-provider-setup-updated', handleProviderSetupUpdated);
    };
  }, []);

  // Fetch user on mount
  useEffect(() => {
    const fetchUser = async () => {
      try {
        const response = await typedApi.get('/oauth/user');
        if (response.user) {
          setUser(response.user as UserType);
        }
      } catch {
        // No user signed in
      }
    };
    fetchUser();
  }, []);

  // Get app version
  useEffect(() => {
    const getVersion = async () => {
      try {
        if (window.electronAPI?.getAppVersion) {
          const version = await window.electronAPI.getAppVersion();
          setAppVersion(version);
        }
      } catch {
        // Ignore
      }
    };
    getVersion();
  }, []);

  // Handlers
  const handleLanguageChange = useCallback((preference: LanguagePreference) => {
    setLanguagePref(preference);
    setLanguagePreference(preference);
    setShowLanguageDropdown(false);
  }, []);

  const currentLanguageLabel = useMemo(() => {
    if (languagePreference === SYSTEM_LANGUAGE) {
      const systemMeta = LANGUAGE_METADATA[systemLanguage];
      return `${t('settings.languageSystem')} (${systemMeta?.nativeName || systemLanguage})`;
    }
    const meta = LANGUAGE_METADATA[languagePreference as PrimaryLanguageCode];
    return meta?.nativeName || languagePreference;
  }, [languagePreference, systemLanguage, t]);

  const handleCheckForUpdates = async () => {
    setIsCheckingUpdates(true);
    try {
      await checkForUpdates();
    } finally {
      setTimeout(() => setIsCheckingUpdates(false), 2000);
    }
  };

  const pollForAuthCompletion = useCallback(async () => {
    const maxAttempts = 30;
    let attempts = 0;

    const poll = async () => {
      if (attempts >= maxAttempts) {
        setIsSigningIn(false);
        return;
      }

      try {
        const response = await typedApi.get('/oauth/user');
        if (response.user) {
          setUser(response.user as UserType);
          setIsSigningIn(false);
          return;
        }
      } catch {
        // No user cookie found yet
      }

      attempts++;
      setTimeout(poll, 3000);
    };

    poll();
  }, []);

  const handleGoogleSignIn = async () => {
    if (isSigningIn) return;

    setIsSigningIn(true);
    try {
      const response = await typedApi.get('/oauth/google/auth-url');
      if (!response.authUrl) {
        throw new Error('Failed to get OAuth URL from server');
      }

      if (window.electronAPI?.openExternal) {
        await window.electronAPI.openExternal(response.authUrl);
      } else {
        window.open(response.authUrl, '_blank');
      }

      pollForAuthCompletion();
    } catch (error) {
      console.error('Google sign-in failed:', error);
      setIsSigningIn(false);
    }
  };

  const handleAppleSignIn = async () => {
    if (isSigningIn) return;

    setIsSigningIn(true);
    try {
      const response = await typedApi.get('/oauth/apple/auth-url');

      if (response.error) {
        console.warn('Apple Sign In not available:', response.message);
        alert(response.message || 'Apple Sign In is not available.');
        setIsSigningIn(false);
        return;
      }

      if (!response.authUrl) {
        throw new Error('Failed to get Apple OAuth URL from server');
      }

      if (window.electronAPI?.openExternal) {
        await window.electronAPI.openExternal(response.authUrl);
      } else {
        window.open(response.authUrl, '_blank');
      }

      pollForAuthCompletion();
    } catch (error) {
      console.error('Apple sign-in failed:', error);
      setIsSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await typedApi.post('/oauth/logout', {});
      setUser(null);
    } catch (error) {
      console.error('Sign out failed:', error);
      setUser(null);
    }
  };

  const handleDeleteAccount = async () => {
    if (isDeletingAccount) return;

    const confirmed =
      typeof window === 'undefined'
        ? true
        : window.confirm(
            'Deleting your Aglit account will remove every published agent config and cancel your subscription at the end of the current billing month. This action cannot be undone. Continue?'
          );

    if (!confirmed) return;

    setIsDeletingAccount(true);
    try {
      const response = await typedApi.post('/oauth/delete-account', {
        source: 'desktop-app',
      });

      const message =
        typeof response?.message === 'string' && response.message.trim().length > 0
          ? response.message
          : 'Your account and published agents have been scheduled for deletion.';
      alert(message);

      setUser(null);
      onClose();
    } catch (error) {
      console.error('Account deletion failed:', error);
      alert('Failed to delete your account. Please try again or contact support.');
    } finally {
      setIsDeletingAccount(false);
    }
  };

  const handleAnywhereAccessToggle = async (enabled: boolean) => {
    setIsSavingBuilderAccess(true);
    try {
      const response = await typedApi.put('/system/settings/anywhere-access', {
        enableAnywhereAccess: enabled,
        requireTwoFactor: builderAccessTwoFactorEnabled,
      });

      setBuilderAccessEnabled(enabled);
      if (typeof response?.requireTwoFactor === 'boolean') {
        setBuilderAccessTwoFactorEnabled(response.requireTwoFactor);
      }
    } catch (error: any) {
      console.error('Failed to update anywhere access:', error);
      alert(error.message || 'Failed to update anywhere access');
    } finally {
      setIsSavingBuilderAccess(false);
    }
  };

  const handleAnywhereTwoFactorToggle = async (enabled: boolean) => {
    if (!builderAccessEnabled) {
      setBuilderAccessTwoFactorEnabled(enabled);
      return;
    }

    setIsSavingBuilderAccess(true);
    try {
      const response = await typedApi.put('/system/settings/anywhere-access', {
        enableAnywhereAccess: builderAccessEnabled,
        requireTwoFactor: enabled,
      });

      if (typeof response?.requireTwoFactor === 'boolean') {
        setBuilderAccessTwoFactorEnabled(response.requireTwoFactor);
      } else {
        setBuilderAccessTwoFactorEnabled(enabled);
      }
    } catch (error: any) {
      console.error('Failed to update anywhere access 2FA:', error);
      alert(error.message || 'Failed to update two-factor requirement');
    } finally {
      setIsSavingBuilderAccess(false);
    }
  };

  const openSetupStepper = useCallback(
    async (step?: string) => {
      await refreshSetupStatus();
      if (typeof window !== 'undefined' && (window as any).openSetupStepper) {
        (window as any).openSetupStepper({ step: step ?? 'provider' });
      }
    },
    [refreshSetupStatus]
  );

  const openUnifiedSetup = useCallback(() => {
    if (typeof window !== 'undefined' && (window as any).openSetupWizard) {
      (window as any).openSetupWizard();
    }
  }, []);

  const requireSettingsAuth = useCallback(async (reason: string) => {
    if (!shouldRequireTouchId()) {
      return true;
    }
    const result = await requireTouchId(reason);
    if (!result.success) {
      // If not supported on this device, allow through
      if (!result.supported) {
        return true;
      }
      // User cancelled the authentication prompt
      if (result.error?.toLowerCase().includes('cancel')) {
        return false;
      }
      // Some other error occurred - show it to the user
      const errorMsg = result.error || 'Authentication failed';
      alert(`Authentication required: ${errorMsg}`);
      return false;
    }
    return true;
  }, []);

  const profilePicture =
    user && typeof (user as any).profilePicture === 'string'
      ? ((user as any).profilePicture as string)
      : undefined;

  const formatBugTimestamp = (value?: string | null): string => {
    if (!value) return 'Unknown';
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) return value;
    return new Date(parsed).toLocaleString();
  };

  const canAccessGetBugsApi = useMemo(() => {
    if (!user?.email) return false;
    return user.email.toLowerCase().endsWith('@aglit.ai');
  }, [user?.email]);

  const handleCopySubmitApiSnippet = useCallback(async () => {
    const endpoint = getApiUrl('/bug-reports');
    const displayName =
      user && (user.firstName || user.lastName)
        ? [user.firstName, user.lastName].filter(Boolean).join(' ')
        : undefined;
    const payload = {
      reporterEmail: user?.email || 'you@example.com',
      ...(displayName ? { reporterName: displayName } : {}),
      bugs: [
        {
          name: 'Desktop app crash',
          description: 'Summarize what happened and how to reproduce it.',
          stacktrace: 'Paste the stacktrace or log snippet here.',
          date: new Date().toISOString(),
        },
      ],
    };
    const snippet = `curl -X POST ${endpoint} \\\n  -H 'Content-Type: application/json' \\\n  -d '${JSON.stringify(payload, null, 2)}'`;
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(snippet);
      setApiHint('Submit Bugs API curl copied to clipboard.');
    } catch (error) {
      console.warn('Failed to copy Submit Bugs API snippet:', error);
      setApiHint('Copy failed. Update the payload manually.');
    }
  }, [user]);

  const handleOpenGetApi = useCallback(async () => {
    const endpoint = getApiUrl('/bug-reports?limit=50');
    try {
      await typedApi.post('/system/open-external', { url: endpoint });
      setApiHint('Opened Get Bugs API in your browser.');
    } catch (error) {
      console.warn('Failed to open Get Bugs API endpoint:', error);
      setApiHint('Failed to open Get Bugs API endpoint.');
    }
  }, []);

  return (
    <>
      <Dialog isOpen={isOpen} onClose={onClose} maxWidth="2xl">
        <div className="flex flex-col gap-4">
          {/* User Profile Section */}
          <div className="flex items-center gap-3">
            {user && (
              <div className="relative">
                {profilePicture ? (
                  <img
                    src={profilePicture}
                    alt="Profile"
                    className="w-10 h-10 rounded-full object-cover border-2 border-blue-400/50"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-full bg-blue-500 flex items-center justify-center border-2 border-blue-400/50">
                    <span className="text-white font-semibold text-sm">
                      {user.firstName?.[0] || user.email?.[0] || '?'}
                    </span>
                  </div>
                )}
              </div>
            )}
            <div className="min-w-0">
              {user ? (
                <div className="flex items-center gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-100 truncate">
                      {user.firstName && user.lastName
                        ? `${user.firstName} ${user.lastName}`
                        : user.email}
                    </p>
                    {user.firstName && user.lastName && (
                      <p className="text-xs text-slate-400 truncate">{user.email}</p>
                    )}
                  </div>
                  <button
                    onClick={handleSignOut}
                    className="px-3 py-1.5 text-xs font-medium text-blue-100 bg-slate-700/50 hover:bg-slate-600/70 border border-slate-500/50 rounded-lg transition-colors shrink-0"
                  >
                    {t('common.auth.signOut')}
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleGoogleSignIn}
                    disabled={isSigningIn}
                    className="px-3 py-2 text-xs font-medium text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-1.5 shadow-sm border border-gray-200"
                    title="Sign in with Google"
                  >
                    {isSigningIn ? (
                      <div className="w-4 h-4 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
                    ) : (
                      <>
                        <svg className="w-4 h-4" viewBox="0 0 24 24">
                          <path
                            fill="#4285F4"
                            d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                          />
                          <path
                            fill="#34A853"
                            d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                          />
                          <path
                            fill="#FBBC05"
                            d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                          />
                          <path
                            fill="#EA4335"
                            d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                          />
                        </svg>
                        Google
                      </>
                    )}
                  </button>
                  <button
                    onClick={handleAppleSignIn}
                    disabled={isSigningIn}
                    className="px-3 py-2 text-xs font-medium text-white bg-black hover:bg-gray-900 disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-1.5 shadow-sm"
                    title="Sign in with Apple"
                  >
                    {isSigningIn ? (
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    ) : (
                      <>
                        <svg className="w-4 h-4" viewBox="0 0 24 24">
                          <path
                            fill="white"
                            d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z"
                          />
                        </svg>
                        Apple
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Settings Tabs */}
          <div className="flex border-b border-slate-600/50">
            {settingsTabs.map(tab => (
              <button
                key={tab.id}
                onClick={() => setSettingsTab(tab.id)}
                className={`flex-1 px-4 py-2.5 text-sm font-medium transition-colors whitespace-nowrap border-b-2 -mb-[1px] ${
                  settingsTab === tab.id
                    ? 'text-white border-blue-500'
                    : 'text-slate-400 border-transparent hover:text-slate-200 hover:border-slate-500'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="max-h-[50vh] overflow-y-auto pr-1 pt-4">
            {/* Account Tab */}
            {settingsTab === 'account' && (
              <div className="space-y-3">
                {/* Subscription Card */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center">
                      <Crown size={16} className="text-amber-400" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">Subscription</p>
                      <p className="text-[11px] text-slate-400 truncate">
                        {user ? `${subscription.plan} Plan` : 'Sign in to manage'}
                      </p>
                    </div>
                    {user && subscription.plan !== 'Enterprise' ? (
                      <UpgradePlanDialog
                        currentTier={
                          subscription.plan === 'Pro'
                            ? 'pro'
                            : subscription.plan === 'Business'
                              ? 'business'
                              : 'free'
                        }
                        size="sm"
                      >
                        Upgrade
                      </UpgradePlanDialog>
                    ) : user ? (
                      <div className="flex items-center gap-1.5 text-xs text-emerald-400">
                        <CheckCircle size={14} />
                        <span>{t('common.status.active')}</span>
                      </div>
                    ) : null}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  {/* Anywhere Access Card */}
                  <div className="flex flex-col rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-slate-700/50 flex items-center justify-center">
                        <Earth size={16} className="text-slate-300" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">Anywhere Access</p>
                        <p className="text-[11px] text-slate-400 ">
                          Web & mobile access with 2FA and E2E encryption.
                        </p>
                      </div>
                    </div>
                    {user ? (
                      <div className="flex flex-col flex-1 space-y-2">
                        <div
                          className="flex items-center justify-between"
                          title="Require two-factor authentication (2FA) for each new remote session. A 6-digit code will be shown on your desktop that must be entered on the mobile/web app."
                        >
                          <span className="text-xs text-slate-400 cursor-help">2FA Required</span>
                          <button
                            type="button"
                            onClick={() =>
                              handleAnywhereTwoFactorToggle(!builderAccessTwoFactorEnabled)
                            }
                            disabled={isSavingBuilderAccess}
                            className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition
                              ${builderAccessTwoFactorEnabled ? 'bg-sky-500' : 'bg-slate-600/50'} disabled:cursor-not-allowed disabled:opacity-60`}
                          >
                            <span
                              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                                builderAccessTwoFactorEnabled ? 'translate-x-4' : 'translate-x-0.5'
                              }`}
                            />
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleAnywhereAccessToggle(!builderAccessEnabled)}
                          disabled={isSavingBuilderAccess}
                          title="Enable remote access to your desktop app from web and mobile devices. All communication is encrypted end-to-end."
                          className={`mt-auto w-full px-3 py-1.5 text-xs font-medium rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-60
                            ${
                              builderAccessEnabled
                                ? 'text-red-400 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30'
                                : 'text-slate-100 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40'
                            }`}
                        >
                          {builderAccessEnabled ? 'Disable' : 'Enable'}
                        </button>
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-500">Sign in required</p>
                    )}
                  </div>

                  {/* Delete Account */}
                  <div className="flex flex-col rounded-xl border border-red-500/20 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-red-500/10 flex items-center justify-center">
                        <Trash2 size={16} className="text-red-300" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">Delete Account</p>
                        <p className="text-[11px] text-slate-400 truncate">
                          Permanently remove your account
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleDeleteAccount}
                      disabled={isDeletingAccount}
                      className="mt-auto w-full px-3 py-1.5 text-xs font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {isDeletingAccount ? 'Deleting…' : 'Delete Account'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Preferences Tab */}
            {settingsTab === 'preferences' && (
              <div className="grid grid-cols-2 gap-4">
                {/* Language Card */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-slate-700/50 flex items-center justify-center">
                      <Globe size={16} className="text-slate-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">{t('settings.language')}</p>
                      <p className="text-[11px] text-slate-400">
                        {t('settings.languageDescription')}
                      </p>
                    </div>
                  </div>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowLanguageDropdown(!showLanguageDropdown)}
                      className="flex w-full items-center justify-between rounded-lg border border-slate-600/40 bg-slate-700/50 px-3 py-2 text-sm text-slate-200 transition hover:bg-slate-700/70"
                    >
                      <span>{currentLanguageLabel}</span>
                      <ChevronDown
                        size={14}
                        className={`text-slate-400 transition ${showLanguageDropdown ? 'rotate-180' : ''}`}
                      />
                    </button>
                    {showLanguageDropdown && (
                      <div className="absolute left-0 right-0 top-full z-10 mt-1 max-h-64 overflow-y-auto rounded-lg border border-slate-600/40 bg-slate-800 py-1 shadow-lg">
                        {/* System Default Option */}
                        <button
                          type="button"
                          onClick={() => handleLanguageChange(SYSTEM_LANGUAGE)}
                          className="flex w-full items-center justify-between px-3 py-2 text-sm text-slate-200 transition hover:bg-slate-700/60"
                        >
                          <span className="flex flex-col items-start">
                            <span>{t('settings.languageSystem')}</span>
                            <span className="text-[11px] text-slate-400">
                              {t('settings.languageSystemDescription')}
                            </span>
                          </span>
                          {languagePreference === SYSTEM_LANGUAGE && (
                            <Check size={14} className="text-sky-400" />
                          )}
                        </button>
                        <div className="my-1 border-t border-slate-700/60" />
                        {/* Language Options */}
                        {languageOptions.map(option => (
                          <button
                            key={option.code}
                            type="button"
                            onClick={() => handleLanguageChange(option.code)}
                            className="flex w-full items-center justify-between px-3 py-2 text-sm text-slate-200 transition hover:bg-slate-700/60"
                          >
                            <span className="flex flex-col items-start">
                              <span>{option.nativeName}</span>
                              <span className="text-[11px] text-slate-400">
                                {option.englishName}
                              </span>
                            </span>
                            {languagePreference === option.code && (
                              <Check size={14} className="text-sky-400" />
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Tool Approval Mode Card */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                      <Bot size={16} className="text-emerald-400" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">
                        {t('settings.toolApprovalMode')}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {t('settings.toolApprovalModeDescription')}
                      </p>
                    </div>
                  </div>
                  <div
                    className="flex items-center justify-between"
                    title={t('settings.toolApprovalModeHint')}
                  >
                    <span className="text-xs text-slate-400 cursor-help">
                      {t('settings.toolApprovalModeLabel')}
                    </span>
                    <select
                      value={toolApprovalMode === 'read_only' ? 'read_only' : 'all'}
                      onChange={e =>
                        setToolApprovalMode(e.target.value === 'read_only' ? 'read_only' : 'all')
                      }
                      className="rounded-md border border-slate-700/70 bg-slate-900 px-2.5 py-1 text-[11px] sm:text-xs font-medium text-white focus:border-slate-600 focus:outline-none focus:ring-1 focus:ring-slate-500/50"
                    >
                      <option value="all" className="bg-slate-900 text-slate-100">
                        {t('settings.toolApprovalAll')}
                      </option>
                      <option value="read_only" className="bg-slate-900 text-slate-100">
                        {t('settings.toolApprovalReadOnly')}
                      </option>
                    </select>
                  </div>
                </div>

                {/* Wake Word Summon Card */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-sky-500/10 flex items-center justify-center">
                      <Mic size={16} className="text-sky-400" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">
                        {t('settings.wakeWordSummon')}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {t('settings.wakeWordSummonDescription')}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1">
                      <p className="text-[11px] text-sky-300">
                        {t('settings.wakeWordSummonWarning')}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setWakeWordSummonEnabled(!wakeWordSummonEnabled)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition ${
                        wakeWordSummonEnabled ? 'bg-sky-500' : 'bg-slate-600/50'
                      }`}
                      title={t('settings.wakeWordSummonDescription')}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                          wakeWordSummonEnabled ? 'translate-x-4' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </div>
                  {wakeWordSummonEnabled && (
                    <div className="mt-3 pt-3 border-t border-slate-700/40">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex-1">
                          <p className="text-[11px] font-medium text-slate-300">Open as</p>
                          <p className="text-[10px] text-slate-500">
                            Choose how the chat opens when summoned
                          </p>
                        </div>
                        <select
                          value={wakeWordSummonMode}
                          onChange={e => setWakeWordSummonMode(e.target.value as 'voice' | 'text')}
                          className="h-8 rounded-lg border border-slate-600/50 bg-slate-700/50 px-2.5 text-xs text-slate-200 focus:border-sky-500/50 focus:outline-none focus:ring-1 focus:ring-sky-500/30"
                        >
                          <option value="voice">Voice mode</option>
                          <option value="text">Text mode</option>
                        </select>
                      </div>
                    </div>
                  )}
                </div>

                {/* Proactive Agent Mode Card */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-violet-500/10 flex items-center justify-center">
                      <Eye size={16} className="text-violet-400" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">
                        {t('settings.proactiveAgentMode')}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {t('settings.proactiveAgentModeDescription')}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-400">Share frontmost app context</span>
                    <button
                      type="button"
                      onClick={() => setProactiveAgentModeEnabled(!proactiveAgentModeEnabled)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition ${
                        proactiveAgentModeEnabled ? 'bg-violet-500' : 'bg-slate-600/50'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                          proactiveAgentModeEnabled ? 'translate-x-4' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {/* Speech Corrections Card */}
                <SttCorrectionsCard />
              </div>
            )}

            {/* Accessibility Tab */}
            {settingsTab === 'accessibility' && (
              <div className="space-y-3">
                {/* Biometric Authentication Card */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center">
                      <Fingerprint size={16} className="text-amber-400" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">Biometric Authentication</p>
                      <p className="text-[11px] text-slate-400">
                        Require Touch ID for tool approvals
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-400">
                      Verify identity before approving tools
                    </span>
                    <button
                      type="button"
                      onClick={() => setBiometricToolApprovalEnabled(!biometricToolApprovalEnabled)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition ${
                        biometricToolApprovalEnabled ? 'bg-amber-500' : 'bg-slate-600/50'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                          biometricToolApprovalEnabled ? 'translate-x-4' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {/* Speak Reasoning Card */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-purple-500/10 flex items-center justify-center">
                      <BrainCircuit size={16} className="text-purple-400" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">Speak Reasoning</p>
                      <p className="text-[11px] text-slate-400">
                        Read reasoning steps aloud during voice sessions
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-400">
                      Hear what the agent is thinking through
                    </span>
                    <button
                      type="button"
                      onClick={() => setSpeakReasoningEnabled(!speakReasoningEnabled)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition ${
                        speakReasoningEnabled ? 'bg-purple-500' : 'bg-slate-600/50'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                          speakReasoningEnabled ? 'translate-x-4' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* AI Providers Tab */}
            {settingsTab === 'ai' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  {/* Chat AI Provider Card */}
                  <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-white flex items-center justify-center overflow-hidden">
                        {chatProvider ? (
                          <img
                            src={getAssetPath(getProviderLogoFile(chatProvider))}
                            alt={chatProvider}
                            className="w-5 h-5 object-contain"
                          />
                        ) : (
                          <Bot size={16} className="text-blue-400" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">Chat AI</p>
                        <p className="text-[11px] text-slate-400 truncate">
                          {chatProvider
                            ? `${providerDisplayLabel(chatProvider)}${chatModel ? ` (${chatModel})` : ''}`
                            : 'Not configured'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const allowed = await requireSettingsAuth('Update chat model settings');
                        if (allowed) {
                          await openSetupStepper('provider');
                        }
                      }}
                      className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
                    >
                      {chatProvider ? 'Configure' : 'Setup'}
                    </button>
                  </div>

                  {/* Vision AI Provider Card */}
                  <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-white flex items-center justify-center overflow-hidden">
                        {visionProvider ? (
                          <img
                            src={getAssetPath(getProviderLogoFile(visionProvider))}
                            alt={visionProvider}
                            className="w-5 h-5 object-contain"
                          />
                        ) : (
                          <Bot size={16} className="text-purple-400" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">Vision AI</p>
                        <p className="text-[11px] text-slate-400 truncate">
                          {visionProvider
                            ? `${providerDisplayLabel(visionProvider)}${visionModel ? ` (${visionModel})` : ''}`
                            : 'Not configured'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const allowed = await requireSettingsAuth('Update vision model settings');
                        if (allowed) {
                          await openSetupStepper('vision-provider');
                        }
                      }}
                      className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
                    >
                      {visionProvider ? 'Configure' : 'Setup'}
                    </button>
                  </div>
                </div>

                {/* Voice Settings */}
                <div className="grid grid-cols-2 gap-3">
                  {/* TTS Card */}
                  <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-green-500/10 flex items-center justify-center">
                        <Speaker size={16} className="text-green-400" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">Text to Speech</p>
                        <p className="text-[11px] text-slate-400 truncate">
                          {ttsModel || 'Not configured'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const allowed = await requireSettingsAuth('Update text to speech settings');
                        if (allowed) {
                          setVoiceSettingsMode('tts');
                        }
                      }}
                      className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
                    >
                      Configure
                    </button>
                  </div>

                  {/* STT Card */}
                  <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center">
                        <Mic size={16} className="text-amber-400" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">Speech Recognition</p>
                        <p className="text-[11px] text-slate-400 truncate">Whisper</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const allowed = await requireSettingsAuth(
                          'Update speech recognition settings'
                        );
                        if (allowed) {
                          setVoiceSettingsMode('stt');
                        }
                      }}
                      className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
                    >
                      Configure
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* System Tab */}
            {settingsTab === 'system' && (
              <div className="grid grid-cols-2 gap-3">
                {/* App Version & Updates */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-slate-700/50 flex items-center justify-center">
                      <Download size={16} className="text-slate-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">
                        {isElectron ? `Version ${appVersion || '0.4.0'}` : 'App Updates'}
                      </p>
                      <p className="text-[11px] text-slate-400 truncate">
                        {isElectron
                          ? updateStatus.updateDownloaded
                            ? t('setup.readyToInstall')
                            : updateStatus.isDownloading
                              ? 'Downloading...'
                              : updateStatus.isChecking
                                ? 'Checking...'
                                : updateStatus.version
                                  ? `v${updateStatus.version} available`
                                  : 'Up to date'
                          : 'Desktop app required'}
                      </p>
                    </div>
                  </div>
                  {isElectron ? (
                    updateStatus.updateDownloaded ? (
                      <div className="flex items-center justify-center gap-1.5 text-xs text-green-400">
                        <CheckCircle size={14} />
                        <span>{t('setup.readyToInstall')}</span>
                      </div>
                    ) : (
                      <button
                        onClick={
                          updateStatus.version
                            ? async () => {
                                await p1_systemTools.system(
                                  { action: 'update', updateAction: 'download' },
                                  'User clicked download update button'
                                );
                              }
                            : handleCheckForUpdates
                        }
                        disabled={
                          isCheckingUpdates || updateStatus.isChecking || updateStatus.isDownloading
                        }
                        className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors disabled:opacity-50"
                      >
                        {isCheckingUpdates || updateStatus.isChecking
                          ? 'Checking...'
                          : updateStatus.isDownloading
                            ? 'Downloading...'
                            : updateStatus.version
                              ? 'Download Update'
                              : 'Check for Updates'}
                      </button>
                    )
                  ) : (
                    <p className="text-[11px] text-slate-500 text-center">Desktop app required</p>
                  )}
                </div>

                {/* Guided Setup */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-cyan-500/10 flex items-center justify-center">
                      <BrainCircuit size={16} className="text-cyan-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">Guided Setup</p>
                      <p className="text-[11px] text-slate-400 truncate">
                        Gemini, Chrome automation, and Smart Summons.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={openUnifiedSetup}
                    className="w-full px-3 py-1.5 text-xs font-medium text-cyan-100 bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 rounded-lg transition-colors"
                  >
                    System setup
                  </button>
                </div>

                {/* Clear Session Data */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center">
                      <AlertOctagon size={16} className="text-amber-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">Clear Session Data</p>
                      <p className="text-[11px] text-slate-400 truncate">
                        Remove all local session history
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      if (
                        window.confirm('This will clear all local session history. Are you sure?')
                      ) {
                        await p1_chatTools.chat(
                          { action: 'delete_all' },
                          'User requested clear all sessions'
                        );
                        alert('Session data cleared.');
                      }
                    }}
                    className="w-full px-3 py-1.5 text-xs font-medium text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 rounded-lg transition-colors"
                  >
                    Clear All Sessions
                  </button>
                </div>

                {/* Stop All Active Sessions */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-red-500/10 flex items-center justify-center">
                      <Square size={16} className="text-red-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">Stop All Sessions</p>
                      <p className="text-[11px] text-slate-400 truncate">
                        {activeSessionCount === 0
                          ? 'No active sessions'
                          : `${activeSessionCount} active session${activeSessionCount === 1 ? '' : 's'}`}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={activeSessionCount === 0 || isStoppingAllSessions}
                    onClick={async () => {
                      if (activeSessionCount === 0) return;
                      setIsStoppingAllSessions(true);
                      try {
                        const sessionIds = Object.keys(activeSessions);
                        const apiUrl = getApiUrl();
                        const failures: string[] = [];

                        await Promise.all(
                          sessionIds.map(async sessionId => {
                            try {
                              const response = await requestChatApi({
                                baseUrl: apiUrl,
                                endpoint: ChatApiEndpoint.STOP_CHAT,
                                params: { sessionId },
                              });
                              if (!response.ok) {
                                failures.push(sessionId);
                              }
                            } catch {
                              failures.push(sessionId);
                            }
                          })
                        );

                        if (failures.length === 0) {
                          alert(
                            `Stopped ${sessionIds.length} session${sessionIds.length === 1 ? '' : 's'}.`
                          );
                        } else if (failures.length < sessionIds.length) {
                          alert(
                            `Stopped ${sessionIds.length - failures.length} session(s). ${failures.length} failed.`
                          );
                        } else {
                          alert('Failed to stop sessions. Check console for details.');
                        }
                      } catch (error) {
                        console.error('Failed to stop all sessions:', error);
                        alert('Failed to stop sessions. Check console for details.');
                      } finally {
                        setIsStoppingAllSessions(false);
                      }
                    }}
                    className="w-full px-3 py-1.5 text-xs font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isStoppingAllSessions ? 'Stopping...' : 'Stop All Sessions'}
                  </button>
                </div>

                {/* Bug Reports */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-rose-500/10 flex items-center justify-center">
                      <AlertOctagon size={16} className="text-rose-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">Bug Reports</p>
                      <p className="text-[11px] text-slate-400 truncate">
                        Issues reported by agents
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsBugDialogOpen(true)}
                    className="w-full px-3 py-1.5 text-xs font-medium text-rose-100 bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/30 rounded-lg transition-colors"
                  >
                    View Bug Reports
                  </button>
                </div>
              </div>
            )}

            {/* Developer Tab */}
            {developerTabUnlocked && settingsTab === 'developer' && (
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center">
                      <FlaskConical size={16} className="text-amber-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">Speech to Text Debugging</p>
                      <p className="text-[11px] text-slate-400">
                        Open a floating review window to tag wake word usage, misheard utterances,
                        and cutoffs.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (!interactiveLearningEnabled) {
                        void setInteractiveLearningEnabled(true);
                      }
                      window.electronAPI?.invoke?.('interactive-learning:open', {});
                    }}
                    className="w-full px-3 py-1.5 text-xs font-medium text-slate-100 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
                  >
                    Open Review Window
                  </button>
                </div>

                <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-medium text-amber-100">Diarization</p>
                        <span className="rounded-full border border-amber-400/50 bg-amber-400/10 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-amber-200">
                          Experimental
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-amber-200/80">
                        Splits speakers in Speech to Text Debugging. This is experimental and can
                        make voice transcription extremely slow.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setInteractiveLearningDiarizationEnabled(
                          !interactiveLearningDiarizationEnabled
                        )
                      }
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition
                        ${interactiveLearningDiarizationEnabled ? 'bg-amber-500' : 'bg-slate-600/50'}`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                          interactiveLearningDiarizationEnabled
                            ? 'translate-x-4'
                            : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-slate-500/10 flex items-center justify-center">
                      <Bot size={16} className="text-slate-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">Hidden Chats</p>
                      <p className="text-[11px] text-slate-400">
                        Show hidden/ephemeral sessions like agent learning in the chat history list.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-400">Show Hidden Chats</span>
                    <button
                      type="button"
                      onClick={() => setShowHiddenChats(!showHiddenChats)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition
                        ${showHiddenChats ? 'bg-slate-500' : 'bg-slate-600/50'}`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                          showHiddenChats ? 'translate-x-4' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-slate-500/10 flex items-center justify-center">
                      <Eye size={16} className="text-slate-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">
                        Enterprise Extension Setup
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Show the enterprise Chrome extension setup stepper.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-400">View Enterprise Extension Setup</span>
                    <button
                      type="button"
                      onClick={() => setShowEnterpriseExtensionSetup(!showEnterpriseExtensionSetup)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition
                        ${showEnterpriseExtensionSetup ? 'bg-slate-500' : 'bg-slate-600/50'}`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                          showEnterpriseExtensionSetup ? 'translate-x-4' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-violet-500/10 flex items-center justify-center">
                      <Eye size={16} className="text-violet-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">Proactive Learning</p>
                      <p className="text-[11px] text-slate-400">
                        Open a floating window that captures desktop actions (clicks, typing,
                        scrolling) for building custom tools.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      window.electronAPI?.invoke?.('proactive-learning:open', {});
                    }}
                    className="w-full px-3 py-1.5 text-xs font-medium text-slate-100 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
                  >
                    Open Proactive Learning Window
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </Dialog>

      {/* Voice Provider Setup Dialog */}
      {voiceSettingsMode && (
        <VoiceProviderSetupDialog
          isOpen={true}
          onClose={() => setVoiceSettingsMode(null)}
          mode={voiceSettingsMode}
        />
      )}

      {/* Bug Reports Dialog */}
      <Dialog
        isOpen={isBugDialogOpen}
        onClose={() => setIsBugDialogOpen(false)}
        maxWidth="4xl"
        title="Bug Reports"
      >
        <div className="flex flex-col gap-4">
          {systemBugLoading ? (
            <div className="flex items-center justify-center py-8">
              <div className="w-6 h-6 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
            </div>
          ) : systemBugError ? (
            <div className="text-center py-8">
              <p className="text-red-400 text-sm">{systemBugError}</p>
              <button
                onClick={refreshSystemBugReports}
                className="mt-3 px-4 py-2 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
              >
                Retry
              </button>
            </div>
          ) : systemBugReports.length === 0 ? (
            <div className="text-center py-8">
              <AlertOctagon size={32} className="text-slate-500 mx-auto mb-3" />
              <p className="text-slate-400 text-sm">No bug reports found</p>
            </div>
          ) : (
            <div className="space-y-3 max-h-[50vh] overflow-y-auto">
              {systemBugReports.map((report, i) => (
                <div
                  key={report.id || i}
                  className="rounded-lg border border-slate-600/30 bg-slate-800/40 p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100 truncate">
                        {report.bug.name}
                      </p>
                      <p className="text-[11px] text-slate-400 mt-1">{report.bug.description}</p>
                    </div>
                    <span className="text-[10px] text-slate-500 shrink-0">
                      {formatBugTimestamp(report.recordedAt || report.bug.date)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {apiHint && (
            <div className="text-center py-2">
              <p className="text-xs text-blue-400">{apiHint}</p>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-700/50">
            <button
              onClick={handleCopySubmitApiSnippet}
              className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
            >
              Copy Submit API
            </button>
            {canAccessGetBugsApi && (
              <button
                onClick={handleOpenGetApi}
                className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
              >
                Open Get API
              </button>
            )}
          </div>
        </div>
      </Dialog>
    </>
  );
});

export default SettingsDialog;
