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
import { AnchoredDialog } from '../AnchoredDialog';
import { Dialog } from '../Dialog';
import { UpgradePlanDialog } from '../UpgradePlanDialog';
import { ComputerMetricsCards } from '../home/HomeComputerMetricsCard';
import { VoiceProviderSetupDialog } from '../setup/VoiceProviderSetupDialog';
import { AnywhereAccessUnlockDialog } from './AnywhereAccessUnlockDialog';
import { SettingsLoginDialog } from './SettingsLoginDialog';
import { SttCorrectionsCard } from './SttCorrectionsCard';

type SystemBugReportRow = AggregatedBugReport;

interface SettingsDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

type SettingsSidebarTab =
  | 'account'
  | 'company'
  | 'preferences'
  | 'accessibility'
  | 'ai'
  | 'system'
  | 'developer';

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

type UserCompanyAssociation = {
  companyId: string;
  companyName?: string;
  organizationId?: string;
};

type CompanyUserRow = {
  userId: string;
  userEmail: string;
  roles: string[];
  scopes: Array<{
    scopeType: 'company' | 'organization' | 'team';
    scopeId: string;
    roleLabel: string;
  }>;
};

type CompanyMembershipRow = {
  id: string;
  scopeType: 'company' | 'organization' | 'team';
  scopeId: string;
  companyId: string;
  organizationId?: string;
  teamId?: string;
  role: 'company_admin' | 'organization_admin' | 'team_admin' | 'member';
  roleLabel: string;
  updatedAt: string;
};

type CompanyJoinRequestRow = {
  id: string;
  userId?: string;
  userEmail?: string;
  companyId: string;
  scopeType: 'organization' | 'team';
  scopeId: string;
  organizationId?: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedAt: string;
  updatedAt: string;
};

type CompanyJoinOptionsResponse = {
  success?: boolean;
  companyId?: string;
  myRoles?: string[];
  myMemberships?: CompanyMembershipRow[];
  organizations?: Array<{ organizationId: string; memberCount: number; isMember: boolean }>;
  teams?: Array<{
    teamId: string;
    organizationId?: string;
    memberCount: number;
    isMember: boolean;
  }>;
};

type CompanyOverviewResponse = {
  success?: boolean;
  companyId?: string;
  users?: CompanyUserRow[];
  usersTotalCount?: number;
  usersPagination?: { limit: number; cursor: string; nextCursor: string | null } | null;
  joinOptions?: CompanyJoinOptionsResponse;
  joinRequests?: CompanyJoinRequestRow[];
  adminJoinRequests?: CompanyJoinRequestRow[];
  canReviewJoinRequests?: boolean;
  roles?: CompanyMembershipRow[];
};

type SpoofStatusResponse = {
  success?: boolean;
  active?: boolean;
  targetEmail?: string | null;
  actorEmail?: string | null;
  activatedAt?: string | null;
};

type PersistedCompanySelection = {
  lastCompanyId?: string;
  lastOrganizationByCompany?: Record<string, string>;
  lastTeamByCompany?: Record<string, string>;
};

const COMPANY_SELECTION_STORAGE_KEY = 'settings-dialog-company-selection-v1';
const DEFAULT_SCOPE_ID = 'Default';
const formatOrganizationLabel = (organizationId: string): string =>
  organizationId === DEFAULT_SCOPE_ID ? 'Default Org' : organizationId;
const formatTeamLabel = (teamId: string): string =>
  teamId === DEFAULT_SCOPE_ID ? 'Default Team' : teamId;
const buildFallbackJoinOptions = (companyId: string): CompanyJoinOptionsResponse => ({
  success: true,
  companyId,
  myRoles: ['Member'],
  myMemberships: [
    {
      id: `fallback-org-${companyId}`,
      scopeType: 'organization',
      scopeId: DEFAULT_SCOPE_ID,
      companyId,
      organizationId: DEFAULT_SCOPE_ID,
      role: 'member',
      roleLabel: 'Member',
      updatedAt: new Date().toISOString(),
    },
    {
      id: `fallback-team-${companyId}`,
      scopeType: 'team',
      scopeId: DEFAULT_SCOPE_ID,
      companyId,
      organizationId: DEFAULT_SCOPE_ID,
      teamId: DEFAULT_SCOPE_ID,
      role: 'member',
      roleLabel: 'Member',
      updatedAt: new Date().toISOString(),
    },
  ],
  organizations: [{ organizationId: DEFAULT_SCOPE_ID, memberCount: 1, isMember: true }],
  teams: [
    { teamId: DEFAULT_SCOPE_ID, organizationId: DEFAULT_SCOPE_ID, memberCount: 1, isMember: true },
  ],
});

const settingsCardClassName =
  'rounded-[20px] border border-slate-800 bg-slate-900 p-4 shadow-[0_18px_40px_-28px_rgba(0,0,0,0.75)]';
const settingsWarningCardClassName =
  'rounded-[20px] border border-amber-500/25 bg-[linear-gradient(180deg,rgba(120,53,15,0.95),rgba(17,24,39,1))] p-4';

