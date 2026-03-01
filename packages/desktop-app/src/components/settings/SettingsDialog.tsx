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
  type Provider,
  SOCIAL_LINKS,
  getProviderLogoFile,
  normalizeProviderInput,
  providerDisplayLabel,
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
  Trash2,
} from 'lucide-react';

import { typedApi } from '../../api/desktop-api';
import { getApiUrl } from '../../config/api';
import { p1_chatTools, p1_systemTools } from '../../generated/tool-client';
import { useAuth } from '../../hooks/useAuth';
import { useAutoUpdater } from '../../hooks/useAutoUpdater';
import { useUserContext } from '../../hooks/useUser';
import { useProviderSettingsStore } from '../../stores/providerSettingsStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { getAssetPath } from '../../utils/assets';
import { requireTouchId, shouldRequireTouchId } from '../../utils/touchId';
import { Dialog } from '../Dialog';
import { UpgradePlanDialog } from '../UpgradePlanDialog';
import { ComputerMetricsCards } from '../home/HomeComputerMetricsCard';
import { VoiceProviderSetupDialog } from '../setup/VoiceProviderSetupDialog';
import { AuthProviderButtons } from '../shared/AuthProviderButtons';
import { AglitPackageImportDialog } from './AglitPackageImportDialog';
import { AnywhereAccessUnlockDialog } from './AnywhereAccessUnlockDialog';
import { SttCorrectionsCard } from './SttCorrectionsCard';

type SystemBugReportRow = AggregatedBugReport;

interface SettingsDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

function SocialBrandIcon({ linkKey }: { linkKey: string }) {
  switch (linkKey) {
    case 'discord':
      return (
        <svg viewBox="0 0 24 24" className="h-3 w-3" fill="currentColor" aria-hidden="true">
          <path d="M18.9 5.8a15.8 15.8 0 0 0-3.9-1.2l-.2.4-.4 1c-1.6-.2-3.2-.2-4.8 0l-.4-1-.2-.4A15.8 15.8 0 0 0 5.1 5.8C2.8 9.3 2.2 12.8 2.5 16.3a16 16 0 0 0 4.8 2.4l1-1.6c-.6-.2-1.2-.6-1.8-.9l.4-.3.3-.2c3.2 1.5 6.6 1.5 9.8 0l.3.3.4.2c-.6.4-1.2.7-1.8 1l1 1.5a16 16 0 0 0 4.8-2.4c.4-4-.7-7.5-3-10.5ZM9.6 14.3c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8c.9 0 1.6.8 1.6 1.8s-.7 1.8-1.6 1.8Zm4.8 0c-.9 0-1.6-.8-1.6-1.8s.7-1.8 1.6-1.8c.9 0 1.6.8 1.6 1.8s-.7 1.8-1.6 1.8Z" />
        </svg>
      );
    case 'reddit':
      return (
        <svg viewBox="0 0 24 24" className="h-3 w-3" fill="currentColor" aria-hidden="true">
          <path d="M19.2 10.2a2.2 2.2 0 0 0-1.5.6 6.8 6.8 0 0 0-4.9-1.8l1-3.1 2.6.6a1.7 1.7 0 1 0 .3-1.2l-3.3-.8a.7.7 0 0 0-.9.5l-1.2 3.8a6.8 6.8 0 0 0-5 1.8 2.2 2.2 0 1 0-.8 4.3v.2c0 2.6 2.9 4.7 6.5 4.7s6.5-2.1 6.5-4.7v-.2a2.2 2.2 0 1 0 .7-4.4Zm-8.3 5.1c-.5 0-.9-.4-.9-.9s.4-.8.9-.8.9.4.9.8-.4.9-.9.9Zm3.3 2c-.6.6-1.4.8-2.2.8-.9 0-1.7-.2-2.2-.8a.6.6 0 0 1 .9-.9c.3.3.8.5 1.3.5s1-.2 1.4-.5a.6.6 0 0 1 .8 0c.2.3.2.7 0 .9Zm-.1-2c-.5 0-.9-.4-.9-.9s.4-.8.9-.8.9.4.9.8-.4.9-.9.9Z" />
        </svg>
      );
    case 'tiktok':
      return (
        <svg viewBox="0 0 24 24" className="h-3 w-3" fill="currentColor" aria-hidden="true">
          <path d="M14.7 3h2.4a4.6 4.6 0 0 0 3 3v2.5a6.7 6.7 0 0 1-3-.9v6.3a5.8 5.8 0 1 1-5.8-5.8l.7.1v2.4h-.7a3.3 3.3 0 1 0 3.3 3.3V3Z" />
        </svg>
      );
    case 'instagram':
      return (
        <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" aria-hidden="true">
          <rect
            x="4"
            y="4"
            width="16"
            height="16"
            rx="4.5"
            stroke="currentColor"
            strokeWidth="1.8"
          />
          <circle cx="12" cy="12" r="3.5" stroke="currentColor" strokeWidth="1.8" />
          <circle cx="16.8" cy="7.3" r="1" fill="currentColor" />
        </svg>
      );
    case 'youtube':
      return (
        <svg viewBox="0 0 24 24" className="h-3 w-3" fill="currentColor" aria-hidden="true">
          <path d="M21.3 8.5a2.7 2.7 0 0 0-1.9-1.9C17.8 6.2 12 6.2 12 6.2s-5.8 0-7.4.4a2.7 2.7 0 0 0-1.9 1.9C2.3 10.1 2.3 12 2.3 12s0 1.9.4 3.5a2.7 2.7 0 0 0 1.9 1.9c1.6.4 7.4.4 7.4.4s5.8 0 7.4-.4a2.7 2.7 0 0 0 1.9-1.9c.4-1.6.4-3.5.4-3.5s0-1.9-.4-3.5ZM10.2 14.8V9.2l4.8 2.8-4.8 2.8Z" />
        </svg>
      );
    default:
      return <span className="text-[10px] font-semibold uppercase">{linkKey.slice(0, 2)}</span>;
  }
}

