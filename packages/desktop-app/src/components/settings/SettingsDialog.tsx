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
  type P1SystemInput,
  type Provider,
  type PushNotificationAuditRecord,
  type PushNotificationType,
  getProviderLogoFile,
  normalizeProviderInput,
  providerDisplayLabel,
} from '@aglit-ai/types';
import {
  AlertOctagon,
  Bell,
  Bot,
  BrainCircuit,
  Check,
  CheckCircle,
  ChevronDown,
  CreditCard,
  Crown,
  Download,
  Earth,
  Eye,
  Fingerprint,
  FlaskConical,
  Globe,
  Loader2,
  Mic,
  Monitor,
  Smartphone,
  Speaker,
  Trash2,
} from 'lucide-react';

import { typedApi } from '../../api/desktop-api';
import { getApiUrl } from '../../config/api';
import {
  DEFAULT_USER_NOTIFICATION_PREFERENCES,
  type UserNotificationPreferences,
  cacheUserNotificationPreferences,
} from '../../config/notificationPreferences';
import { getRemoteRuntime } from '../../config/remote-runtime';
import { p1_chatTools, p1_systemTools } from '../../generated/tool-client';
import { useAuth } from '../../hooks/useAuth';
import { useAutoUpdater } from '../../hooks/useAutoUpdater';
import { createDesktopPublicApiClient } from '../../lib/publicApiClient';
import { useProviderSettingsStore } from '../../stores/providerSettingsStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { getAssetPath } from '../../utils/assets';
import { isInternalAdminEmail } from '../../utils/internalAdmin';
import { requireTouchId, shouldRequireTouchId } from '../../utils/touchId';
import { AnchoredDialog } from '../AnchoredDialog';
import { Dialog } from '../Dialog';
import { ComputerMetricsCards } from '../home/HomeComputerMetricsCard';
import { VoiceProviderSetupDialog } from '../setup/VoiceProviderSetupDialog';
import { SettingsLoginDialog } from './SettingsLoginDialog';
import { SettingsSectionShell, type SettingsSectionShellItem } from './SettingsSectionShell';
import { SttCorrectionsCard } from './SttCorrectionsCard';

type SystemBugReportRow = AggregatedBugReport;

interface SettingsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  remoteAccountLabel?: string | null;
  onRemoteAccountLogout?: (() => void | Promise<void>) | null;
}

type SettingsSidebarTab =
  | 'account-management'
  | 'emergency'
  | 'computer-metrics'
  | 'devices'
  | 'billing'
  | 'account'
  | 'company'
  | 'anywhere-access'
  | 'preferences'
  | 'accessibility'
  | 'ai'
  | 'system'
  | 'developer';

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

type UpdateSystemInput = Extract<P1SystemInput, { action: 'update' }>;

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

type RemoteUserAccessStatusResponse = {
  success?: boolean;
  error?: string;
  status?: {
    deviceId?: string;
    deviceName?: string;
    enabled?: boolean;
  };
};

type SpoofStatusResponse = {
  success?: boolean;
  active?: boolean;
  targetEmail?: string | null;
  actorEmail?: string | null;
  activatedAt?: string | null;
};

type SubscriptionReceiptRow = {
  id?: string;
  amount?: number;
  amountPaid?: number;
  currency?: string;
  date?: string;
  created?: string | number;
  hostedInvoiceUrl?: string;
  invoicePdf?: string;
  receiptUrl?: string;
  status?: string;
};

type PersistedCompanySelection = {
  lastCompanyId?: string;
  lastOrganizationByCompany?: Record<string, string>;
  lastTeamByCompany?: Record<string, string>;
};

const COMPANY_SELECTION_STORAGE_KEY = 'settings-dialog-company-selection-v1';
const DESKTOP_DOWNLOAD_URL = 'https://aglit.ai/';
const IOS_APP_STORE_URL = 'https://apps.apple.com/us/app/aglit-ai/id6754395814';
const ANDROID_PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=ai.aglit.mobile';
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

const settingsCardClassName = '';
const settingsWarningCardClassName = 'rounded-xl border border-amber-500/30 bg-amber-500/8 p-5';

const PUSH_NOTIFICATION_PREFERENCE_OPTIONS: Array<{
  key: keyof UserNotificationPreferences;
  label: string;
  description: string;
}> = [
  { key: 'taskCreated', label: 'Task created', description: 'When a new task is created.' },
  { key: 'taskCompleted', label: 'Task completed', description: 'Final task responses.' },
  { key: 'taskUpdates', label: 'Task updates', description: 'Non-final task status changes.' },
  { key: 'todoCompleted', label: 'Todo completed', description: 'Completed todos and proof.' },
  { key: 'todoCancelled', label: 'Todo cancelled', description: 'Cancelled todo records.' },
  { key: 'approvals', label: 'Approvals', description: 'Tool requests waiting for a decision.' },
  { key: 'clarifications', label: 'Input needed', description: 'Tasks waiting for your input.' },
  { key: 'chatReplies', label: 'Chat replies', description: 'Completed replies outside tasks.' },
  {
    key: 'emailNotifications',
    label: 'Email notifications',
    description: 'Email copies of responses that did not start from an email.',
  },
];

const settingsPublicApiClient = createDesktopPublicApiClient();

const NOTIFICATION_AUDIT_OUTCOME_LABELS: Record<PushNotificationAuditRecord['outcome'], string> = {
  delivered: 'Delivered',
  partially_delivered: 'Partially delivered',
  failed: 'Failed',
  suppressed: 'Suppressed',
  no_devices: 'No devices',
};

const PUSH_NOTIFICATION_TYPES = new Set<PushNotificationType>([
  'tool_approval_required',
  'task_clarification_required',
  'task_created',
  'task_updated',
  'session_completed',
  'session_error',
  'todo_completed',
  'todo_cancelled',
]);