const readPersistedCompanySelection = (): PersistedCompanySelection => {
  if (typeof window === 'undefined') {
    return {};
  }
  try {
    const raw = window.localStorage.getItem(COMPANY_SELECTION_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as PersistedCompanySelection;
    const teamMap =
      parsed.lastTeamByCompany && typeof parsed.lastTeamByCompany === 'object'
        ? Object.fromEntries(
            Object.entries(parsed.lastTeamByCompany)
              .filter(
                ([key, value]) => key.length > 0 && typeof value === 'string' && value.length > 0
              )
              .map(([key, value]) => [key.toLowerCase(), value])
          )
        : undefined;
    const organizationMap =
      parsed.lastOrganizationByCompany && typeof parsed.lastOrganizationByCompany === 'object'
        ? Object.fromEntries(
            Object.entries(parsed.lastOrganizationByCompany)
              .filter(
                ([key, value]) => key.length > 0 && typeof value === 'string' && value.length > 0
              )
              .map(([key, value]) => [key.toLowerCase(), value])
          )
        : undefined;
    return {
      ...(typeof parsed.lastCompanyId === 'string' && parsed.lastCompanyId.length > 0
        ? { lastCompanyId: parsed.lastCompanyId.toLowerCase() }
        : {}),
      ...(organizationMap ? { lastOrganizationByCompany: organizationMap } : {}),
      ...(teamMap ? { lastTeamByCompany: teamMap } : {}),
    };
  } catch {
    return {};
  }
};

const getUserCompanyAssociation = (user: unknown): UserCompanyAssociation | null => {
  if (!user || typeof user !== 'object') {
    return null;
  }
  const company = (user as { company?: unknown }).company;
  if (!company || typeof company !== 'object') {
    return null;
  }

  const companyId =
    typeof (company as { companyId?: unknown }).companyId === 'string'
      ? (company as { companyId?: string }).companyId?.trim() || ''
      : '';
  if (!companyId) {
    return null;
  }

  const companyName =
    typeof (company as { companyName?: unknown }).companyName === 'string'
      ? (company as { companyName?: string }).companyName?.trim() || undefined
      : undefined;
  const organizationId =
    typeof (company as { organizationId?: unknown }).organizationId === 'string'
      ? (company as { organizationId?: string }).organizationId?.trim() || undefined
      : undefined;

  return {
    companyId,
    ...(companyName ? { companyName } : {}),
    ...(organizationId ? { organizationId } : {}),
  };
};

export const SettingsDialog = memo(function SettingsDialog({
  isOpen,
  onClose,
}: SettingsDialogProps) {
  const { t } = useTypedTranslation();
  const { defaultTab } = useSettingsStore();
  const { checkForUpdates, updateStatus, isElectron } = useAutoUpdater();
  const { subscription } = useUserContext();
  const { user, isSigningIn, signIn, signInWithApple, signOut, checkAuth } = useAuth();
  const {
    toolApprovalMode,
    setToolApprovalMode,
    developerModeEnabled,
    setDeveloperModeEnabled,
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
  const [apiHint, setApiHint] = useState<string | null>(null);
  const showVisionProviderCard = import.meta.env.VITE_SHOW_VISION_PROVIDER_SETTINGS === '1';
  const associatedCompany = useMemo(() => getUserCompanyAssociation(user), [user]);
  const persistedCompanySelection = useMemo(() => readPersistedCompanySelection(), []);
  const [companyLoading, setCompanyLoading] = useState(false);
  const [companyError, setCompanyError] = useState<string | null>(null);
  const [companyUsers, setCompanyUsers] = useState<CompanyUserRow[]>([]);
  const [companyRoles, setCompanyRoles] = useState<CompanyMembershipRow[]>([]);
  const [companyJoinOptions, setCompanyJoinOptions] = useState<CompanyJoinOptionsResponse | null>(
    null
  );
  const [companyJoinRequests, setCompanyJoinRequests] = useState<CompanyJoinRequestRow[]>([]);
  const [companyAdminJoinRequests, setCompanyAdminJoinRequests] = useState<CompanyJoinRequestRow[]>(
    []
  );
  const [canReviewJoinRequests, setCanReviewJoinRequests] = useState(false);
  const [joinRequestBusyId, setJoinRequestBusyId] = useState<string | null>(null);
  const [joinApprovalBusyId, setJoinApprovalBusyId] = useState<string | null>(null);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>(
    persistedCompanySelection.lastCompanyId || ''
  );
  const [selectedOrganizationByCompany, setSelectedOrganizationByCompany] = useState<
    Record<string, string>
  >(persistedCompanySelection.lastOrganizationByCompany || {});
  const [selectedTeamByCompany, setSelectedTeamByCompany] = useState<Record<string, string>>(
    persistedCompanySelection.lastTeamByCompany || {}
  );
  const [companyHierarchyStep, setCompanyHierarchyStep] = useState<
    'company' | 'organization' | 'team'
  >('company');
  const [spoofStatusLoading, setSpoofStatusLoading] = useState(false);
  const [spoofActive, setSpoofActive] = useState(false);
  const [spoofTargetEmail, setSpoofTargetEmail] = useState<string | null>(null);
  const [spoofActorEmail, setSpoofActorEmail] = useState<string | null>(null);
  const [spoofInputEmail, setSpoofInputEmail] = useState('');
  const [spoofBusy, setSpoofBusy] = useState(false);
  const [spoofError, setSpoofError] = useState<string | null>(null);
  const developerTabVisible = developerModeEnabled;

  const resolveSettingsTab = useCallback(
    (tab: typeof defaultTab): SettingsSidebarTab => {
      if (
        tab === 'account' ||
        tab === 'ai' ||
        tab === 'preferences' ||
        tab === 'accessibility' ||
        tab === 'system'
      ) {
        return tab;
      }
      if (tab === 'developer' && developerTabVisible) {
        return 'developer';
      }
      return 'preferences';
    },
    [developerTabVisible]
  );
  const [settingsTab, setSettingsTab] = useState<SettingsSidebarTab>(() =>
    resolveSettingsTab(defaultTab)
  );
  const [voiceSettingsMode, setVoiceSettingsMode] = useState<'tts' | 'stt' | 'avatar' | null>(null);
  const settingsTabs = useMemo(() => {
    const tabs: Array<{
      id: SettingsSidebarTab;
      label: string;
      description: string;
      Icon: typeof Speaker;
    }> = [
      {
        id: 'account',
        label: 'Account',
        description: 'Plan, sign-in, and workspace controls.',
        Icon: Crown,
      },
      {
        id: 'preferences',
        label: t('settings.preferences'),
        description: 'Language, voice, approvals, and desktop behavior.',
        Icon: Speaker,
      },
      {
        id: 'ai',
        label: 'AI Models',
        description: 'Choose providers and default chat or vision models.',
        Icon: BrainCircuit,
      },
      {
        id: 'accessibility',
        label: t('settingsDialog.tabs.accessibility'),
        description: 'Desktop permissions, approvals, and assistive controls.',
        Icon: Fingerprint,
      },
      {
        id: 'system',
        label: t('settingsDialog.tabs.system'),
        description: 'Desktop health, setup, updates, and local diagnostics.',
        Icon: Earth,
      },
    ];

    if (developerTabVisible) {
      tabs.push({
        id: 'developer',
        label: t('settingsDialog.tabs.developer'),
        description: 'Debugging, diagnostics, and internal desktop tools.',
        Icon: FlaskConical,
      });
    }

    return tabs;
  }, [developerTabVisible, t]);
  const [_canonicalProvider, setProvider] = useState<Provider>('claude');
  const [builderAccessEnabled, setBuilderAccessEnabled] = useState(false);
  const [builderAccessTwoFactorEnabled, setBuilderAccessTwoFactorEnabled] = useState(true);
  const [isSavingBuilderAccess, setIsSavingBuilderAccess] = useState(false);
  const [isAnywhereAccessUnlockOpen, setIsAnywhereAccessUnlockOpen] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [isActivatingEmergencyKillSwitch, setIsActivatingEmergencyKillSwitch] = useState(false);
  const [isLoginDialogOpen, setIsLoginDialogOpen] = useState(false);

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
      setSettingsTab(resolveSettingsTab(defaultTab));
    }
  }, [defaultTab, isOpen, resolveSettingsTab]);

  useEffect(() => {
    if (!developerTabVisible && settingsTab === 'developer') {
      setSettingsTab('preferences');
    }
  }, [developerTabVisible, settingsTab]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    void checkAuth();
    if (window.electronAPI?.focusApp) {
      window.electronAPI.focusApp().catch(() => {});
    }
  }, [checkAuth, isOpen]);

  // Load language preference on mount
  useEffect(() => {
    setLanguagePref(getLanguagePreference());
  }, []);

  // Reset bug dialog when settings close
  useEffect(() => {
    if (!isOpen) {
      setIsBugDialogOpen(false);
      setIsLoginDialogOpen(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (user && isLoginDialogOpen) {
      setIsLoginDialogOpen(false);
    }
  }, [isLoginDialogOpen, user]);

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
    const isRemoteScoped =
      typeof window !== 'undefined' &&
      Boolean(
        (window as any).__CHAT_MODE__ === 'public' ||
        (window as any).__CHAT_MODE__ === 'user' ||
        window.location?.pathname?.includes('/remote-access/')
      );
    if (isRemoteScoped) {
      return;
    }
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
    const isRemoteScoped =
      typeof window !== 'undefined' &&
      Boolean(
        (window as any).__CHAT_MODE__ === 'public' ||
        (window as any).__CHAT_MODE__ === 'user' ||
        window.location?.pathname?.includes('/remote-access/')
      );
    if (isRemoteScoped) {
      return;
    }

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

  const activateEmergencyKillSwitch = useCallback(async () => {
    const confirmed = window.confirm(t('settingsDialog.emergencyKillSwitchConfirm'));
    if (!confirmed) return;

    setIsActivatingEmergencyKillSwitch(true);
    try {
      const response = await typedApi.call<{
        success?: boolean;
        error?: string;
      }>({
        method: 'POST',
        path: '/system/emergency-kill-switch',
      });

      if (!response?.success) {
        throw new Error(response?.error || t('settingsDialog.emergencyKillSwitchRequestFailed'));
      }

      alert(t('settingsDialog.emergencyKillSwitchActivated'));
    } catch (error) {
      console.error('Failed to activate emergency kill switch:', error);
      alert(t('settingsDialog.emergencyKillSwitchFailed'));
    } finally {
      setIsActivatingEmergencyKillSwitch(false);
    }
  }, [t]);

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
  const selectedSettingsTabMeta =
    settingsTabs.find(tab => tab.id === settingsTab) ?? settingsTabs[0];
  const planLabel =
    subscription.plan === 'Free'
      ? 'Free plan'
      : subscription.plan === 'Pro'
        ? 'Pro plan'
        : subscription.plan === 'Business'
          ? 'Business plan'
          : subscription.plan === 'Enterprise'
            ? 'Enterprise plan'
            : 'Free plan';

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

  const isAglitEmployee = useMemo(() => {
    const email = user?.email?.toLowerCase() || '';
    return (
      email.endsWith('@aglit.ai') || (spoofActorEmail || '').toLowerCase().endsWith('@aglit.ai')
    );
  }, [spoofActorEmail, user?.email]);

  const organizationList = useMemo(() => {
    const organizations = companyJoinOptions?.organizations || [];
    const teams = companyJoinOptions?.teams || [];
    const byOrg = new Map<
      string,
      {
        organization: { organizationId: string; memberCount: number; isMember: boolean };
        teams: Array<{
          teamId: string;
          organizationId?: string;
          memberCount: number;
          isMember: boolean;
        }>;
      }
    >();

    for (const org of organizations) {
      byOrg.set(org.organizationId, {
        organization: org,
        teams: [],
      });
    }

    for (const team of teams) {
      const organizationId = team.organizationId || 'Default';
      if (!byOrg.has(organizationId)) {
        byOrg.set(organizationId, {
          organization: {
            organizationId,
            memberCount: 0,
            isMember: false,
          },
          teams: [],
        });
      }
      byOrg.get(organizationId)?.teams.push(team);
    }

    return Array.from(byOrg.values())
      .map(entry => ({
        organization: entry.organization,
        teams: entry.teams.sort((a, b) => a.teamId.localeCompare(b.teamId)),
      }))
      .sort((a, b) => a.organization.organizationId.localeCompare(b.organization.organizationId));
  }, [companyJoinOptions?.organizations, companyJoinOptions?.teams]);

  const memberOrganizationTree = useMemo(() => {
    const memberships = companyJoinOptions?.myMemberships || [];
    const byOrg = new Map<
      string,
      {
        organizationId: string;
        orgRoles: Set<string>;
        teams: Map<string, { teamId: string; roles: Set<string> }>;
      }
    >();

    for (const membership of memberships) {
      if (membership.scopeType === 'company') {
        continue;
      }
      const organizationId =
        membership.organizationId ||
        (membership.scopeType === 'organization' ? membership.scopeId : '');
      if (!organizationId) {
        continue;
      }
      if (!byOrg.has(organizationId)) {
        byOrg.set(organizationId, {
          organizationId,
          orgRoles: new Set<string>(),
          teams: new Map<string, { teamId: string; roles: Set<string> }>(),
        });
      }
      const orgEntry = byOrg.get(organizationId)!;

      if (membership.scopeType === 'organization') {
        orgEntry.orgRoles.add(membership.roleLabel);
        continue;
      }

      const teamId = membership.teamId || membership.scopeId;
      if (!orgEntry.teams.has(teamId)) {
        orgEntry.teams.set(teamId, { teamId, roles: new Set<string>() });
      }
      orgEntry.teams.get(teamId)?.roles.add(membership.roleLabel);
    }

    return Array.from(byOrg.values())
      .map(entry => ({
        organizationId: entry.organizationId,
        orgRoles: Array.from(entry.orgRoles.values()).sort((a, b) => a.localeCompare(b)),
        teams: Array.from(entry.teams.values())
          .map(team => ({
            teamId: team.teamId,
            roles: Array.from(team.roles.values()).sort((a, b) => a.localeCompare(b)),
          }))
          .sort((a, b) => a.teamId.localeCompare(b.teamId)),
      }))
      .sort((a, b) => a.organizationId.localeCompare(b.organizationId));
  }, [companyJoinOptions?.myMemberships]);
  const memberTeamRolesById = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const org of memberOrganizationTree) {
      for (const team of org.teams) {
        map.set(team.teamId, team.roles);
      }
    }
    return map;
  }, [memberOrganizationTree]);

  const companyIds = useMemo(() => {
    const unique = new Set<string>();
    if (associatedCompany?.companyId) {
      unique.add(associatedCompany.companyId.toLowerCase());
    }
    for (const membership of companyRoles) {
      if (typeof membership.companyId === 'string' && membership.companyId.length > 0) {
        unique.add(membership.companyId.toLowerCase());
      }
    }
    return Array.from(unique.values()).sort((a, b) => a.localeCompare(b));
  }, [associatedCompany?.companyId, companyRoles]);
  const companyDisplayById = useMemo(() => {
    const map = new Map<string, string>();
    if (associatedCompany?.companyId) {
      const normalizedCompanyId = associatedCompany.companyId.toLowerCase();
      map.set(normalizedCompanyId, associatedCompany.companyName || associatedCompany.companyId);
    }
    return map;
  }, [associatedCompany?.companyId, associatedCompany?.companyName]);

  const selectedOrganizationId = selectedCompanyId
    ? selectedOrganizationByCompany[selectedCompanyId] || ''
    : '';
  const selectedTeamId = selectedCompanyId ? selectedTeamByCompany[selectedCompanyId] || '' : '';
  const selectedCompanyLabel = selectedCompanyId
    ? companyDisplayById.get(selectedCompanyId) || selectedCompanyId
    : 'Default Company';
  const allTeamsForSelectedOrganization = useMemo(
    () =>
      organizationList.find(entry => entry.organization.organizationId === selectedOrganizationId)
        ?.teams || [],
    [organizationList, selectedOrganizationId]
  );
  const selectedTeamEntry = useMemo(
    () => allTeamsForSelectedOrganization.find(team => team.teamId === selectedTeamId) || null,
    [allTeamsForSelectedOrganization, selectedTeamId]
  );
  const isSelectedTeamMember = Boolean(selectedTeamEntry?.isMember);
  const selectedOrganizationLabel = formatOrganizationLabel(
    selectedOrganizationId ||
      associatedCompany?.organizationId ||
      organizationList[0]?.organization.organizationId ||
      DEFAULT_SCOPE_ID
  );
  const selectedTeamLabel = selectedTeamId ? formatTeamLabel(selectedTeamId) : 'Select Team';
  const canNavigateToOrganizationStep = Boolean(selectedCompanyId);
  const canNavigateToTeamStep = Boolean(selectedCompanyId && selectedOrganizationId);
  const companyCrumbActive = companyHierarchyStep === 'company';
  const organizationCrumbActive = companyHierarchyStep === 'organization';
  const teamCrumbActive = companyHierarchyStep === 'team';

  const selectedTeamUsers = useMemo(() => {
    if (!selectedTeamId) {
      return [] as CompanyUserRow[];
    }
    const members = companyUsers.filter(user =>
      user.scopes.some(scope => scope.scopeType === 'team' && scope.scopeId === selectedTeamId)
    );
    const currentUserEmail = user?.email?.trim().toLowerCase() || '';
    if (!currentUserEmail) {
      return members;
    }
    const alreadyIncluded = members.some(
      member => member.userEmail.trim().toLowerCase() === currentUserEmail
    );
    if (alreadyIncluded) {
      return members;
    }
    const myMemberships = companyJoinOptions?.myMemberships || [];
    const isCurrentUserMemberOfSelectedTeam = myMemberships.some(
      membership =>
        (membership.scopeType === 'team' && membership.scopeId === selectedTeamId) ||
        membership.teamId === selectedTeamId
    );
    if (!isCurrentUserMemberOfSelectedTeam) {
      return members;
    }
    const fallbackRoles = memberTeamRolesById.get(selectedTeamId) || ['Member'];
    const fallbackUser: CompanyUserRow = {
      userId:
        typeof (user as { id?: unknown })?.id === 'string' && (user as { id: string }).id.length > 0
          ? (user as { id: string }).id
          : `self:${currentUserEmail}`,
      userEmail: user?.email || currentUserEmail,
      roles: fallbackRoles,
      scopes: [
        { scopeType: 'team', scopeId: selectedTeamId, roleLabel: fallbackRoles[0] || 'Member' },
      ],
    };
    return [...members, fallbackUser];
  }, [companyJoinOptions?.myMemberships, companyUsers, memberTeamRolesById, selectedTeamId, user]);

  const requestableTeamsByOrganization = useMemo(
    () =>
      organizationList
        .map(({ organization, teams }) => ({
          organizationId: organization.organizationId,
          teams: teams.filter(team => !team.isMember),
        }))
        .filter(entry => entry.teams.length > 0),
    [organizationList]
  );
  const requestableTeamsForSelectedOrganization = useMemo(
    () =>
      requestableTeamsByOrganization.find(entry => entry.organizationId === selectedOrganizationId)
        ?.teams || [],
    [requestableTeamsByOrganization, selectedOrganizationId]
  );
  const pendingTeamJoinRequestIds = useMemo(
    () =>
      new Set(
        companyJoinRequests
          .filter(request => request.scopeType === 'team' && request.status === 'pending')
          .map(request => request.scopeId)
      ),
    [companyJoinRequests]
  );
  const selectedTeamJoinPending = selectedTeamId
    ? pendingTeamJoinRequestIds.has(selectedTeamId)
    : false;
  const canRequestSelectedTeam =
    Boolean(selectedTeamId) &&
    !isSelectedTeamMember &&
    requestableTeamsForSelectedOrganization.some(team => team.teamId === selectedTeamId) &&
    !selectedTeamJoinPending;
  const visibleAdminJoinRequests = useMemo(() => {
    if (!selectedOrganizationId) {
      return companyAdminJoinRequests;
    }
    return companyAdminJoinRequests.filter(request => {
      if (request.scopeType === 'organization') {
        return request.scopeId === selectedOrganizationId;
      }
      return request.organizationId === selectedOrganizationId;
    });
  }, [companyAdminJoinRequests, selectedOrganizationId]);

  useEffect(() => {
    if (companyIds.length === 0) {
      if (selectedCompanyId) {
        setSelectedCompanyId('');
      }
      return;
    }
    if (selectedCompanyId && companyIds.includes(selectedCompanyId)) {
      return;
    }
    const fallbackCompanyId =
      (associatedCompany?.companyId && companyIds.includes(associatedCompany.companyId)
        ? associatedCompany.companyId
        : null) || companyIds[0];
    setSelectedCompanyId(fallbackCompanyId);
  }, [associatedCompany?.companyId, companyIds, selectedCompanyId]);

  useEffect(() => {
    if (!selectedCompanyId) {
      return;
    }
    const fallbackOrgIds = organizationList.map(entry => entry.organization.organizationId);
    if (fallbackOrgIds.length === 0) {
      return;
    }
    const currentSelectedOrganizationId = selectedOrganizationByCompany[selectedCompanyId];
    if (currentSelectedOrganizationId && fallbackOrgIds.includes(currentSelectedOrganizationId)) {
      return;
    }
    setSelectedOrganizationByCompany(previous => ({
      ...previous,
      [selectedCompanyId]: fallbackOrgIds[0],
    }));
  }, [organizationList, selectedCompanyId, selectedOrganizationByCompany]);

  useEffect(() => {
    if (!selectedCompanyId || !selectedOrganizationId) {
      return;
    }
    const teamIds = allTeamsForSelectedOrganization.map(team => team.teamId);
    const preferredTeamId =
      allTeamsForSelectedOrganization.find(team => team.isMember)?.teamId ||
      allTeamsForSelectedOrganization[0]?.teamId ||
      '';
    const currentSelectedTeamId = selectedTeamByCompany[selectedCompanyId];

    if (teamIds.length === 0) {
      if (currentSelectedTeamId) {
        setSelectedTeamByCompany(previous => ({
          ...previous,
          [selectedCompanyId]: '',
        }));
      }
      return;
    }

    if (currentSelectedTeamId && teamIds.includes(currentSelectedTeamId)) {
      return;
    }

    setSelectedTeamByCompany(previous => ({
      ...previous,
      [selectedCompanyId]: preferredTeamId,
    }));
  }, [
    allTeamsForSelectedOrganization,
    selectedCompanyId,
    selectedOrganizationId,
    selectedTeamByCompany,
  ]);

  useEffect(() => {
    if (!selectedCompanyId) {
      if (companyHierarchyStep !== 'company') {
        setCompanyHierarchyStep('company');
      }
      return;
    }
    if (!selectedOrganizationId && companyHierarchyStep === 'team') {
      setCompanyHierarchyStep('organization');
    }
  }, [companyHierarchyStep, selectedCompanyId, selectedOrganizationId]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      window.localStorage.setItem(
        COMPANY_SELECTION_STORAGE_KEY,
        JSON.stringify({
          ...(selectedCompanyId ? { lastCompanyId: selectedCompanyId } : {}),
          lastOrganizationByCompany: selectedOrganizationByCompany,
          lastTeamByCompany: selectedTeamByCompany,
        } satisfies PersistedCompanySelection)
      );
    } catch {
      // Best-effort local preference persistence.
    }
  }, [selectedCompanyId, selectedOrganizationByCompany, selectedTeamByCompany]);

  const refreshSpoofStatus = useCallback(async () => {
    setSpoofStatusLoading(true);
    setSpoofError(null);
    try {
      const response = await typedApi.call<SpoofStatusResponse>({
        method: 'GET',
        path: '/oauth/spoof/status',
      });
      setSpoofActive(Boolean(response?.active));
      setSpoofTargetEmail(typeof response?.targetEmail === 'string' ? response.targetEmail : null);
      setSpoofActorEmail(typeof response?.actorEmail === 'string' ? response.actorEmail : null);
      if (typeof response?.targetEmail === 'string' && response.targetEmail.length > 0) {
        setSpoofInputEmail(response.targetEmail);
      }
    } catch (error) {
      setSpoofError(error instanceof Error ? error.message : 'Failed to load spoof status');
    } finally {
      setSpoofStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen || !user) {
      return;
    }
    void refreshSpoofStatus();
  }, [isOpen, refreshSpoofStatus, user]);

  const fetchCompanyOverview = useCallback(
    async (companyId: string) => {
      if (!companyId) {
        return;
      }
      setCompanyLoading(true);
      setCompanyError(null);
      try {
        const query: URLSearchParams = new URLSearchParams({
          companyId,
          limit: '100',
        });
        const response: CompanyOverviewResponse = await typedApi.call<CompanyOverviewResponse>({
          method: 'GET',
          path: `/oauth/company/overview?${query.toString()}`,
        });
        if (!response?.success) {
          throw new Error('Failed to load company data');
        }

        const aggregatedUsers = Array.isArray(response.users) ? response.users : [];
        const nextJoinOptions = response.joinOptions ?? buildFallbackJoinOptions(companyId);
        const nextJoinRequests = Array.isArray(response.joinRequests) ? response.joinRequests : [];
        const nextAdminJoinRequests = Array.isArray(response.adminJoinRequests)
          ? response.adminJoinRequests
          : [];
        const nextCanReviewJoinRequests = Boolean(response.canReviewJoinRequests);
        const nextRoles = Array.isArray(response.roles) ? response.roles : [];

        const uniqueUsersById = new Map<string, CompanyUserRow>();
        for (const row of aggregatedUsers) {
          uniqueUsersById.set(row.userId, row);
        }
        const currentUserEmail = user?.email?.trim() || '';
        if (currentUserEmail.length > 0) {
          const hasCurrentUser = Array.from(uniqueUsersById.values()).some(
            row => row.userEmail.trim().toLowerCase() === currentUserEmail.toLowerCase()
          );
          if (!hasCurrentUser) {
            uniqueUsersById.set(`self:${currentUserEmail.toLowerCase()}`, {
              userId:
                typeof (user as { id?: unknown })?.id === 'string'
                  ? (user as { id: string }).id || `self:${currentUserEmail.toLowerCase()}`
                  : `self:${currentUserEmail.toLowerCase()}`,
              userEmail: currentUserEmail,
              roles: ['Member'],
              scopes: [
                { scopeType: 'organization', scopeId: DEFAULT_SCOPE_ID, roleLabel: 'Member' },
                { scopeType: 'team', scopeId: DEFAULT_SCOPE_ID, roleLabel: 'Member' },
              ],
            });
          }
        }
        setCompanyUsers(Array.from(uniqueUsersById.values()));
        setCompanyJoinOptions(nextJoinOptions);
        setCompanyJoinRequests(nextJoinRequests);
        setCompanyAdminJoinRequests(nextAdminJoinRequests);
        setCanReviewJoinRequests(nextCanReviewJoinRequests);
        setCompanyRoles(nextRoles);
      } catch (_error) {
        const currentUserEmail = user?.email?.trim() || '';
        setCompanyJoinOptions(buildFallbackJoinOptions(companyId));
        setCompanyUsers(
          currentUserEmail.length > 0
            ? [
                {
                  userId:
                    typeof (user as { id?: unknown })?.id === 'string'
                      ? (user as { id: string }).id || `self:${currentUserEmail.toLowerCase()}`
                      : `self:${currentUserEmail.toLowerCase()}`,
                  userEmail: currentUserEmail,
                  roles: ['Member'],
                  scopes: [
                    { scopeType: 'organization', scopeId: DEFAULT_SCOPE_ID, roleLabel: 'Member' },
                    { scopeType: 'team', scopeId: DEFAULT_SCOPE_ID, roleLabel: 'Member' },
                  ],
                },
              ]
            : []
        );
        setCompanyAdminJoinRequests([]);
        setCanReviewJoinRequests(false);
        setCompanyError('Company data is temporarily unavailable. Showing defaults.');
      } finally {
        setCompanyLoading(false);
      }
    },
    [user]
  );

  const startSpoof = useCallback(async () => {
    if (!spoofInputEmail.trim()) {
      setSpoofError('Enter a target user email.');
      return;
    }
    setSpoofBusy(true);
    setSpoofError(null);
    try {
      const response = await typedApi.call<{ success?: boolean; error?: string }>({
        method: 'POST',
        path: '/oauth/spoof/start',
        body: { userEmail: spoofInputEmail.trim().toLowerCase() },
      });
      if (!response?.success) {
        throw new Error(response?.error || 'Failed to start spoof mode');
      }
      await refreshSpoofStatus();
      await checkAuth();
      if (settingsTab === 'company' && selectedCompanyId) {
        await fetchCompanyOverview(selectedCompanyId);
      }
    } catch (error) {
      setSpoofError(error instanceof Error ? error.message : 'Failed to start spoof mode');
    } finally {
      setSpoofBusy(false);
    }
  }, [
    checkAuth,
    fetchCompanyOverview,
    refreshSpoofStatus,
    selectedCompanyId,
    settingsTab,
    spoofInputEmail,
  ]);

  const stopSpoof = useCallback(async () => {
    setSpoofBusy(true);
    setSpoofError(null);
    try {
      const response = await typedApi.call<{ success?: boolean; error?: string }>({
        method: 'POST',
        path: '/oauth/spoof/stop',
      });
      if (!response?.success) {
        throw new Error(response?.error || 'Failed to stop spoof mode');
      }
      setSpoofInputEmail('');
      await refreshSpoofStatus();
      await checkAuth();
      if (settingsTab === 'company' && selectedCompanyId) {
        await fetchCompanyOverview(selectedCompanyId);
      }
    } catch (error) {
      setSpoofError(error instanceof Error ? error.message : 'Failed to stop spoof mode');
    } finally {
      setSpoofBusy(false);
    }
  }, [checkAuth, fetchCompanyOverview, refreshSpoofStatus, selectedCompanyId, settingsTab]);

  const submitJoinRequest = useCallback(
    async (params: {
      scopeType: 'organization' | 'team';
      scopeId: string;
      organizationId?: string;
    }) => {
      if (!selectedCompanyId) {
        return;
      }
      const requestKey = `${params.scopeType}:${params.scopeId}`;
      setJoinRequestBusyId(requestKey);
      try {
        const response = await typedApi.call<{ success?: boolean; error?: string }>({
          method: 'POST',
          path: '/oauth/company/join-requests',
          body: {
            companyId: selectedCompanyId,
            scopeType: params.scopeType,
            scopeId: params.scopeId,
            ...(params.organizationId ? { organizationId: params.organizationId } : {}),
          },
        });

        if (!response?.success) {
          throw new Error(response?.error || 'Failed to submit join request');
        }

        await fetchCompanyOverview(selectedCompanyId);
      } catch (error) {
        setCompanyError(error instanceof Error ? error.message : 'Failed to submit join request');
      } finally {
        setJoinRequestBusyId(null);
      }
    },
    [fetchCompanyOverview, selectedCompanyId]
  );

  const approveJoinRequest = useCallback(
    async (requestId: string) => {
      if (!selectedCompanyId || !requestId) {
        return;
      }
      setJoinApprovalBusyId(`approve:${requestId}`);
      try {
        const response = await typedApi.call<{ success?: boolean; error?: string }>({
          method: 'POST',
          path: `/oauth/company/join-requests/${encodeURIComponent(requestId)}/approve`,
          body: {},
        });
        if (!response?.success) {
          throw new Error(response?.error || 'Failed to approve join request');
        }
        await fetchCompanyOverview(selectedCompanyId);
      } catch (error) {
        setCompanyError(error instanceof Error ? error.message : 'Failed to approve join request');
      } finally {
        setJoinApprovalBusyId(null);
      }
    },
    [fetchCompanyOverview, selectedCompanyId]
  );

  const rejectJoinRequest = useCallback(
    async (requestId: string) => {
      if (!selectedCompanyId || !requestId) {
        return;
      }
      setJoinApprovalBusyId(`reject:${requestId}`);
      try {
        const response = await typedApi.call<{ success?: boolean; error?: string }>({
          method: 'POST',
          path: `/oauth/company/join-requests/${encodeURIComponent(requestId)}/reject`,
          body: {},
        });
        if (!response?.success) {
          throw new Error(response?.error || 'Failed to reject join request');
        }
        await fetchCompanyOverview(selectedCompanyId);
      } catch (error) {
        setCompanyError(error instanceof Error ? error.message : 'Failed to reject join request');
      } finally {
        setJoinApprovalBusyId(null);
      }
    },
    [fetchCompanyOverview, selectedCompanyId]
  );

  useEffect(() => {
    if (!isOpen || settingsTab !== 'company' || !selectedCompanyId) {
      return;
    }
    void fetchCompanyOverview(selectedCompanyId);
  }, [fetchCompanyOverview, isOpen, selectedCompanyId, settingsTab]);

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
        variant="chromeless"
        maxWidth="5xl"
        showCloseButton={false}
        headerContent={null}
        contentScrollable={false}
        contentClassName="p-0 overflow-visible"
        overlayClassName="bg-black/72 backdrop-blur-sm"
        overlayPaddingClassName="px-3 py-4 sm:px-6 sm:py-8"
        className="!max-w-[960px]"
      >
        <AnchoredDialog
          isOpen={isOpen}
          onClose={onClose}
          title="Settings"
          description="Manage your account, models, preferences, and desktop controls."
          widthClassName="w-full"
          bodyClassName="p-0"
          headerClassName="bg-slate-950 px-5"
          footerClassName="bg-slate-950 px-5"
          uniformSurface
          footer={
            <div className="flex items-center justify-between gap-3">
              <div className="text-[11px] text-slate-400">
                {associatedCompany?.companyName || 'Personal workspace'}
                <span className="ml-2 text-slate-500">
                  {appVersion ? `Desktop ${appVersion}` : 'Desktop app'}
                </span>
              </div>
              <div className="flex items-center justify-center gap-2">
                {SOCIAL_LINKS.map(link => (
                  <button
                    key={link.key}
                    type="button"
                    onClick={() => void handleOpenSocialLink(link.url)}
                    aria-label={link.label}
                    title={link.label}
                    className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-600/70 bg-slate-950/75 text-slate-300 transition-all duration-200 hover:-translate-y-0.5 hover:border-slate-500 hover:bg-slate-800/85 hover:text-slate-100"
                  >
                    <SocialBrandIcon linkKey={link.key} />
                  </button>
                ))}
              </div>
            </div>
          }
          className="border-slate-800 bg-slate-950 shadow-[0_36px_100px_-36px_rgba(0,0,0,0.92)]"
        >
          <div className="grid max-h-[78vh] overflow-hidden bg-slate-950 md:grid-cols-[252px,minmax(0,1fr)]">
            <aside className="border-b border-slate-800 bg-slate-950 p-4 md:border-b-0 md:border-r">
              <div className="rounded-[20px] border border-slate-800 bg-slate-900 p-4">
                <div className="flex items-center gap-3">
                  {user ? (
                    <div className="relative shrink-0">
                      {profilePicture ? (
                        <img
                          src={profilePicture}
                          alt={t('common.nav.profile')}
                          className="h-11 w-11 rounded-full border border-slate-700 object-cover"
                        />
                      ) : (
                        <div className="flex h-11 w-11 items-center justify-center rounded-full border border-slate-700 bg-slate-800">
                          <span className="text-sm font-semibold text-white">
                            {user.firstName?.[0] || user.email?.[0] || '?'}
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-dashed border-slate-700 bg-slate-800 text-sm font-semibold text-slate-300">
                      ?
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-100">
                      {user
                        ? user.firstName && user.lastName
                          ? `${user.firstName} ${user.lastName}`
                          : user.email
                        : 'Not signed in'}
                    </p>
                    <p className="mt-1 truncate text-xs text-slate-400">
                      {user ? user.email : 'Use a dedicated login dialog to connect your account.'}
                    </p>
                  </div>
                </div>

                <div className="mt-4 flex items-center gap-2">
                  <div className="rounded-full border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-300">
                    {planLabel}
                  </div>
                  {user ? (
                    <button
                      type="button"
                      onClick={handleSignOut}
                      className="rounded-full border border-slate-700 bg-slate-800 px-3 py-1 text-[11px] font-medium text-slate-200 transition hover:border-slate-500 hover:text-white"
                    >
                      {t('common.auth.signOut')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setIsLoginDialogOpen(true)}
                      className="rounded-full border border-sky-400/30 bg-sky-500/12 px-3 py-1 text-[11px] font-medium text-sky-100 transition hover:bg-sky-500/18"
                    >
                      {t('common.auth.signIn')}
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-4">
                <div className="space-y-2">
                  {settingsTabs.map(tab => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setSettingsTab(tab.id)}
                      className={`flex w-full items-start gap-3 rounded-[18px] border px-3 py-3 text-left transition-colors ${
                        settingsTab === tab.id
                          ? 'border-slate-700 bg-slate-900 text-slate-50'
                          : 'border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                      }`}
                    >
                      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-2xl border border-slate-700 bg-slate-800 text-slate-200">
                        <tab.Icon className="h-4 w-4" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">{tab.label}</span>
                        <span className="mt-1 block text-[11px] leading-5 opacity-70">
                          {tab.description}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </aside>

            <div className="min-h-0">
              <div className="border-b border-slate-800 bg-slate-900 px-4 py-4 md:px-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                      {selectedSettingsTabMeta.label}
                    </p>
                    <h2 className="mt-1 text-lg font-semibold text-white">
                      {selectedSettingsTabMeta.label}
                    </h2>
                    <p className="mt-1 text-sm text-slate-400">
                      {selectedSettingsTabMeta.description}
                    </p>
                  </div>
                  <div className="rounded-full border border-slate-700 bg-slate-800 px-3 py-1.5 text-[11px] text-slate-400">
                    {associatedCompany?.companyName || 'Personal workspace'}
                  </div>
                </div>
              </div>

              <div className="max-h-[60vh] overflow-y-auto bg-slate-950 px-4 py-4 md:max-h-[72vh] md:px-5 md:py-5">
                {/* Account Tab */}
                {settingsTab === 'account' && (
                  <div className="space-y-3">
                    {isAglitEmployee && (
                      <div className={settingsWarningCardClassName}>
                        <div className="mb-2 flex items-center justify-between">
                          <p className="text-sm font-medium text-amber-100">Employee Spoof User</p>
                          {spoofStatusLoading ? (
                            <span className="text-[10px] text-amber-200/70">Checking...</span>
                          ) : spoofActive ? (
                            <span className="text-[10px] text-emerald-300">Active</span>
                          ) : (
                            <span className="text-[10px] text-slate-400">Inactive</span>
                          )}
                        </div>
                        <p className="mb-3 text-[11px] text-amber-200/80">
                          Restricted: only authenticated <code>@aglit.ai</code> users can spoof.
                        </p>
                        <div className="flex items-center gap-2">
                          <input
                            type="email"
                            value={spoofInputEmail}
                            onChange={event => setSpoofInputEmail(event.target.value)}
                            placeholder="allen@aglit.ai"
                            className="h-8 flex-1 rounded-lg border border-amber-400/30 bg-slate-900/60 px-2 text-xs text-slate-100 focus:border-amber-400/70 focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={spoofBusy || !isAglitEmployee}
                            onClick={() => void startSpoof()}
                            className="rounded-md border border-amber-400/40 bg-amber-500/20 px-2 py-1 text-[11px] text-amber-100 hover:bg-amber-500/30 disabled:opacity-50"
                          >
                            {spoofBusy ? 'Starting...' : 'Spoof User'}
                          </button>
                          <button
                            type="button"
                            disabled={spoofBusy || !spoofActive || !isAglitEmployee}
                            onClick={() => void stopSpoof()}
                            className="rounded-md border border-red-400/40 bg-red-500/20 px-2 py-1 text-[11px] text-red-100 hover:bg-red-500/30 disabled:opacity-50"
                          >
                            {spoofBusy ? 'Stopping...' : 'Stop'}
                          </button>
                        </div>
                        {spoofActive && spoofTargetEmail && (
                          <p className="mt-2 text-[11px] text-slate-300">
                            Spoofing as <span className="text-amber-100">{spoofTargetEmail}</span>
                            {spoofActorEmail ? (
                              <span className="text-slate-500"> (actor: {spoofActorEmail})</span>
                            ) : null}
                          </p>
                        )}
                        {spoofError && (
                          <p className="mt-2 text-[11px] text-red-300">{spoofError}</p>
                        )}
                      </div>
                    )}

                    {/* Subscription Card */}
                    <div className={settingsCardClassName}>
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
                      <div className={`flex flex-col ${settingsCardClassName}`}>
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
                                    builderAccessTwoFactorEnabled
                                      ? 'translate-x-4'
                                      : 'translate-x-0.5'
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
                          <p className="text-[11px] text-slate-500">
                            {t('settings.signInRequired')}
                          </p>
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

                {/* Company Tab */}
                {settingsTab === 'company' && (associatedCompany || companyIds.length > 0) && (
                  <div className="space-y-3">
                    <div className={settingsCardClassName}>
                      <div className="mb-3 rounded-md border border-slate-700/50 bg-slate-900/50 px-3 py-2">
                        <div className="flex flex-wrap items-center gap-1 text-[11px] text-slate-300">
                          <button
                            type="button"
                            onClick={() => {
                              if (!selectedCompanyId) {
                                setCompanyHierarchyStep('company');
                                return;
                              }
                              setCompanyHierarchyStep('company');
                            }}
                            className={`cursor-pointer rounded px-1 text-left hover:bg-slate-800/70 ${
                              companyCrumbActive ? 'bg-cyan-500/20 text-cyan-100' : 'text-slate-100'
                            }`}
                          >
                            {selectedCompanyLabel}
                          </button>
                          {selectedOrganizationId && (
                            <>
                              <span className="text-slate-500">&gt;</span>
                              <button
                                type="button"
                                disabled={!canNavigateToOrganizationStep}
                                onClick={() => {
                                  setCompanyHierarchyStep('organization');
                                }}
                                className={`cursor-pointer rounded px-1 text-left hover:bg-slate-800/70 disabled:cursor-default disabled:text-slate-500 disabled:hover:bg-transparent ${
                                  organizationCrumbActive
                                    ? 'bg-cyan-500/20 text-cyan-100'
                                    : 'text-slate-100'
                                }`}
                              >
                                {selectedOrganizationLabel}
                              </button>
                            </>
                          )}
                          {selectedTeamId && (
                            <>
                              <span className="text-slate-500">&gt;</span>
                              <button
                                type="button"
                                disabled={!canNavigateToTeamStep}
                                onClick={() => {
                                  setCompanyHierarchyStep('team');
                                }}
                                className={`cursor-pointer rounded px-1 text-left hover:bg-slate-800/70 disabled:cursor-default disabled:text-slate-500 disabled:hover:bg-transparent ${
                                  teamCrumbActive
                                    ? 'bg-cyan-500/20 text-cyan-100'
                                    : 'text-slate-100'
                                }`}
                              >
                                {selectedTeamLabel}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="rounded-lg border border-slate-700/50 bg-slate-900/40 p-3">
                        {companyHierarchyStep === 'company' && (
                          <>
                            <p className="mb-2 text-xs font-medium text-slate-200">Organizations</p>
                            <div className="space-y-1.5">
                              {organizationList.map(({ organization, teams }) => (
                                <button
                                  key={`org-select-${selectedCompanyId}-${organization.organizationId}`}
                                  type="button"
                                  onClick={() => {
                                    setSelectedOrganizationByCompany(previous => ({
                                      ...previous,
                                      [selectedCompanyId]: organization.organizationId,
                                    }));
                                    setCompanyHierarchyStep('organization');
                                  }}
                                  className="w-full rounded-md border border-slate-700/60 bg-slate-800/60 px-2.5 py-2 text-left text-[11px] text-slate-200 hover:bg-slate-800/80"
                                >
                                  <p className="truncate font-medium">
                                    {formatOrganizationLabel(organization.organizationId)}
                                  </p>
                                  <p className="text-[10px] text-slate-500">
                                    {teams.length} teams {organization.isMember ? '• Member' : ''}
                                  </p>
                                </button>
                              ))}
                              {organizationList.length === 0 && !companyLoading && (
                                <p className="text-[11px] text-slate-400">
                                  No organizations in this company.
                                </p>
                              )}
                            </div>
                          </>
                        )}

                        {companyHierarchyStep === 'organization' && (
                          <>
                            <p className="mb-2 text-xs font-medium text-slate-200">Teams</p>
                            <div className="space-y-1.5">
                              {allTeamsForSelectedOrganization.map(team => {
                                const pending = pendingTeamJoinRequestIds.has(team.teamId);
                                const busy = joinRequestBusyId === `team:${team.teamId}`;
                                return (
                                  <div
                                    key={`team-entry-${selectedCompanyId}-${selectedOrganizationId}-${team.teamId}`}
                                    className="flex items-center justify-between gap-2 rounded-md border border-slate-700/60 bg-slate-800/60 px-2 py-1.5"
                                  >
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setSelectedTeamByCompany(previous => ({
                                          ...previous,
                                          [selectedCompanyId]: team.teamId,
                                        }));
                                        setCompanyHierarchyStep('team');
                                      }}
                                      className="min-w-0 flex-1 text-left"
                                    >
                                      <p className="truncate text-[11px] font-medium text-slate-100">
                                        {formatTeamLabel(team.teamId)}
                                      </p>
                                      <p className="text-[10px] text-slate-500">
                                        {team.isMember
                                          ? memberTeamRolesById.get(team.teamId)?.join(', ') ||
                                            'Member'
                                          : 'Not a member'}
                                      </p>
                                    </button>
                                    {team.isMember ? (
                                      <span className="text-[10px] text-emerald-300">Member</span>
                                    ) : pending ? (
                                      <span className="text-[10px] text-amber-300">Requested</span>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                          void submitJoinRequest({
                                            scopeType: 'team',
                                            scopeId: team.teamId,
                                            organizationId:
                                              team.organizationId || selectedOrganizationId,
                                          })
                                        }
                                        className="rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2 py-1 text-[10px] text-cyan-100 hover:bg-cyan-500/25 disabled:opacity-50"
                                      >
                                        {busy ? 'Requesting...' : 'Request Join'}
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                              {allTeamsForSelectedOrganization.length === 0 && (
                                <p className="text-[11px] text-slate-400">
                                  No teams in selected organization.
                                </p>
                              )}
                            </div>
                          </>
                        )}

                        {companyHierarchyStep === 'team' && (
                          <div className="space-y-4">
                            <div>
                              <p className="mb-2 text-xs font-medium text-slate-200">
                                Members - {selectedTeamLabel}
                              </p>
                              {selectedTeamId && !isSelectedTeamMember && (
                                <div className="mb-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2">
                                  <p className="text-[10px] text-amber-200">
                                    You are not a member of this team.
                                  </p>
                                  <div className="mt-1.5">
                                    {selectedTeamJoinPending ? (
                                      <span className="text-[10px] text-amber-300">
                                        Join request pending
                                      </span>
                                    ) : canRequestSelectedTeam ? (
                                      <button
                                        type="button"
                                        disabled={joinRequestBusyId === `team:${selectedTeamId}`}
                                        onClick={() =>
                                          void submitJoinRequest({
                                            scopeType: 'team',
                                            scopeId: selectedTeamId,
                                            organizationId: selectedOrganizationId,
                                          })
                                        }
                                        className="rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2 py-1 text-[10px] text-cyan-100 hover:bg-cyan-500/25 disabled:opacity-50"
                                      >
                                        {joinRequestBusyId === `team:${selectedTeamId}`
                                          ? 'Requesting...'
                                          : 'Request Join'}
                                      </button>
                                    ) : null}
                                  </div>
                                </div>
                              )}
                              {selectedTeamId ? (
                                <div className="space-y-1.5">
                                  {selectedTeamUsers.map(member => (
                                    <div
                                      key={`selected-team-user-${selectedCompanyId}-${selectedTeamId}-${member.userId}`}
                                      className="rounded-md border border-slate-700/60 bg-slate-800/60 px-3 py-2"
                                    >
                                      <p className="text-[11px] text-slate-100">
                                        {member.userEmail}
                                      </p>
                                      <p className="text-[10px] text-slate-500">
                                        {member.roles.join(', ') || 'Member'}
                                      </p>
                                    </div>
                                  ))}
                                  {selectedTeamUsers.length === 0 && (
                                    <p className="text-[11px] text-slate-400">
                                      No users loaded for this team yet.
                                    </p>
                                  )}
                                </div>
                              ) : (
                                <p className="text-[11px] text-slate-400">
                                  Select a team to view members.
                                </p>
                              )}
                            </div>
                            {canReviewJoinRequests && (
                              <div>
                                <p className="mb-2 text-xs font-medium text-slate-200">
                                  Pending Join Requests
                                </p>
                                <div className="space-y-1.5">
                                  {visibleAdminJoinRequests.map(request => (
                                    <div
                                      key={`admin-join-request-${request.id}`}
                                      className="rounded-md border border-slate-700/60 bg-slate-800/60 px-2.5 py-2"
                                    >
                                      <p className="text-[11px] text-slate-100">
                                        {request.userEmail || request.userId || 'Unknown user'}
                                      </p>
                                      <p className="text-[10px] text-slate-500">
                                        {request.scopeType === 'team'
                                          ? `Team: ${request.scopeId}`
                                          : `Organization: ${request.scopeId}`}
                                      </p>
                                      <div className="mt-1.5 flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          disabled={Boolean(joinApprovalBusyId)}
                                          onClick={() => void approveJoinRequest(request.id)}
                                          className="rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[10px] text-emerald-100 hover:bg-emerald-500/25 disabled:opacity-50"
                                        >
                                          {joinApprovalBusyId === `approve:${request.id}`
                                            ? 'Approving...'
                                            : 'Approve'}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={Boolean(joinApprovalBusyId)}
                                          onClick={() => void rejectJoinRequest(request.id)}
                                          className="rounded-md border border-red-500/40 bg-red-500/15 px-2 py-1 text-[10px] text-red-100 hover:bg-red-500/25 disabled:opacity-50"
                                        >
                                          {joinApprovalBusyId === `reject:${request.id}`
                                            ? 'Rejecting...'
                                            : 'Reject'}
                                        </button>
                                      </div>
                                    </div>
                                  ))}
                                  {visibleAdminJoinRequests.length === 0 && (
                                    <p className="text-[11px] text-slate-400">
                                      No pending join requests for this organization.
                                    </p>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {companyLoading && (
                      <p className="text-[11px] text-slate-400">Loading company data...</p>
                    )}
                    {companyError && <p className="text-[11px] text-red-300">{companyError}</p>}
                  </div>
                )}

                {/* Preferences Tab */}
                {settingsTab === 'preferences' && (
                  <div className="grid grid-cols-2 gap-4">
                    {/* Language Card */}
                    <div className={settingsCardClassName}>
                      <div className="flex items-center gap-2.5 mb-3">
                        <div className="w-8 h-8 rounded-lg bg-sky-500/10 flex items-center justify-center">
                          <Globe size={16} className="text-sky-300" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-slate-100">
                            {t('settings.language')}
                          </p>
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
                    <div className={settingsCardClassName}>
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
                            setToolApprovalMode(
                              e.target.value === 'read_only' ? 'read_only' : 'all'
                            )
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
                    <div className={settingsCardClassName}>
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
                              onChange={e =>
                                setWakeWordSummonMode(e.target.value as 'voice' | 'text')
                              }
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
                    <div className={settingsCardClassName}>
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
                    <div className={settingsCardClassName}>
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
                    <div className={settingsCardClassName}>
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
                          onClick={() =>
                            setBiometricToolApprovalEnabled(!biometricToolApprovalEnabled)
                          }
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
                    <div className={settingsCardClassName}>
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
                    <div className={settingsCardClassName}>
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
                      <div className={settingsCardClassName}>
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
                            <p className="text-sm font-medium text-slate-100">
                              {t('settings.chatAi')}
                            </p>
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
                        <div className={settingsCardClassName}>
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
                      <div className={settingsCardClassName}>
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
                      <div className={settingsCardClassName}>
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
                    <div className={`col-span-2 ${settingsCardClassName}`}>
                      <ComputerMetricsCards containerClassName="mb-0" />
                      <div className="mt-4 border-t border-slate-700/40 pt-4">
                        <p className="mb-3 text-[11px] text-slate-400">
                          {t('settingsDialog.emergencyKillSwitchDescription')}
                        </p>
                        <button
                          type="button"
                          disabled={isActivatingEmergencyKillSwitch}
                          onClick={() => void activateEmergencyKillSwitch()}
                          className="w-full px-3 py-1.5 text-xs font-medium text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {isActivatingEmergencyKillSwitch
                            ? t('settingsDialog.activating')
                            : t('settingsDialog.activateEmergencyKillSwitch')}
                        </button>
                      </div>
                    </div>

                    {/* App Version & Updates */}
                    <div className={settingsCardClassName}>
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
                              isCheckingUpdates ||
                              updateStatus.isChecking ||
                              updateStatus.isDownloading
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
                    <div className={settingsCardClassName}>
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
                    <div className={settingsCardClassName}>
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

                    <div className="rounded-xl border border-amber-500/25 bg-amber-500/6 p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-2.5">
                          <div className="mt-0.5 flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/10">
                            <FlaskConical size={16} className="text-amber-300" />
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-amber-100">
                              {t('settings.developerMode')}
                            </p>
                            <p className="mt-1 text-[11px] text-amber-200/80">
                              {t('settings.developerModeDescription')}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          aria-pressed={developerModeEnabled}
                          onClick={() => {
                            const nextValue = !developerModeEnabled;
                            void setDeveloperModeEnabled(nextValue);
                            setSettingsTab(nextValue ? 'developer' : 'system');
                          }}
                          className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition ${
                            developerModeEnabled ? 'bg-amber-500' : 'bg-slate-600/60'
                          }`}
                        >
                          <span
                            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                              developerModeEnabled ? 'translate-x-4' : 'translate-x-0.5'
                            }`}
                          />
                        </button>
                      </div>
                      {developerModeEnabled ? (
                        <button
                          type="button"
                          onClick={() => setSettingsTab('developer')}
                          className="mt-4 w-full rounded-lg border border-amber-400/35 bg-amber-500/14 px-3 py-2 text-xs font-medium text-amber-100 transition-colors hover:bg-amber-500/22"
                        >
                          Open developer settings
                        </button>
                      ) : null}
                    </div>

                    {/* Bug Reports */}
                    <div className={settingsCardClassName}>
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
                  </div>
                )}

                {/* Developer Tab */}
                {developerTabVisible && settingsTab === 'developer' && (
                  <div className="grid grid-cols-2 gap-3">
                    <div className={settingsCardClassName}>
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

                    <div className={settingsWarningCardClassName}>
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

                    <div className={settingsCardClassName}>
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

                    <div className={settingsCardClassName}>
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
                          onClick={() =>
                            setShowEnterpriseExtensionSetup(!showEnterpriseExtensionSetup)
                          }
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

                    <div className={settingsCardClassName}>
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
          </div>
        </AnchoredDialog>
      </Dialog>
      <SettingsLoginDialog
        isOpen={isLoginDialogOpen}
        onClose={() => setIsLoginDialogOpen(false)}
        isSigningIn={isSigningIn}
        onGoogleSignIn={handleGoogleSignIn}
        onAppleSignIn={handleAppleSignIn}
      />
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