const isAnywhereAccessEntitlementError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.includes('ANYWHERE_ACCESS_ENTITLEMENT_REQUIRED');
};

export const SettingsDialog = memo(function SettingsDialog({
  isOpen,
  onClose,
}: SettingsDialogProps) {
  const { t } = useTypedTranslation();
  const { defaultTab } = useSettingsStore();
  const { checkForUpdates, updateStatus, isElectron } = useAutoUpdater();
  const { subscription } = useUserContext();
  const { user, isSigningIn, signIn, signInWithApple, signOut } = useAuth();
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
    agentLearningEnabled,
    setAgentLearningEnabled,
    showHiddenChats,
    setShowHiddenChats,
    showEnterpriseExtensionSetup,
    setShowEnterpriseExtensionSetup,
    biometricToolApprovalEnabled,
    setBiometricToolApprovalEnabled,
    speakReasoningEnabled,
    setSpeakReasoningEnabled,
    voiceBasedApprovalsEnabled,
    setVoiceBasedApprovalsEnabled,
    ttsModel,
  } = useProviderSettingsStore();

  // Local state
  const [isCheckingUpdates, setIsCheckingUpdates] = useState(false);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [systemBugReports, setSystemBugReports] = useState<SystemBugReportRow[]>([]);
  const [systemBugLoading, setSystemBugLoading] = useState(false);
  const [systemBugError, setSystemBugError] = useState<string | null>(null);
  const [isBugDialogOpen, setIsBugDialogOpen] = useState(false);
  const [isPackageImportDialogOpen, setIsPackageImportDialogOpen] = useState(false);
  const [apiHint, setApiHint] = useState<string | null>(null);
  const showVisionProviderCard = import.meta.env.VITE_SHOW_VISION_PROVIDER_SETTINGS === '1';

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
      { id: 'account', label: t('common.nav.profile') },
      { id: 'ai', label: t('settings.aiProviders') },
      { id: 'preferences', label: t('settings.preferences') },
      { id: 'accessibility', label: t('settingsDialog.tabs.accessibility') },
      { id: 'system', label: t('settingsDialog.tabs.system') },
    ];

    if (developerTabUnlocked) {
      tabs.push({ id: 'developer', label: t('settingsDialog.tabs.developer') });
    }

    return tabs;
  }, [developerTabUnlocked, t]);

  const [_canonicalProvider, setProvider] = useState<Provider>('claude');
  const [builderAccessEnabled, setBuilderAccessEnabled] = useState(false);
  const [builderAccessTwoFactorEnabled, setBuilderAccessTwoFactorEnabled] = useState(true);
  const [isSavingBuilderAccess, setIsSavingBuilderAccess] = useState(false);
  const [isAnywhereAccessUnlockOpen, setIsAnywhereAccessUnlockOpen] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [isActivatingEmergencyKillSwitch, setIsActivatingEmergencyKillSwitch] = useState(false);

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
        typeof error?.message === 'string'
          ? error.message
          : t('settingsDialog.failedLoadBugReports');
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

  const handleGoogleSignIn = async () => {
    if (isSigningIn) return;
    try {
      await signIn();
    } catch (error) {
      console.error('Google sign-in failed:', error);
    }
  };

  const handleAppleSignIn = async () => {
    if (isSigningIn) return;
    try {
      await signInWithApple();
    } catch (error) {
      console.error('Apple sign-in failed:', error);
    }
  };

  const handleSignOut = async () => {
    await signOut();
  };

  const handleDeleteAccount = async () => {
    if (isDeletingAccount) return;

    const confirmed =
      typeof window === 'undefined' ? true : window.confirm(t('settings.deleteAccountMessage'));

    if (!confirmed) return;

    setIsDeletingAccount(true);
    try {
      const response = await typedApi.post('/oauth/delete-account', {
        source: 'desktop-app',
      });

      const message =
        typeof response?.message === 'string' && response.message.trim().length > 0
          ? response.message
          : t('settingsDialog.accountDeletionScheduled');
      alert(message);

      await signOut();
      onClose();
    } catch (error) {
      console.error('Account deletion failed:', error);
      alert(t('settingsDialog.accountDeletionFailed'));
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
      if (enabled && isAnywhereAccessEntitlementError(error)) {
        setIsAnywhereAccessUnlockOpen(true);
        return;
      }
      console.error('Failed to update anywhere access:', error);
      alert(error.message || t('settingsDialog.anywhereAccessUpdateFailed'));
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
      alert(error.message || t('settingsDialog.twoFactorUpdateFailed'));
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
      const errorMsg = result.error || t('settingsDialog.authenticationFailed');
      alert(t('settingsDialog.authenticationRequired', { error: errorMsg }));
      return false;
    }
    return true;
  }, []);

  const profilePicture =
    user && typeof (user as any).profilePicture === 'string'
      ? ((user as any).profilePicture as string)
      : undefined;
  const subscriptionTier =
    subscription.plan === 'Pro'
      ? 'pro'
      : subscription.plan === 'Business'
        ? 'business'
        : subscription.plan === 'Enterprise'
          ? 'enterprise'
          : 'free';

  const formatBugTimestamp = (value?: string | null): string => {
    if (!value) return t('common.unknown');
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
          name: t('settingsDialog.submitApiExampleName'),
          description: t('settingsDialog.submitApiExampleDescription'),
          stacktrace: t('settingsDialog.submitApiExampleStacktrace'),
          date: new Date().toISOString(),
        },
      ],
    };
    const snippet = `curl -X POST ${endpoint} \\\n  -H 'Content-Type: application/json' \\\n  -d '${JSON.stringify(payload, null, 2)}'`;
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error(t('settingsDialog.clipboardUnavailable'));
      }
      await navigator.clipboard.writeText(snippet);
      setApiHint(t('settingsDialog.submitApiCopied'));
    } catch (error) {
      console.warn('Failed to copy Submit Bugs API snippet:', error);
      setApiHint(t('settingsDialog.copyFailedUpdatePayload'));
    }
  }, [t, user]);

  const handleOpenGetApi = useCallback(async () => {
    const endpoint = getApiUrl('/bug-reports?limit=50');
    try {
      await typedApi.post('/system/open-external', { url: endpoint });
      setApiHint(t('settingsDialog.openedGetApi'));
    } catch (error) {
      console.warn('Failed to open Get Bugs API endpoint:', error);
      setApiHint(t('settingsDialog.failedOpenGetApi'));
    }
  }, [t]);

  const handleOpenSocialLink = useCallback(async (url: string) => {
    try {
      await typedApi.post('/system/open-external', { url });
    } catch (error) {
      console.warn('Failed to open social link via system bridge, using window fallback:', error);
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }, []);

  return (
    <>
      <Dialog
        isOpen={isOpen}
        onClose={onClose}
        maxWidth="2xl"
        footerClassName="border-t border-slate-700/60 bg-slate-950/95 px-4 py-3 sm:px-8"
        footer={
          <div className="flex items-center justify-center gap-2">
            {SOCIAL_LINKS.map(link => (
              <button
                key={link.key}
                type="button"
                onClick={() => void handleOpenSocialLink(link.url)}
                aria-label={link.label}
                title={link.label}
                className="flex h-7 w-7 items-center justify-center rounded-lg border border-sky-300/25 bg-slate-900/80 text-blue-100/90 transition-all duration-200 hover:-translate-y-0.5 hover:border-cyan-300/60 hover:bg-sky-500/20 hover:text-cyan-100"
              >
                <SocialBrandIcon linkKey={link.key} />
              </button>
            ))}
          </div>
        }
      >
        <div className="flex flex-col gap-4">
          {/* User Profile Section */}
          <div className="flex items-center gap-3">
            {user && (
              <div className="relative">
                {profilePicture ? (
                  <img
                    src={profilePicture}
                    alt={t('common.nav.profile')}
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
                <AuthProviderButtons
                  isSigningIn={isSigningIn}
                  onGoogleSignIn={handleGoogleSignIn}
                  onAppleSignIn={handleAppleSignIn}
                />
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
                      <p className="text-sm font-medium text-slate-100">
                        {t('settingsDialog.subscription')}
                      </p>
                      <p className="text-[11px] text-slate-400 truncate">
                        {user
                          ? t('settingsDialog.subscriptionPlan', { plan: subscription.plan })
                          : t('settingsDialog.signInToManage')}
                      </p>
                    </div>
                    {user && subscription.plan !== 'Enterprise' ? (
                      <UpgradePlanDialog currentTier={subscriptionTier} size="sm" />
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
                        <p className="text-sm font-medium text-slate-100">
                          {t('mobile.twoFactorTitle')}
                        </p>
                        <p className="text-[11px] text-slate-400 ">
                          {t('settingsDialog.anywhereAccessDescription')}
                        </p>
                      </div>
                    </div>
                    {user ? (
                      <div className="flex flex-col flex-1 space-y-2">
                        <div
                          className="flex items-center justify-between"
                          title={t('settingsDialog.twoFactorTooltip')}
                        >
                          <span className="text-xs text-slate-400 cursor-help">
                            {t('settingsDialog.twoFactorRequired')}
                          </span>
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
                          title={t('settingsDialog.anywhereAccessToggleTooltip')}
                          className={`mt-auto w-full px-3 py-1.5 text-xs font-medium rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-60
                            ${
                              builderAccessEnabled
                                ? 'text-red-400 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30'
                                : 'text-slate-100 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40'
                            }`}
                        >
                          {builderAccessEnabled
                            ? t('common.action.disable')
                            : t('common.action.enable')}
                        </button>
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-500">{t('settings.signInRequired')}</p>
                    )}
                  </div>

                  {/* Delete Account */}
                  <div className="flex flex-col rounded-xl border border-red-500/20 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-red-500/10 flex items-center justify-center">
                        <Trash2 size={16} className="text-red-300" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">
                          {t('settings.deleteAccount')}
                        </p>
                        <p className="text-[11px] text-slate-400 truncate">
                          {t('settingsDialog.deleteAccountDescription')}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleDeleteAccount}
                      disabled={isDeletingAccount}
                      className="mt-auto w-full px-3 py-1.5 text-xs font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 rounded-lg transition-colors disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {isDeletingAccount
                        ? t('common.status.deleting')
                        : t('settings.deleteAccount')}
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
                          <p className="text-[11px] font-medium text-slate-300">
                            {t('settingsDialog.openAs')}
                          </p>
                          <p className="text-[10px] text-slate-500">
                            {t('settingsDialog.openAsDescription')}
                          </p>
                        </div>
                        <select
                          value={wakeWordSummonMode}
                          onChange={e => setWakeWordSummonMode(e.target.value as 'voice' | 'text')}
                          className="h-8 rounded-lg border border-slate-600/50 bg-slate-700/50 px-2.5 text-xs text-slate-200 focus:border-sky-500/50 focus:outline-none focus:ring-1 focus:ring-sky-500/30"
                        >
                          <option value="voice">{t('settingsDialog.voiceMode')}</option>
                          <option value="text">{t('settingsDialog.textMode')}</option>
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
                    <span className="text-xs text-slate-400">
                      {t('settingsDialog.shareFrontmostAppContext')}
                    </span>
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

                {/* Agent Learning Card */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-emerald-500/10 flex items-center justify-center">
                      <BrainCircuit size={16} className="text-emerald-400" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">
                        {t('settingsDialog.agentLearningTitle')}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {t('settingsDialog.agentLearningDescription')}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-400">
                      {t('settingsDialog.enableLearningProposals')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setAgentLearningEnabled(!agentLearningEnabled)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition ${
                        agentLearningEnabled ? 'bg-emerald-500' : 'bg-slate-600/50'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                          agentLearningEnabled ? 'translate-x-4' : 'translate-x-0.5'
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
                      <p className="text-sm font-medium text-slate-100">
                        {t('settingsDialog.biometricAuthentication')}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {t('settingsDialog.biometricRequireTouchId')}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-400">
                      {t('settingsDialog.biometricVerifyIdentity')}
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
                      <p className="text-sm font-medium text-slate-100">
                        {t('settingsDialog.speakReasoningTitle')}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {t('settingsDialog.speakReasoningDescription')}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-400">
                      {t('settingsDialog.speakReasoningHint')}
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

                {/* Voice-Based Approvals Card */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-cyan-500/10 flex items-center justify-center">
                      <Mic size={16} className="text-cyan-400" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">
                        {t('settingsDialog.voiceApprovalsTitle')}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {t('settingsDialog.voiceApprovalsDescription')}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-400">
                      {t('settingsDialog.voiceApprovalsHint')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setVoiceBasedApprovalsEnabled(!voiceBasedApprovalsEnabled)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition ${
                        voiceBasedApprovalsEnabled ? 'bg-cyan-500' : 'bg-slate-600/50'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                          voiceBasedApprovalsEnabled ? 'translate-x-4' : 'translate-x-0.5'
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
                        <p className="text-sm font-medium text-slate-100">{t('settings.chatAi')}</p>
                        <p className="text-[11px] text-slate-400 truncate">
                          {chatProvider
                            ? `${providerDisplayLabel(chatProvider)}${chatModel ? ` (${chatModel})` : ''}`
                            : t('settings.notConfigured')}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const allowed = await requireSettingsAuth(
                          t('settingsDialog.authReasonUpdateChatModel')
                        );
                        if (allowed) {
                          await openSetupStepper('provider');
                        }
                      }}
                      className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
                    >
                      {chatProvider ? t('settings.configure') : t('settings.setup')}
                    </button>
                  </div>

                  {showVisionProviderCard ? (
                    <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                      {/* Vision AI Provider Card (hidden for now) */}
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
                          <p className="text-sm font-medium text-slate-100">
                            {t('settings.visionAi')}
                          </p>
                          <p className="text-[11px] text-slate-400 truncate">
                            {visionProvider
                              ? `${providerDisplayLabel(visionProvider)}${visionModel ? ` (${visionModel})` : ''}`
                              : t('settings.notConfigured')}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          const allowed = await requireSettingsAuth(
                            t('settingsDialog.authReasonUpdateVisionModel')
                          );
                          if (allowed) {
                            await openSetupStepper('vision-provider');
                          }
                        }}
                        className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
                      >
                        {visionProvider ? t('settings.configure') : t('settings.setup')}
                      </button>
                    </div>
                  ) : null}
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
                        <p className="text-sm font-medium text-slate-100">
                          {t('settings.textToSpeech')}
                        </p>
                        <p className="text-[11px] text-slate-400 truncate">
                          {ttsModel || t('settings.notConfigured')}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const allowed = await requireSettingsAuth(
                          t('settingsDialog.authReasonUpdateTts')
                        );
                        if (allowed) {
                          setVoiceSettingsMode('tts');
                        }
                      }}
                      className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
                    >
                      {t('settings.configure')}
                    </button>
                  </div>

                  {/* STT Card */}
                  <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center">
                        <Mic size={16} className="text-amber-400" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-100">
                          {t('settings.speechRecognition')}
                        </p>
                        <p className="text-[11px] text-slate-400 truncate">
                          {t('settingsDialog.sttModelWhisper')}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const allowed = await requireSettingsAuth(
                          t('settingsDialog.authReasonUpdateStt')
                        );
                        if (allowed) {
                          setVoiceSettingsMode('stt');
                        }
                      }}
                      className="w-full px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
                    >
                      {t('settings.configure')}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* System Tab */}
            {settingsTab === 'system' && (
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2 rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <ComputerMetricsCards containerClassName="mb-0" />
                </div>

                {/* App Version & Updates */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-slate-700/50 flex items-center justify-center">
                      <Download size={16} className="text-slate-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">
                        {isElectron
                          ? t('settingsDialog.versionLabel', { version: appVersion || '0.4.0' })
                          : t('settingsDialog.appUpdates')}
                      </p>
                      <p className="text-[11px] text-slate-400 truncate">
                        {isElectron
                          ? updateStatus.updateDownloaded
                            ? t('setup.readyToInstall')
                            : updateStatus.isDownloading
                              ? t('common.status.processing')
                              : updateStatus.isChecking
                                ? t('common.status.checking')
                                : updateStatus.version
                                  ? t('settingsDialog.versionAvailable', {
                                      version: updateStatus.version,
                                    })
                                  : t('settingsDialog.upToDate')
                          : t('settingsDialog.desktopAppRequired')}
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
                          ? t('common.status.checking')
                          : updateStatus.isDownloading
                            ? t('common.status.processing')
                            : updateStatus.version
                              ? t('common.action.download')
                              : t('settings.checkForUpdates')}
                      </button>
                    )
                  ) : (
                    <p className="text-[11px] text-slate-500 text-center">
                      {t('settingsDialog.desktopAppRequired')}
                    </p>
                  )}
                </div>

                {/* Guided Setup */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-cyan-500/10 flex items-center justify-center">
                      <BrainCircuit size={16} className="text-cyan-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">
                        {t('settingsDialog.guidedSetup')}
                      </p>
                      <p className="text-[11px] text-slate-400 truncate">
                        {t('settingsDialog.guidedSetupDescription')}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={openUnifiedSetup}
                    className="w-full px-3 py-1.5 text-xs font-medium text-cyan-100 bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 rounded-lg transition-colors"
                  >
                    {t('settingsDialog.systemSetup')}
                  </button>
                </div>

                {/* Clear Session Data */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center">
                      <AlertOctagon size={16} className="text-amber-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">
                        {t('settingsDialog.clearSessionData')}
                      </p>
                      <p className="text-[11px] text-slate-400 truncate">
                        {t('settingsDialog.clearSessionDataDescription')}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      if (window.confirm(t('settingsDialog.clearSessionDataConfirm'))) {
                        await p1_chatTools.chat(
                          { action: 'delete_all' },
                          'User requested clear all sessions'
                        );
                        alert(t('settingsDialog.sessionDataCleared'));
                      }
                    }}
                    className="w-full px-3 py-1.5 text-xs font-medium text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 rounded-lg transition-colors"
                  >
                    {t('settingsDialog.clearAllSessions')}
                  </button>
                </div>

                {/* Emergency Kill Switch */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-red-500/10 flex items-center justify-center">
                      <AlertOctagon size={16} className="text-red-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">
                        {t('settingsDialog.emergencyKillSwitch')}
                      </p>
                      <p className="text-[11px] text-slate-400 truncate">
                        {t('settingsDialog.emergencyKillSwitchDescription')}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isActivatingEmergencyKillSwitch}
                    onClick={async () => {
                      const confirmed = window.confirm(
                        t('settingsDialog.emergencyKillSwitchConfirm')
                      );
                      if (!confirmed) return;

                      setIsActivatingEmergencyKillSwitch(true);
                      try {
                        const response = await typedApi.call<{
                          success?: boolean;
                          error?: string;
                          message?: string;
                        }>({
                          method: 'POST',
                          path: '/system/emergency-kill-switch',
                        });

                        if (!response?.success) {
                          throw new Error(
                            response?.error || t('settingsDialog.emergencyKillSwitchRequestFailed')
                          );
                        }

                        alert(t('settingsDialog.emergencyKillSwitchActivated'));
                      } catch (error) {
                        console.error('Failed to activate emergency kill switch:', error);
                        alert(t('settingsDialog.emergencyKillSwitchFailed'));
                      } finally {
                        setIsActivatingEmergencyKillSwitch(false);
                      }
                    }}
                    className="w-full px-3 py-1.5 text-xs font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isActivatingEmergencyKillSwitch
                      ? t('settingsDialog.activating')
                      : t('settingsDialog.activateEmergencyKillSwitch')}
                  </button>
                </div>

                {/* Bug Reports */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-rose-500/10 flex items-center justify-center">
                      <AlertOctagon size={16} className="text-rose-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">
                        {t('settingsDialog.bugReports')}
                      </p>
                      <p className="text-[11px] text-slate-400 truncate">
                        {t('settingsDialog.bugReportsDescription')}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsBugDialogOpen(true)}
                    className="w-full px-3 py-1.5 text-xs font-medium text-rose-100 bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/30 rounded-lg transition-colors"
                  >
                    {t('settingsDialog.viewBugReports')}
                  </button>
                </div>

                {/* Package Resources */}
                <div className="rounded-xl border border-slate-600/30 bg-slate-800/40 p-4">
                  <div className="flex items-center gap-2.5 mb-3">
                    <div className="w-8 h-8 rounded-lg bg-cyan-500/10 flex items-center justify-center">
                      <Download size={16} className="text-cyan-300" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-slate-100">
                        {t('settingsDialog.aglitPackages')}
                      </p>
                      <p className="text-[11px] text-slate-400 truncate">
                        {t('settingsDialog.aglitPackagesDescription')}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsPackageImportDialogOpen(true)}
                    className="w-full px-3 py-1.5 text-xs font-medium text-cyan-100 bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 rounded-lg transition-colors"
                  >
                    {t('settingsDialog.importPackages')}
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
                      <p className="text-sm font-medium text-slate-100">
                        {t('settingsDialog.sttDebugging')}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {t('settingsDialog.sttDebuggingDescription')}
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
                    {t('settingsDialog.openReviewWindow')}
                  </button>
                </div>

                <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-medium text-amber-100">
                          {t('settingsDialog.diarization')}
                        </p>
                        <span className="rounded-full border border-amber-400/50 bg-amber-400/10 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-amber-200">
                          {t('settingsDialog.experimental')}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-amber-200/80">
                        {t('settingsDialog.diarizationDescription')}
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
                      <p className="text-sm font-medium text-slate-100">
                        {t('settingsDialog.hiddenChats')}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {t('settingsDialog.hiddenChatsDescription')}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-400">
                      {t('settingsDialog.showHiddenChats')}
                    </span>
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
                        {t('settingsDialog.enterpriseExtensionSetup')}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {t('settingsDialog.enterpriseExtensionSetupDescription')}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-400">
                      {t('settingsDialog.viewEnterpriseExtensionSetup')}
                    </span>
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
                      <p className="text-sm font-medium text-slate-100">
                        {t('settingsDialog.proactiveLearning')}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {t('settingsDialog.proactiveLearningDescription')}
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
                    {t('settingsDialog.openProactiveLearningWindow')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </Dialog>
      <AnywhereAccessUnlockDialog
        isOpen={isAnywhereAccessUnlockOpen}
        onClose={() => setIsAnywhereAccessUnlockOpen(false)}
        requireTwoFactor={builderAccessTwoFactorEnabled}
        currentPlan={subscription.plan}
        currentTier={subscriptionTier}
        onEnabled={nextRequireTwoFactor => {
          setBuilderAccessEnabled(true);
          setBuilderAccessTwoFactorEnabled(nextRequireTwoFactor);
          setIsAnywhereAccessUnlockOpen(false);
        }}
      />

      <AglitPackageImportDialog
        isOpen={isPackageImportDialogOpen}
        onClose={() => setIsPackageImportDialogOpen(false)}
      />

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
        title={t('settingsDialog.bugReports')}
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
                {t('common.action.retry')}
              </button>
            </div>
          ) : systemBugReports.length === 0 ? (
            <div className="text-center py-8">
              <AlertOctagon size={32} className="text-slate-500 mx-auto mb-3" />
              <p className="text-slate-400 text-sm">{t('settingsDialog.noBugReportsFound')}</p>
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
              {t('settingsDialog.copySubmitApi')}
            </button>
            {canAccessGetBugsApi && (
              <button
                onClick={handleOpenGetApi}
                className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
              >
                {t('settingsDialog.openGetApi')}
              </button>
            )}
          </div>
        </div>
      </Dialog>
    </>
  );
});

export default SettingsDialog;