const NotificationPreferencesSettingsCard = memo(function NotificationPreferencesSettingsCard() {
  const [preferences, setPreferences] = useState(DEFAULT_USER_NOTIFICATION_PREFERENCES);
  const [auditRecords, setAuditRecords] = useState<PushNotificationAuditRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [auditLoading, setAuditLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void settingsPublicApiClient
      .invoke('/users/me/push/preferences', {})
      .then(response => {
        if (!cancelled && response?.preferences) {
          setPreferences(cacheUserNotificationPreferences(response.preferences));
        }
      })
      .catch(loadError => {
        if (!cancelled) {
          setError(
            loadError instanceof Error ? loadError.message : 'Unable to load notifications.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void settingsPublicApiClient
      .invoke('/users/me/push/notifications', {})
      .then(response => {
        if (!cancelled) {
          const records = (response?.notifications ?? []).flatMap(record => {
            if (!PUSH_NOTIFICATION_TYPES.has(record.type as PushNotificationType)) {
              return [];
            }
            return [
              {
                ...record,
                type: record.type as PushNotificationType,
                imageUrl: typeof record.imageUrl === 'string' ? record.imageUrl : null,
              },
            ];
          });
          setAuditRecords(records);
        }
      })
      .catch(loadError => {
        if (!cancelled) {
          setError(
            loadError instanceof Error ? loadError.message : 'Unable to load notification activity.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setAuditLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const updatePreference = async (key: keyof UserNotificationPreferences, enabled: boolean) => {
    const previous = preferences;
    const next = { ...previous, [key]: enabled };
    setPreferences(next);
    setSaving(true);
    setError(null);
    try {
      const response = await settingsPublicApiClient.invoke('/users/me/push/preferences', {
        preferences: next,
      });
      if (response?.preferences) {
        setPreferences(cacheUserNotificationPreferences(response.preferences));
      }
    } catch (saveError) {
      setPreferences(previous);
      setError(saveError instanceof Error ? saveError.message : 'Unable to save notifications.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={settingsCardClassName} data-testid="user-notification-preferences">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/10">
          <Bell size={18} className="text-sky-300" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-slate-100">Notifications</p>
          <p className="mt-1 text-[11px] leading-5 text-slate-400">
            Choose which task, todo, approval, and chat events notify you across your devices.
          </p>
        </div>
      </div>
      {loading ? (
        <div className="flex justify-center py-10 text-slate-400">
          <Loader2 size={18} className="animate-spin" aria-label="Loading notifications" />
        </div>
      ) : (
        <div className="mt-4 divide-y divide-slate-700/60">
          {PUSH_NOTIFICATION_PREFERENCE_OPTIONS.map(option => (
            <label
              key={option.key}
              className="flex cursor-pointer items-center justify-between gap-4 py-3"
            >
              <span className="min-w-0">
                <span className="block text-xs font-medium text-slate-200">{option.label}</span>
                <span className="mt-0.5 block text-[11px] leading-5 text-slate-400">
                  {option.description}
                </span>
              </span>
              <input
                type="checkbox"
                checked={preferences[option.key]}
                disabled={saving}
                onChange={event => void updatePreference(option.key, event.target.checked)}
                className="h-5 w-5 shrink-0 accent-sky-500"
              />
            </label>
          ))}
        </div>
      )}
      {error ? <p className="mt-3 text-[11px] text-red-300">{error}</p> : null}
      <div className="mt-6 border-t border-slate-700/60 pt-5" data-testid="notification-audit-log">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-slate-100">Recent notification activity</p>
            <p className="mt-1 text-[11px] leading-5 text-slate-400">
              Delivery outcomes for your latest notifications. Device tokens are never stored here.
            </p>
          </div>
          <span className="rounded-full bg-slate-800 px-2.5 py-1 text-[10px] font-medium text-slate-300">
            {auditRecords.length}
          </span>
        </div>
        {auditLoading ? (
          <div className="flex justify-center py-8 text-slate-400">
            <Loader2
              size={18}
              className="animate-spin"
              aria-label="Loading notification activity"
            />
          </div>
        ) : auditRecords.length === 0 ? (
          <p className="mt-4 rounded-lg border border-slate-700/60 bg-slate-900/40 px-3 py-4 text-[11px] text-slate-400">
            No notification delivery activity yet.
          </p>
        ) : (
          <div className="mt-4 space-y-2">
            {auditRecords.map(record => (
              <div
                key={record.id}
                className="rounded-lg border border-slate-700/60 bg-slate-900/40 px-3 py-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-slate-200">{record.title}</p>
                    <p className="mt-1 line-clamp-2 text-[11px] leading-5 text-slate-400">
                      {record.body}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2 py-1 text-[10px] font-medium ${
                      record.outcome === 'delivered'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : record.outcome === 'failed' || record.outcome === 'no_devices'
                          ? 'bg-red-500/15 text-red-300'
                          : 'bg-amber-500/15 text-amber-300'
                    }`}
                  >
                    {NOTIFICATION_AUDIT_OUTCOME_LABELS[record.outcome]}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-slate-500">
                  <span>{new Date(record.createdAt).toLocaleString()}</span>
                  <span>{record.deliveredCount} delivered</span>
                  <span>{record.attempts.length} device attempts</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});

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
  remoteAccountLabel,
  onRemoteAccountLogout,
}: SettingsDialogProps) {
  const { t } = useTypedTranslation();
  const { defaultTab, defaultSection } = useSettingsStore();
  const { checkForUpdates, updateStatus, isElectron } = useAutoUpdater();
  const {
    user,
    isSigningIn,
    signIn,
    signInWithX,
    signInWithFacebook,
    signInWithApple,
    signInWithMicrosoft,
    signOut,
    checkAuth,
  } = useAuth();
  const normalizedRemoteAccountLabel = remoteAccountLabel?.trim() || '';
  const effectiveAccountEmail = user?.email || normalizedRemoteAccountLabel;
  const hasEffectiveAccount = Boolean(effectiveAccountEmail);

  const {
    toolApprovalMode,
    setToolApprovalMode,
    developerModeEnabled,
    setDeveloperModeEnabled,
    isDemoComputer,
    setIsDemoComputer,
    demoModeEnabled,
    setDemoModeEnabled,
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
  const [remoteAccessDeviceId, setRemoteAccessDeviceId] = useState('');
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [systemBugReports, setSystemBugReports] = useState<SystemBugReportRow[]>([]);
  const [systemBugLoading, setSystemBugLoading] = useState(false);
  const [systemBugError, setSystemBugError] = useState<string | null>(null);
  const [isBugDialogOpen, setIsBugDialogOpen] = useState(false);
  const [apiHint, setApiHint] = useState<string | null>(null);
  const showVisionProviderCard = import.meta.env.VITE_SHOW_VISION_PROVIDER_SETTINGS === '1';
  const isMacDesktop = typeof window !== 'undefined' && window.electronAPI?.platform === 'darwin';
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
  const [billingReceipts, setBillingReceipts] = useState<SubscriptionReceiptRow[]>([]);
  const [billingLoading, setBillingLoading] = useState(false);
  const [billingError, setBillingError] = useState<string | null>(null);
  const resolveSettingsTab = useCallback((tab: string | null | undefined): SettingsSidebarTab => {
    if (tab === 'account') {
      return 'account-management';
    }
    if (
      tab === 'account-management' ||
      tab === 'emergency' ||
      tab === 'computer-metrics' ||
      tab === 'devices' ||
      tab === 'billing' ||
      tab === 'ai' ||
      tab === 'anywhere-access' ||
      tab === 'preferences' ||
      tab === 'accessibility' ||
      tab === 'system' ||
      tab === 'developer'
    ) {
      return tab;
    }
    return 'account-management';
  }, []);
  const [settingsTab, setSettingsTab] = useState<SettingsSidebarTab>(() =>
    resolveSettingsTab(defaultTab)
  );
  const [activeSettingsSectionId, setActiveSettingsSectionId] = useState<string>('');
  const [voiceSettingsMode, setVoiceSettingsMode] = useState<'tts' | 'stt' | null>(null);
  const settingsTabs = useMemo(() => {
    const tabs: Array<{
      id: SettingsSidebarTab;
      label: string;
      description: string;
      Icon: typeof Speaker;
    }> = [
      {
        id: 'account-management',
        label: 'Account Management',
        description: 'Identity, sign-out, and account deletion.',
        Icon: Crown,
      },
      {
        id: 'emergency',
        label: 'Emergency Kill Switch',
        description: 'Stop computers, sessions, and remote access quickly.',
        Icon: AlertOctagon,
      },
      {
        id: 'computer-metrics',
        label: 'Computer Metrics',
        description: 'CPU, memory, disk, and runtime health.',
        Icon: Monitor,
      },
      {
        id: 'devices',
        label: 'Devices',
        description: 'Computers and devices associated with this account.',
        Icon: Smartphone,
      },
      {
        id: 'billing',
        label: 'Billing',
        description: 'Sales contact and Stripe receipts.',
        Icon: CreditCard,
      },
      {
        id: 'anywhere-access',
        label: 'Anywhere Access',
        description: t('settingsDialog.anywhereAccessDescription'),
        Icon: Earth,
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

    tabs.push({
      id: 'developer',
      label: t('settingsDialog.tabs.developer'),
      description: 'Internal pages, resources, debugging, and desktop tools.',
      Icon: FlaskConical,
    });

    return tabs;
  }, [t]);
  const [_canonicalProvider, setProvider] = useState<Provider>('claude');
  const [builderAccessEnabled, setBuilderAccessEnabled] = useState(false);
  const [builderAccessTwoFactorEnabled, setBuilderAccessTwoFactorEnabled] = useState(true);
  const [builderAccessDeviceId, setBuilderAccessDeviceId] = useState('');
  const [builderAccessDeviceName, setBuilderAccessDeviceName] = useState('');
  const [builderAccessDeviceNameDraft, setBuilderAccessDeviceNameDraft] = useState('');
  const [isSavingBuilderAccess, setIsSavingBuilderAccess] = useState(false);
  const [isSavingBuilderAccessDeviceName, setIsSavingBuilderAccessDeviceName] = useState(false);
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
    const runtime = getRemoteRuntime();
    if (runtime.enabled && !runtime.authReady) {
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
    const runtime = getRemoteRuntime();
    if (runtime.enabled && !runtime.authReady) {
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

          if (typeof response.settings.remoteAccessDeviceName === 'string') {
            const deviceName = response.settings.remoteAccessDeviceName.trim();
            setBuilderAccessDeviceName(deviceName);
            setBuilderAccessDeviceNameDraft(deviceName);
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

  const handleXSignIn = async () => {
    if (isSigningIn) return;
    try {
      await signInWithX();
    } catch (error) {
      console.error('X sign-in failed:', error);
    }
  };

  const handleFacebookSignIn = async () => {
    if (isSigningIn) return;
    try {
      await signInWithFacebook();
    } catch (error) {
      console.error('Facebook sign-in failed:', error);
    }
  };

  const handleMicrosoftSignIn = async () => {
    if (isSigningIn) return;
    try {
      await signInWithMicrosoft();
    } catch (error) {
      console.error('Microsoft sign-in failed:', error);
    }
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

  const handleAnywhereDeviceNameSave = async () => {
    const nextDeviceName = builderAccessDeviceNameDraft.trim();
    if (!nextDeviceName) {
      alert('Device name is required.');
      return;
    }

    setIsSavingBuilderAccessDeviceName(true);
    try {
      const settingsResponse = await typedApi.call<{ success?: boolean; error?: string }>({
        method: 'PUT',
        path: '/system/user-settings',
        body: {
          remoteAccessDeviceName: nextDeviceName,
        },
      });

      if (!settingsResponse?.success) {
        throw new Error(settingsResponse?.error || 'Failed to save device name');
      }

      if (user && builderAccessDeviceId) {
        const syncResponse = await typedApi.call<{
          success?: boolean;
          error?: string;
          message?: string;
        }>({
          method: 'POST',
          path: '/users/me/devices',
          body: {
            deviceId: builderAccessDeviceId,
            deviceName: nextDeviceName,
            enabled: true,
          },
        });

        if (!syncResponse?.success) {
          throw new Error(
            syncResponse?.error || syncResponse?.message || 'Failed to sync device name'
          );
        }
      }

      setBuilderAccessDeviceName(nextDeviceName);
      setBuilderAccessDeviceNameDraft(nextDeviceName);
    } catch (error: any) {
      console.error('Failed to update anywhere access device name:', error);
      alert(error.message || 'Failed to update device name.');
    } finally {
      setIsSavingBuilderAccessDeviceName(false);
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

  const selectedSettingsTabMeta =
    settingsTabs.find(tab => tab.id === settingsTab) ?? settingsTabs[0];

  const formatBugTimestamp = (value?: string | null): string => {
    if (!value) return t('common.unknown');
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) return value;
    return new Date(parsed).toLocaleString();
  };

  const canAccessGetBugsApi = useMemo(() => {
    if (!user?.email) return false;
    return isInternalAdminEmail(user.email);
  }, [user?.email]);

  const isAglitEmployee = useMemo(() => {
    const email = user?.email?.toLowerCase() || '';
    return isInternalAdminEmail(email) || isInternalAdminEmail(spoofActorEmail);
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
  const settingsSectionItems: SettingsSectionShellItem[] = (() => {
    switch (settingsTab) {
      case 'account-management':
        return [
          {
            id: 'account-management-profile',
            label: 'Account Management',
            description: 'Signed-in identity, sign-out, and account deletion safeguards.',
            Icon: Crown,
            status: hasEffectiveAccount ? 'Signed in' : 'Signed out',
          },
          {
            id: 'account-notifications',
            label: 'Notifications',
            description: 'Task, todo, approval, and chat notification preferences.',
            Icon: Bell,
          },
          {
            id: 'desktop-download',
            label: 'Desktop Download',
            description: 'Get Aglit AI for macOS, Windows, and Linux.',
            Icon: Monitor,
            status: 'macOS · Windows · Linux',
          },
          {
            id: 'mobile-download',
            label: 'Mobile Download',
            description: 'Take Aglit AI with you on iOS and Android.',
            Icon: Smartphone,
            status: 'iOS · Android',
          },
          {
            id: 'emergency-kill-switch',
            label: 'Emergency Kill Switch',
            description: 'Stop active Aglit computers, sessions, and remote access.',
            Icon: AlertOctagon,
          },
          {
            id: 'computer-metrics-overview',
            label: 'Computer Metrics',
            description: 'Local system and runtime health metrics.',
            Icon: Monitor,
          },
          {
            id: 'devices-overview',
            label: 'Devices',
            description: 'Devices this account can use for Anywhere Access.',
            Icon: Smartphone,
            status: builderAccessDeviceId ? '1 device' : undefined,
          },
          {
            id: 'billing-overview',
            label: 'Billing',
            description: 'Sales contact and Stripe receipts.',
            Icon: CreditCard,
            status: billingReceipts.length > 0 ? `${billingReceipts.length}` : undefined,
          },
        ];
      case 'emergency':
        return [
          {
            id: 'emergency-kill-switch',
            label: 'Emergency Kill Switch',
            description: 'Stop active Aglit computers, sessions, and remote access.',
            Icon: AlertOctagon,
          },
        ];
      case 'computer-metrics':
        return [
          {
            id: 'computer-metrics-overview',
            label: 'Computer Metrics',
            description: 'Local system and runtime health metrics.',
            Icon: Monitor,
          },
        ];
      case 'devices':
        return [
          {
            id: 'devices-overview',
            label: 'Devices',
            description: 'Devices this account can use for Anywhere Access.',
            Icon: Smartphone,
            status: builderAccessDeviceId ? '1 device' : undefined,
          },
        ];
      case 'billing':
        return [
          {
            id: 'billing-overview',
            label: 'Billing',
            description: 'Sales contact and Stripe receipts.',
            Icon: CreditCard,
            status: billingReceipts.length > 0 ? `${billingReceipts.length}` : undefined,
          },
        ];
      case 'account':
        return [
          ...(isAglitEmployee
            ? [
                {
                  id: 'account-spoof',
                  label: 'Employee spoof',
                  description: 'Temporarily assume another user session for support workflows.',
                  Icon: Eye,
                  status: spoofActive ? 'Active' : 'Off',
                },
              ]
            : []),
          {
            id: 'account-delete',
            label: t('settings.deleteAccount'),
            description: t('settingsDialog.deleteAccountDescription'),
            Icon: Trash2,
          },
        ];
      case 'anywhere-access':
        return [
          {
            id: 'account-anywhere-access',
            label: 'Anywhere Access',
            description: t('settingsDialog.anywhereAccessDescription'),
            Icon: Earth,
            status: builderAccessEnabled ? 'On' : 'Off',
          },
        ];
      case 'company':
        return [
          {
            id: 'company-workspace',
            label: associatedCompany?.companyName || selectedCompanyLabel,
            description: 'Members, roles, organizations, teams, and join requests.',
            Icon: Globe,
            status: companyIds.length > 0 ? `${companyIds.length}` : undefined,
          },
        ];
      case 'preferences':
        return [
          {
            id: 'preferences-language',
            label: 'Language',
            description: t('settings.languageDescription'),
            Icon: Globe,
          },
          {
            id: 'preferences-tool-approval',
            label: 'Approval Mode',
            description: t('settings.toolApprovalModeDescription'),
            Icon: Bot,
          },
          {
            id: 'preferences-wake-word',
            label: 'Smart Summons',
            description: t('settings.wakeWordSummonDescription'),
            Icon: Mic,
          },
          {
            id: 'preferences-learning',
            label: t('settingsDialog.agentLearningTitle'),
            description: t('settingsDialog.agentLearningDescription'),
            Icon: BrainCircuit,
            status: agentLearningEnabled ? 'On' : 'Off',
          },
          {
            id: 'preferences-stt-corrections',
            label: t('settings.sttCorrections.title'),
            description: t('settings.sttCorrections.subtitle'),
            Icon: Mic,
          },
        ];
      case 'accessibility':
        return [
          {
            id: 'accessibility-biometric',
            label: t('settingsDialog.biometricAuthentication'),
            description: t('settingsDialog.biometricRequireTouchId'),
            Icon: Fingerprint,
            status: biometricToolApprovalEnabled ? 'On' : 'Off',
          },
          {
            id: 'accessibility-speak-reasoning',
            label: t('settingsDialog.speakReasoningTitle'),
            description: t('settingsDialog.speakReasoningDescription'),
            Icon: BrainCircuit,
            status: speakReasoningEnabled ? 'On' : 'Off',
          },
          {
            id: 'accessibility-voice-approvals',
            label: t('settingsDialog.voiceApprovalsTitle'),
            description: t('settingsDialog.voiceApprovalsDescription'),
            Icon: Mic,
            status: voiceBasedApprovalsEnabled ? 'On' : 'Off',
          },
        ];
      case 'ai':
        return [
          {
            id: 'ai-chat',
            label: t('settings.chatAi'),
            description: 'Provider and default model for chat.',
            Icon: Bot,
            status: chatProvider ? providerDisplayLabel(chatProvider) : t('settings.notConfigured'),
          },
          ...(showVisionProviderCard
            ? [
                {
                  id: 'ai-vision',
                  label: t('settings.visionAi'),
                  description: 'Provider and default model for vision.',
                  Icon: Eye,
                  status: visionProvider
                    ? providerDisplayLabel(visionProvider)
                    : t('settings.notConfigured'),
                },
              ]
            : []),
          {
            id: 'ai-tts',
            label: t('settings.textToSpeech'),
            description: 'Voice provider and synthesis model.',
            Icon: Speaker,
            status: ttsModel || t('settings.notConfigured'),
          },
          {
            id: 'ai-stt',
            label: t('settings.speechRecognition'),
            description: t('settingsDialog.sttModelWhisper'),
            Icon: Mic,
            status: 'Cartesia',
          },
        ];
      case 'system':
        return [
          {
            id: 'system-health',
            label: 'Computer Metrics',
            description: 'Local system metrics and emergency controls.',
            Icon: Earth,
          },
          {
            id: 'system-updates',
            label: 'Version',
            description: 'Check for and download desktop updates.',
            Icon: Download,
            status: updateStatus.version
              ? updateStatus.version
              : updateStatus.updateDownloaded
                ? t('setup.readyToInstall')
                : t('settingsDialog.upToDate'),
          },
          {
            id: 'system-guided-setup',
            label: 'Setup',
            description: t('settingsDialog.guidedSetupDescription'),
            Icon: BrainCircuit,
          },
          {
            id: 'system-session-data',
            label: 'Data',
            description: t('settingsDialog.clearSessionDataDescription'),
            Icon: AlertOctagon,
          },
          {
            id: 'system-bug-reports',
            label: t('settingsDialog.bugReports'),
            description: t('settingsDialog.bugReportsDescription'),
            Icon: AlertOctagon,
          },
        ];
      case 'developer':
        return [
          {
            id: 'developer-mode',
            label: t('settings.developerMode'),
            description: t('settings.developerModeDescription'),
            Icon: FlaskConical,
            status: developerModeEnabled ? 'On' : 'Off',
          },
          ...(isMacDesktop
            ? [
                {
                  id: 'developer-demo-mode',
                  label: 'Demo Mode',
                  description:
                    'Hide the Dock icon and all Aglit windows on this Mac until Escape is pressed 10 times.',
                  Icon: Eye,
                  status: demoModeEnabled ? 'On' : 'Off',
                },
              ]
            : []),
          {
            id: 'developer-demo-computer',
            label: 'Demo Computer',
            description:
              'Mark this machine as a shared demo computer so remote workspace links show a monitoring disclaimer.',
            Icon: AlertOctagon,
            status: isDemoComputer ? 'On' : 'Off',
          },
          {
            id: 'developer-stt-debugging',
            label: t('settingsDialog.sttDebugging'),
            description: t('settingsDialog.sttDebuggingDescription'),
            Icon: FlaskConical,
          },
          {
            id: 'developer-diarization',
            label: t('settingsDialog.diarization'),
            description: t('settingsDialog.diarizationDescription'),
            Icon: Mic,
            status: interactiveLearningDiarizationEnabled ? 'On' : 'Off',
          },
          {
            id: 'developer-hidden-chats',
            label: t('settingsDialog.hiddenChats'),
            description: t('settingsDialog.hiddenChatsDescription'),
            Icon: Bot,
            status: showHiddenChats ? 'On' : 'Off',
          },
          {
            id: 'developer-extension-setup',
            label: t('settingsDialog.enterpriseExtensionSetup'),
            description: t('settingsDialog.enterpriseExtensionSetupDescription'),
            Icon: Eye,
          },
        ];
      default:
        return [];
    }
  })();
  const selectedSettingsSectionMeta =
    settingsSectionItems.find(item => item.id === activeSettingsSectionId) ??
    settingsSectionItems[0];
  const canNavigateToOrganizationStep = Boolean(selectedCompanyId);
  const canNavigateToTeamStep = Boolean(selectedCompanyId && selectedOrganizationId);
  const companyCrumbActive = companyHierarchyStep === 'company';
  const organizationCrumbActive = companyHierarchyStep === 'organization';
  const teamCrumbActive = companyHierarchyStep === 'team';

  useEffect(() => {
    if (!isOpen || settingsSectionItems.length === 0) {
      return;
    }

    const requestedSection =
      typeof defaultSection === 'string' && defaultSection.trim().length > 0
        ? defaultSection
        : null;

    setActiveSettingsSectionId(previous => {
      if (requestedSection && settingsSectionItems.some(item => item.id === requestedSection)) {
        return requestedSection;
      }
      return settingsSectionItems.some(item => item.id === previous)
        ? previous
        : settingsSectionItems[0]?.id || '';
    });
  }, [defaultSection, isOpen, settingsSectionItems, settingsTab]);

  useEffect(() => {
    if (!isOpen || settingsTab !== 'billing' || billingLoading || billingReceipts.length > 0) {
      return;
    }

    let cancelled = false;
    setBillingLoading(true);
    setBillingError(null);
    typedApi
      .call({
        method: 'GET',
        path: '/subscriptions/receipts',
      })
      .then(response => {
        if (cancelled) return;
        const payload = response as { receipts?: SubscriptionReceiptRow[] };
        setBillingReceipts(Array.isArray(payload.receipts) ? payload.receipts : []);
      })
      .catch(error => {
        if (cancelled) return;
        setBillingError(error instanceof Error ? error.message : 'Failed to load receipts');
      })
      .finally(() => {
        if (!cancelled) {
          setBillingLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [billingLoading, billingReceipts.length, isOpen, settingsTab]);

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

  useEffect(() => {
    if (!isOpen) {
      setRemoteAccessDeviceId('');
      setBuilderAccessDeviceId('');
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const response = await typedApi.call<RemoteUserAccessStatusResponse>({
          method: 'GET',
          path: '/system/remote-user-access',
        });
        if (cancelled) {
          return;
        }
        const deviceId =
          response?.success && typeof response.status?.deviceId === 'string'
            ? response.status.deviceId.trim()
            : '';
        setRemoteAccessDeviceId(deviceId);
        setBuilderAccessDeviceId(deviceId);
        if (typeof response.status?.deviceName === 'string') {
          const deviceName = response.status.deviceName.trim();
          setBuilderAccessDeviceName(deviceName);
          setBuilderAccessDeviceNameDraft(deviceName);
        }
      } catch {
        if (!cancelled) {
          setRemoteAccessDeviceId('');
          setBuilderAccessDeviceId('');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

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

  // Company administration is not currently exposed from the launcher, but these
  // values are still kept for internal routes and future reactivation.
  void canReviewJoinRequests;
  void joinRequestBusyId;
  void joinApprovalBusyId;
  void canNavigateToOrganizationStep;
  void canNavigateToTeamStep;
  void companyCrumbActive;
  void organizationCrumbActive;
  void teamCrumbActive;
  void selectedTeamUsers;
  void canRequestSelectedTeam;
  void visibleAdminJoinRequests;
  void submitJoinRequest;
  void approveJoinRequest;
  void rejectJoinRequest;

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

  const handleOpenExternalUrl = useCallback(async (url: string) => {
    try {
      await typedApi.post('/system/open-external', { url });
    } catch (error) {
      console.warn('Failed to open external URL:', error);
    }
  }, []);

  const renderActiveSettingsContent = () => {
    switch (activeSettingsSectionId) {
      case 'account-management-profile':
        return (
          <div className="space-y-4">
            <div className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-neutral-100 text-neutral-800">
                  <Crown size={18} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-neutral-950">Account Management</p>
                  <p className="mt-1 truncate text-[11px] leading-5 text-neutral-600">
                    {effectiveAccountEmail || 'Not signed in'}
                  </p>
                </div>
              </div>
              {hasEffectiveAccount ? (
                <button
                  type="button"
                  onClick={async () => {
                    if (normalizedRemoteAccountLabel && onRemoteAccountLogout) {
                      await onRemoteAccountLogout();
                    } else {
                      await signOut();
                    }
                    onClose();
                  }}
                  className="mt-5 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm font-medium text-neutral-800 transition-colors hover:bg-neutral-50"
                >
                  Sign out
                </button>
              ) : null}
            </div>

            <div className="rounded-xl border border-red-200 bg-white p-4 shadow-sm">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-red-200 bg-white">
                  <Trash2 size={18} className="text-red-700" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-red-700">{t('settings.deleteAccount')}</p>
                  <p className="mt-1 text-[11px] leading-5 text-neutral-700">
                    {t('settingsDialog.deleteAccountDescription')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleDeleteAccount}
                disabled={isDeletingAccount || !user}
                className="mt-5 w-full rounded-lg border border-red-300 bg-white px-3 py-2 text-sm font-medium text-red-700 transition-colors hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isDeletingAccount ? t('common.status.deleting') : t('settings.deleteAccount')}
              </button>
            </div>
          </div>
        );
      case 'account-notifications':
        return <NotificationPreferencesSettingsCard />;
      case 'desktop-download':
        return (
          <div
            className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm"
            data-testid="desktop-download-settings"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-neutral-100 text-neutral-800">
                <Monitor size={18} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-neutral-950">Desktop Download</p>
                <p className="mt-1 text-[11px] leading-5 text-neutral-600">
                  Run Aglit AI where your work already lives, with native apps for every major
                  desktop platform.
                </p>
                <div className="mt-3 flex flex-wrap gap-2" aria-label="Desktop platforms">
                  {['macOS', 'Windows', 'Linux'].map(platform => (
                    <span
                      key={platform}
                      className="rounded-full border border-neutral-200 bg-neutral-50 px-2.5 py-1 text-[11px] font-medium text-neutral-700"
                    >
                      {platform}
                    </span>
                  ))}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleOpenExternalUrl(DESKTOP_DOWNLOAD_URL)}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-neutral-950 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-neutral-800"
            >
              <Download size={15} />
              Download desktop app
            </button>
          </div>
        );
      case 'mobile-download':
        return (
          <div
            className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm"
            data-testid="mobile-download-settings"
          >
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-neutral-100 text-neutral-800">
                <Smartphone size={18} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-neutral-950">Mobile Download</p>
                <p className="mt-1 text-[11px] leading-5 text-neutral-600">
                  Keep chats, tasks, approvals, and Anywhere Access close on iOS and Android.
                </p>
              </div>
            </div>
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => void handleOpenExternalUrl(IOS_APP_STORE_URL)}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm font-medium text-neutral-800 transition-colors hover:bg-neutral-50"
              >
                <Download size={15} />
                Download for iOS
              </button>
              <button
                type="button"
                onClick={() => void handleOpenExternalUrl(ANDROID_PLAY_STORE_URL)}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm font-medium text-neutral-800 transition-colors hover:bg-neutral-50"
              >
                <Download size={15} />
                Download for Android
              </button>
            </div>
          </div>
        );
      case 'emergency-kill-switch':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-500/10">
                <AlertOctagon size={18} className="text-red-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">Emergency Kill Switch</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settingsDialog.emergencyKillSwitchDescription')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={activateEmergencyKillSwitch}
              disabled={isActivatingEmergencyKillSwitch}
              className="mt-5 w-full rounded-lg border border-red-500/30 bg-red-500/20 px-3 py-2 text-sm font-medium text-red-100 transition-colors hover:bg-red-500/30 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isActivatingEmergencyKillSwitch ? 'Stopping...' : 'Activate Emergency Kill Switch'}
            </button>
          </div>
        );
      case 'computer-metrics-overview':
        return (
          <div className="space-y-4">
            <ComputerMetricsCards containerClassName="mb-0" />
            <div className="rounded-xl border border-slate-700/50 bg-slate-900/70 p-4 text-xs leading-5 text-slate-400">
              Computer Metrics shows the local Aglit runtime health that is already available to the
              desktop app.
            </div>
          </div>
        );
      case 'workspace-streams':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/10">
                <Globe size={18} className="text-sky-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">Workspace</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  Remote workspace streams start from the shared chat surface. Desktop, browser,
                  terminal, mobile, and iPhone streams appear when the current workspace and device
                  expose those surfaces.
                </p>
              </div>
            </div>
            <div className="mt-5 grid gap-2 text-xs text-slate-300 sm:grid-cols-2">
              <div className="rounded-lg border border-slate-700/50 bg-slate-950/40 px-3 py-2">
                Anywhere Access: {builderAccessEnabled ? 'Enabled' : 'Disabled'}
              </div>
              <div className="rounded-lg border border-slate-700/50 bg-slate-950/40 px-3 py-2">
                Two factor: {builderAccessTwoFactorEnabled ? 'Required' : 'Not required'}
              </div>
              <div className="rounded-lg border border-slate-700/50 bg-slate-950/40 px-3 py-2">
                Desktop stream: Available when the device host is online
              </div>
              <div className="rounded-lg border border-slate-700/50 bg-slate-950/40 px-3 py-2">
                Terminal stream: Available when session actions are enabled
              </div>
            </div>
          </div>
        );
      case 'devices-overview':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10">
                <Smartphone size={18} className="text-emerald-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">Devices</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  Devices associated with this account for Anywhere Access.
                </p>
              </div>
            </div>
            <div className="mt-5 space-y-2 text-xs text-slate-300">
              <div className="rounded-lg border border-slate-700/50 bg-slate-950/40 px-3 py-2">
                <div className="font-medium text-slate-100">
                  {builderAccessDeviceName || 'This computer'}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  {builderAccessDeviceId || remoteAccessDeviceId || 'Device id not registered yet'}
                </div>
              </div>
              <div className="rounded-lg border border-slate-700/50 bg-slate-950/40 px-3 py-2">
                Remote access status: {builderAccessEnabled ? 'Enabled' : 'Disabled'}
              </div>
            </div>
          </div>
        );
      case 'billing-overview':
        return (
          <div className="space-y-4">
            <div className={settingsCardClassName}>
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10">
                  <CreditCard size={18} className="text-amber-300" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-slate-100">Billing</p>
                  <p className="mt-1 text-[11px] leading-5 text-slate-400">
                    Contact allen@aglit.ai for sales.
                  </p>
                </div>
              </div>
            </div>
            <div className={settingsCardClassName}>
              <div className="mb-3 flex items-center justify-between gap-3">
                <p className="text-sm font-medium text-slate-100">Stripe receipts</p>
                <span className="text-[11px] text-slate-500">
                  {billingLoading ? 'Loading...' : `${billingReceipts.length} receipt(s)`}
                </span>
              </div>
              {billingError ? (
                <p className="text-xs text-amber-300">{billingError}</p>
              ) : billingReceipts.length > 0 ? (
                <div className="space-y-2">
                  {billingReceipts.slice(0, 5).map((receipt, index) => {
                    const rawAmount = receipt.amountPaid ?? receipt.amount;
                    const amount =
                      typeof rawAmount === 'number'
                        ? `${(rawAmount / 100).toFixed(2)} ${(receipt.currency || 'USD').toUpperCase()}`
                        : 'Amount unavailable';
                    const dateValue = receipt.date ?? receipt.created;
                    const date =
                      typeof dateValue === 'number'
                        ? new Date(dateValue * 1000).toLocaleDateString()
                        : typeof dateValue === 'string'
                          ? new Date(dateValue).toLocaleDateString()
                          : 'Date unavailable';
                    const href =
                      receipt.hostedInvoiceUrl ?? receipt.invoicePdf ?? receipt.receiptUrl ?? null;
                    return (
                      <div
                        key={receipt.id ?? `${date}-${index}`}
                        className="rounded-lg border border-slate-700/50 bg-slate-950/40 px-3 py-2 text-xs text-slate-300"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <span>{amount}</span>
                          <span className="text-slate-500">{date}</span>
                        </div>
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-1 block text-[11px] text-sky-300 hover:text-sky-200"
                          >
                            Open receipt
                          </a>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-slate-500">
                  No Stripe receipts are associated with this account yet.
                </p>
              )}
            </div>
          </div>
        );
      case 'account-spoof':
        return (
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
            {spoofError && <p className="mt-2 text-[11px] text-red-300">{spoofError}</p>}
          </div>
        );
      case 'account-anywhere-access':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-700/50">
                <Earth size={18} className="text-slate-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">Anywhere Access</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settingsDialog.anywhereAccessDescription')}
                </p>
              </div>
            </div>
            <div className="mt-5 space-y-4">
              <label className="block space-y-2">
                <span className="block text-xs text-slate-200">Device Name</span>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={builderAccessDeviceNameDraft}
                    onChange={event => setBuilderAccessDeviceNameDraft(event.target.value)}
                    placeholder={builderAccessDeviceName || 'This computer'}
                    className="min-w-0 flex-1 rounded-lg border border-slate-600/50 bg-slate-950/60 px-3 py-2 text-sm text-slate-100 outline-none transition focus:border-sky-400"
                  />
                  <button
                    type="button"
                    onClick={() => void handleAnywhereDeviceNameSave()}
                    disabled={
                      isSavingBuilderAccessDeviceName ||
                      builderAccessDeviceNameDraft.trim().length === 0 ||
                      builderAccessDeviceNameDraft.trim() === builderAccessDeviceName.trim()
                    }
                    className="inline-flex items-center justify-center rounded-lg border border-slate-600/50 px-3 py-2 text-sm font-medium text-slate-200 transition hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isSavingBuilderAccessDeviceName ? 'Saving...' : 'Save'}
                  </button>
                </div>
                <p className="text-[11px] leading-5 text-slate-500">
                  This label appears in remote approvals, session lists, and device pickers.
                </p>
              </label>
              {user ? (
                <>
                  <div
                    className="flex items-center justify-between"
                    title={t('settingsDialog.twoFactorTooltip')}
                  >
                    <div>
                      <p className="text-xs text-slate-200">
                        {t('settingsDialog.twoFactorRequired')}
                      </p>
                      <p className="mt-1 text-[11px] text-slate-500">
                        Keep a second factor enabled before allowing remote access.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleAnywhereTwoFactorToggle(!builderAccessTwoFactorEnabled)}
                      disabled={isSavingBuilderAccess}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition ${
                        builderAccessTwoFactorEnabled ? 'bg-sky-500' : 'bg-slate-600/50'
                      } disabled:cursor-not-allowed disabled:opacity-60`}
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
                    className={`w-full rounded-lg border px-3 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                      builderAccessEnabled
                        ? 'border-red-500/30 bg-red-500/10 text-red-400 hover:bg-red-500/20'
                        : 'border-slate-600/40 bg-slate-700/50 text-slate-100 hover:bg-slate-700/70'
                    }`}
                  >
                    {builderAccessEnabled ? t('common.action.disable') : t('common.action.enable')}
                  </button>
                </>
              ) : (
                <p className="text-[11px] text-slate-500">{t('settings.signInRequired')}</p>
              )}
            </div>
          </div>
        );
      case 'account-delete':
        return (
          <div className="space-y-4">
            <div className="rounded-xl border border-neutral-200 bg-white p-4 shadow-sm">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-neutral-100 text-neutral-700">
                  <Fingerprint size={18} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-neutral-950">Account</p>
                  <p className="mt-1 truncate text-[11px] leading-5 text-neutral-600">
                    {effectiveAccountEmail || 'Not signed in'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  if (normalizedRemoteAccountLabel && onRemoteAccountLogout) {
                    await onRemoteAccountLogout();
                  } else {
                    await signOut();
                  }
                  onClose();
                }}
                className="mt-5 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm font-medium text-neutral-800 transition-colors hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Sign out
              </button>
            </div>

            <div className="rounded-xl border border-red-200 bg-white p-4 shadow-sm">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-red-200 bg-white">
                  <Trash2 size={18} className="text-red-700" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-red-700">{t('settings.deleteAccount')}</p>
                  <p className="mt-1 text-[11px] leading-5 text-neutral-700">
                    {t('settingsDialog.deleteAccountDescription')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleDeleteAccount}
                disabled={isDeletingAccount}
                className="mt-5 w-full rounded-lg border border-red-300 bg-white px-3 py-2 text-sm font-medium text-red-700 transition-colors hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isDeletingAccount ? t('common.status.deleting') : t('settings.deleteAccount')}
              </button>
            </div>
          </div>
        );
      case 'company-workspace':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/10">
                <Globe size={18} className="text-sky-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">{selectedCompanyLabel}</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {selectedOrganizationLabel}
                  {selectedTeamId ? ` • ${selectedTeamLabel}` : ''}
                </p>
              </div>
            </div>
            <div className="mt-5 space-y-3 text-[11px] text-slate-400">
              <div className="rounded-lg border border-slate-700/50 bg-slate-900/40 px-3 py-2">
                Members: {companyUsers.length} • Roles: {companyRoles.length} • Join requests:{' '}
                {companyJoinRequests.length + companyAdminJoinRequests.length}
              </div>
              {companyError ? (
                <p className="text-red-300">{companyError}</p>
              ) : companyLoading ? (
                <p>Loading company details…</p>
              ) : (
                <p>Company administration remains available for internal workflows.</p>
              )}
            </div>
          </div>
        );
      case 'preferences-language':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/10">
                <Globe size={18} className="text-sky-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">{t('settings.language')}</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settings.languageDescription')}
                </p>
              </div>
            </div>
            <div className="relative mt-5">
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
                  {languageOptions.map(option => (
                    <button
                      key={option.code}
                      type="button"
                      onClick={() => handleLanguageChange(option.code)}
                      className="flex w-full items-center justify-between px-3 py-2 text-sm text-slate-200 transition hover:bg-slate-700/60"
                    >
                      <span className="flex flex-col items-start">
                        <span>{option.nativeName}</span>
                        <span className="text-[11px] text-slate-400">{option.englishName}</span>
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
        );
      case 'preferences-tool-approval':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10">
                <Bot size={18} className="text-emerald-400" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">
                  {t('settings.toolApprovalMode')}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settings.toolApprovalModeDescription')}
                </p>
              </div>
            </div>
            <div
              className="mt-5 flex items-center justify-between"
              title={t('settings.toolApprovalModeHint')}
            >
              <span className="text-xs text-slate-400">{t('settings.toolApprovalModeLabel')}</span>
              <select
                value={toolApprovalMode}
                onChange={e => {
                  const value = e.target.value;
                  if (value === 'all' || value === 'read_only' || value === 'intelligent') {
                    setToolApprovalMode(value);
                  }
                }}
                className="rounded-md border border-slate-700/70 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white focus:border-slate-600 focus:outline-none focus:ring-1 focus:ring-slate-500/50"
              >
                <option value="all" className="bg-slate-900 text-slate-100">
                  {t('settings.toolApprovalAll')}
                </option>
                <option value="intelligent" className="bg-slate-900 text-slate-100">
                  {t('settings.toolApprovalIntelligent')}
                </option>
                <option value="read_only" className="bg-slate-900 text-slate-100">
                  {t('settings.toolApprovalReadOnly')}
                </option>
              </select>
            </div>
          </div>
        );
      case 'preferences-wake-word':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-500/10">
                <Mic size={18} className="text-sky-400" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">{t('settings.wakeWordSummon')}</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settings.wakeWordSummonDescription')}
                </p>
              </div>
            </div>
            <div className="mt-5 flex items-start justify-between gap-3">
              <p className="flex-1 text-[11px] text-sky-300">
                {t('settings.wakeWordSummonWarning')}
              </p>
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
            {wakeWordSummonEnabled ? (
              <div className="mt-4 border-t border-slate-700/40 pt-4">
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
            ) : null}
          </div>
        );
      case 'preferences-proactive':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/10">
                <Eye size={18} className="text-violet-400" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">
                  {t('settings.proactiveAgentMode')}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settings.proactiveAgentModeDescription')}
                </p>
              </div>
            </div>
            <div className="mt-5 flex items-center justify-between">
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
        );
      case 'preferences-learning':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/10">
                <BrainCircuit size={18} className="text-emerald-400" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">
                  {t('settingsDialog.agentLearningTitle')}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settingsDialog.agentLearningDescription')}
                </p>
              </div>
            </div>
            <div className="mt-5 flex items-center justify-between">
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
        );
      case 'preferences-stt-corrections':
        return <SttCorrectionsCard />;
      case 'accessibility-biometric':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10">
                <Fingerprint size={18} className="text-amber-400" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">
                  {t('settingsDialog.biometricAuthentication')}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settingsDialog.biometricRequireTouchId')}
                </p>
              </div>
            </div>
            <div className="mt-5 flex items-center justify-between">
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
        );
      case 'accessibility-speak-reasoning':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-purple-500/10">
                <BrainCircuit size={18} className="text-purple-400" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">
                  {t('settingsDialog.speakReasoningTitle')}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settingsDialog.speakReasoningDescription')}
                </p>
              </div>
            </div>
            <div className="mt-5 flex items-center justify-between">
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
        );
      case 'accessibility-voice-approvals':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-500/10">
                <Mic size={18} className="text-cyan-400" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">
                  {t('settingsDialog.voiceApprovalsTitle')}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settingsDialog.voiceApprovalsDescription')}
                </p>
              </div>
            </div>
            <div className="mt-5 flex items-center justify-between">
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
        );
      case 'ai-chat':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-xl bg-white">
                {chatProvider ? (
                  <img
                    src={getAssetPath(getProviderLogoFile(chatProvider))}
                    alt={chatProvider}
                    className="h-5 w-5 object-contain"
                  />
                ) : (
                  <Bot size={18} className="text-blue-400" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">{t('settings.chatAi')}</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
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
              className="mt-5 w-full rounded-lg border border-slate-600/40 bg-slate-700/50 px-3 py-2 text-sm font-medium text-slate-200 transition-colors hover:bg-slate-700/70"
            >
              {chatProvider ? t('settings.configure') : t('settings.setup')}
            </button>
          </div>
        );
      case 'ai-vision':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-xl bg-white">
                {visionProvider ? (
                  <img
                    src={getAssetPath(getProviderLogoFile(visionProvider))}
                    alt={visionProvider}
                    className="h-5 w-5 object-contain"
                  />
                ) : (
                  <Bot size={18} className="text-purple-400" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">{t('settings.visionAi')}</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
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
              className="mt-5 w-full rounded-lg border border-slate-600/40 bg-slate-700/50 px-3 py-2 text-sm font-medium text-slate-200 transition-colors hover:bg-slate-700/70"
            >
              {visionProvider ? t('settings.configure') : t('settings.setup')}
            </button>
          </div>
        );
      case 'ai-tts':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-green-500/10">
                <Speaker size={18} className="text-green-400" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">{t('settings.textToSpeech')}</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {ttsModel || t('settings.notConfigured')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={async () => {
                const allowed = await requireSettingsAuth(t('settingsDialog.authReasonUpdateTts'));
                if (allowed) {
                  setVoiceSettingsMode('tts');
                }
              }}
              className="mt-5 w-full rounded-lg border border-slate-600/40 bg-slate-700/50 px-3 py-2 text-sm font-medium text-slate-200 transition-colors hover:bg-slate-700/70"
            >
              {t('settings.configure')}
            </button>
          </div>
        );
      case 'ai-stt':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10">
                <Mic size={18} className="text-amber-400" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">
                  {t('settings.speechRecognition')}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settingsDialog.sttModelWhisper')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={async () => {
                const allowed = await requireSettingsAuth(t('settingsDialog.authReasonUpdateStt'));
                if (allowed) {
                  setVoiceSettingsMode('stt');
                }
              }}
              className="mt-5 w-full rounded-lg border border-slate-600/40 bg-slate-700/50 px-3 py-2 text-sm font-medium text-slate-200 transition-colors hover:bg-slate-700/70"
            >
              {t('settings.configure')}
            </button>
          </div>
        );
      case 'system-health':
        return (
          <div className={settingsCardClassName}>
            <ComputerMetricsCards containerClassName="mb-0" />
            <div className="mt-4 border-t border-slate-700/40 pt-4">
              <p className="mb-3 text-[11px] text-slate-400">
                {t('settingsDialog.emergencyKillSwitchDescription')}
              </p>
              <button
                type="button"
                disabled={isActivatingEmergencyKillSwitch}
                onClick={() => void activateEmergencyKillSwitch()}
                className="w-full rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm font-medium text-red-300 transition-colors hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isActivatingEmergencyKillSwitch
                  ? t('settingsDialog.activating')
                  : t('settingsDialog.activateEmergencyKillSwitch')}
              </button>
            </div>
          </div>
        );
      case 'system-updates':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-700/50">
                <Download size={18} className="text-slate-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">
                  {isElectron
                    ? t('settingsDialog.versionLabel', { version: appVersion || '0.4.0' })
                    : t('settingsDialog.appUpdates')}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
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
                <div className="mt-5 flex items-center justify-center gap-1.5 text-xs text-green-400">
                  <CheckCircle size={14} />
                  <span>{t('setup.readyToInstall')}</span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={
                    updateStatus.version
                      ? async () => {
                          const updateArgs: UpdateSystemInput = {
                            action: 'update',
                            updateAction: 'download',
                          };
                          await p1_systemTools.system(
                            updateArgs,
                            'User clicked download update button'
                          );
                        }
                      : handleCheckForUpdates
                  }
                  disabled={
                    isCheckingUpdates || updateStatus.isChecking || updateStatus.isDownloading
                  }
                  className="mt-5 w-full rounded-lg border border-slate-600/40 bg-slate-700/50 px-3 py-2 text-sm font-medium text-slate-200 transition-colors hover:bg-slate-700/70 disabled:opacity-50"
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
              <p className="mt-5 text-center text-[11px] text-slate-500">
                {t('settingsDialog.desktopAppRequired')}
              </p>
            )}
          </div>
        );
      case 'system-guided-setup':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-500/10">
                <BrainCircuit size={18} className="text-cyan-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">
                  {t('settingsDialog.guidedSetup')}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settingsDialog.guidedSetupDescription')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={openUnifiedSetup}
              className="mt-5 w-full rounded-lg border border-cyan-500/40 bg-cyan-500/20 px-3 py-2 text-sm font-medium text-cyan-100 transition-colors hover:bg-cyan-500/30"
            >
              {t('settingsDialog.systemSetup')}
            </button>
          </div>
        );
      case 'system-session-data':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10">
                <AlertOctagon size={18} className="text-amber-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">
                  {t('settingsDialog.clearSessionData')}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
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
              className="mt-5 w-full rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm font-medium text-amber-300 transition-colors hover:bg-amber-500/20"
            >
              {t('settingsDialog.clearAllSessions')}
            </button>
          </div>
        );
      case 'system-bug-reports':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-500/10">
                <AlertOctagon size={18} className="text-rose-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">
                  {t('settingsDialog.bugReports')}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settingsDialog.bugReportsDescription')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsBugDialogOpen(true)}
              className="mt-5 w-full rounded-lg border border-rose-500/30 bg-rose-500/20 px-3 py-2 text-sm font-medium text-rose-100 transition-colors hover:bg-rose-500/30"
            >
              {t('settingsDialog.viewBugReports')}
            </button>
          </div>
        );
      case 'developer-mode':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10">
                <FlaskConical size={18} className="text-amber-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">{t('settings.developerMode')}</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settings.developerModeDescription')}
                </p>
                <p className="mt-2 text-[11px] leading-5 text-slate-500">
                  {t('settings.developerModeHint')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                const nextValue = !developerModeEnabled;
                void setDeveloperModeEnabled(nextValue);
              }}
              className={`mt-5 w-full rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                developerModeEnabled
                  ? 'border-amber-500/30 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30'
                  : 'border-slate-600/40 bg-slate-700/50 text-slate-100 hover:bg-slate-700/70'
              }`}
            >
              {developerModeEnabled ? t('common.action.disable') : t('common.action.enable')}{' '}
              {t('settings.developerMode')}
            </button>
          </div>
        );
      case 'developer-demo-computer':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10">
                <AlertOctagon size={18} className="text-amber-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">Demo Computer</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  Mark this machine as a shared demo computer so remote workspace links show a
                  monitoring disclaimer.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                const nextValue = !isDemoComputer;
                void setIsDemoComputer(nextValue);
              }}
              className={`mt-5 w-full rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                isDemoComputer
                  ? 'border-amber-500/30 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30'
                  : 'border-slate-600/40 bg-slate-700/50 text-slate-100 hover:bg-slate-700/70'
              }`}
            >
              {isDemoComputer ? t('common.action.disable') : t('common.action.enable')} Demo
              Computer
            </button>
          </div>
        );
      case 'developer-demo-mode':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10">
                <Eye size={18} className="text-amber-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">Demo Mode</p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  Hide the Dock icon and all Aglit windows on this Mac until Escape is pressed 10
                  times.
                </p>
                <p className="mt-2 text-[11px] leading-5 text-slate-500">
                  This only applies while Developer Mode is enabled.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                const nextValue = !demoModeEnabled;
                void setDemoModeEnabled(nextValue);
              }}
              className={`mt-5 w-full rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                demoModeEnabled
                  ? 'border-amber-500/30 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30'
                  : 'border-slate-600/40 bg-slate-700/50 text-slate-100 hover:bg-slate-700/70'
              }`}
            >
              {demoModeEnabled ? t('common.action.disable') : t('common.action.enable')} Demo Mode
            </button>
          </div>
        );
      case 'developer-stt-debugging':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-500/10">
                <FlaskConical size={18} className="text-amber-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">
                  {t('settingsDialog.sttDebugging')}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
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
              className="mt-5 w-full rounded-lg border border-slate-600/40 bg-slate-700/50 px-3 py-2 text-sm font-medium text-slate-100 transition-colors hover:bg-slate-700/70"
            >
              {t('settingsDialog.openReviewWindow')}
            </button>
          </div>
        );
      case 'developer-diarization':
        return (
          <div className={settingsWarningCardClassName}>
            <div className="flex items-start justify-between gap-3">
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-medium text-amber-100">
                    {t('settingsDialog.diarization')}
                  </p>
                  <span className="rounded-full border border-amber-400/50 bg-amber-400/10 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-amber-200">
                    {t('settingsDialog.experimental')}
                  </span>
                </div>
                <p className="mt-2 text-[11px] leading-5 text-amber-200/80">
                  {t('settingsDialog.diarizationDescription')}
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  setInteractiveLearningDiarizationEnabled(!interactiveLearningDiarizationEnabled)
                }
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition ${
                  interactiveLearningDiarizationEnabled ? 'bg-amber-500' : 'bg-slate-600/50'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                    interactiveLearningDiarizationEnabled ? 'translate-x-4' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
          </div>
        );
      case 'developer-hidden-chats':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-500/10">
                <Bot size={18} className="text-slate-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">
                  {t('settingsDialog.hiddenChats')}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settingsDialog.hiddenChatsDescription')}
                </p>
              </div>
            </div>
            <div className="mt-5 flex items-center justify-between">
              <span className="text-xs text-slate-400">{t('settingsDialog.showHiddenChats')}</span>
              <button
                type="button"
                onClick={() => setShowHiddenChats(!showHiddenChats)}
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition ${
                  showHiddenChats ? 'bg-slate-500' : 'bg-slate-600/50'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                    showHiddenChats ? 'translate-x-4' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
          </div>
        );
      case 'developer-extension-setup':
        return (
          <div className={settingsCardClassName}>
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-500/10">
                <Eye size={18} className="text-slate-300" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-100">
                  {t('settingsDialog.enterpriseExtensionSetup')}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-slate-400">
                  {t('settingsDialog.enterpriseExtensionSetupDescription')}
                </p>
              </div>
            </div>
            <p className="mt-5 text-[11px] leading-5 text-slate-400">
              {t('settingsDialog.enterpriseExtensionSetupHint')}
            </p>
            <button
              type="button"
              onClick={openUnifiedSetup}
              className="mt-5 w-full rounded-lg border border-slate-600/40 bg-slate-700/50 px-3 py-2 text-sm font-medium text-slate-100 transition-colors hover:bg-slate-700/70"
            >
              {t('settingsDialog.openAppSetup')}
            </button>
          </div>
        );
      default:
        return null;
    }
  };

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
        className="!max-w-[700px]"
      >
        <AnchoredDialog
          isOpen={isOpen}
          onClose={onClose}
          title=""
          widthClassName="w-full"
          bodyClassName="p-0"
          hideHeader
          className="border-neutral-200 bg-white shadow-[0_24px_80px_-38px_rgba(15,23,42,0.32)]"
        >
          <SettingsSectionShell
            sectionLabel={selectedSettingsTabMeta.label}
            activeItemId={selectedSettingsSectionMeta?.id || ''}
            items={settingsSectionItems}
            onItemSelect={setActiveSettingsSectionId}
            onClose={onClose}
            desktopSidebarColumnsClassName={
              settingsTab === 'system'
                ? 'md:grid-cols-[320px,minmax(0,1fr)]'
                : 'md:grid-cols-[300px,minmax(0,1fr)]'
            }
          >
            {renderActiveSettingsContent()}
          </SettingsSectionShell>
        </AnchoredDialog>
      </Dialog>
      <SettingsLoginDialog
        isOpen={isLoginDialogOpen}
        onClose={() => setIsLoginDialogOpen(false)}
        isSigningIn={isSigningIn}
        onGoogleSignIn={handleGoogleSignIn}
        onXSignIn={handleXSignIn}
        onFacebookSignIn={handleFacebookSignIn}
        onAppleSignIn={handleAppleSignIn}
        onMicrosoftSignIn={handleMicrosoftSignIn}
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
                type="button"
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
              type="button"
              onClick={handleCopySubmitApiSnippet}
              className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-700/50 hover:bg-slate-700/70 border border-slate-600/40 rounded-lg transition-colors"
            >
              {t('settingsDialog.copySubmitApi')}
            </button>
            {canAccessGetBugsApi && (
              <button
                type="button"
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
