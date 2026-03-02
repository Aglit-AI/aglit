import { ROOT_AGENT_ID } from '@/components/chat/dialog/types';
import { useTypedTranslation } from '@/i18n';

import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { AgentExamplePhrase, Provider, SessionConversation } from '@aglit-ai/types';
import { normalizeExamplePhrase } from '@aglit-ai/types';
import {
  Copy,
  Earth as Globe,
  History,
  Info,
  RotateCcw,
  Settings,
  Shield,
  Sparkles,
  Trash2,
} from 'lucide-react';

import { Dialog } from '../../components/Dialog';
import { DocsButton } from '../../components/DocsButton';
import { GradientButton } from '../../components/GradientButton';
import { isScopeBadgeLabel, makeScopeBadge } from '../../components/ScopeBadge';
import { Step, Stepper } from '../../components/Stepper';
import { ChatDialog } from '../../components/chat/dialog/ChatDialog';
import { DocsExamples } from '../../components/docs/DocsExamples';
import {
  ActionConfig,
  BaseListItem,
  DetailView,
  FilterPill,
  type FooterAction,
  SearchList,
  SearchListLayout,
  TabConfig,
} from '../../components/layouts';
import { p1_profileTools } from '../../generated/tool-client';
import { useToast } from '../../hooks/useToast';
import { isDeferredToolExecutionResult } from '../../hooks/useToolsAPI';
import { useProfileNavigationStore } from '../../stores/profileNavigationStore';
import { createBuildAction } from '../../utils/buildAction';
import { fetchProviderSettings } from '../../utils/providerSettings';
import { ROOT_AGENT_CONTEXT_IDS, resolveRootAgentContext } from '../../utils/rootAgentContext';
import { requireTouchId, shouldRequireTouchId } from '../../utils/touchId';
import { ProfileInfoTab } from './components/tabs/ProfileInfoTab';
import { SecuritySettingsTab } from './components/tabs/SecuritySettingsTab';
import { SessionHistoryTab } from './components/tabs/SessionHistoryTab';

// Browser security settings interface
interface BrowserSecuritySettings {
  allowedOrigins?: string[];
  blockedOrigins?: string[];
  workingDirectory?: string | null;
}

// Browser Profile interface extending BaseListItem
interface BrowserProfile extends BaseListItem {
  isDefault?: boolean;
  categories?: string[];
  settings?: {
    securitySettings?: BrowserSecuritySettings;
    metadata?: Record<string, any>;
    sessionOptions?: {};
    [key: string]: any;
  };
  usageStats?: {
    totalSessions?: number;
    completedSessions?: number;
    activeSessions?: number;
    lastSessionStartedAt?: string;
    lastSessionEndedAt?: string;
  };
}

type BrowserCreationStep = 'details' | 'security' | 'build';

interface BrowserCreationDraft {
  name: string;
  description: string;
  categories: string;
  allowedOrigins: string;
  blockedOrigins: string;
  dataSharing: 'shared' | 'isolated';
  additionalNotes: string;
}

const isDefaultProfile = (profile: BrowserProfile) => profile.isDefault === true;

const deriveCategories = (profile: BrowserProfile): string[] => {
  const explicitCategories = Array.isArray(profile.categories)
    ? profile.categories.filter(Boolean)
    : [];
  if (explicitCategories.length) {
    return explicitCategories;
  }

  const metadataCategories = Array.isArray(profile.settings?.metadata?.categories)
    ? profile.settings!.metadata!.categories.filter(Boolean)
    : [];
  if (metadataCategories.length) {
    return metadataCategories;
  }

  const tagCategories = Array.isArray(profile.tags)
    ? profile.tags
        .map(tag => tag.name)
        .filter((label): label is string => Boolean(label) && !isScopeBadgeLabel(label))
    : [];

  return tagCategories;
};

const createTagFromLabel = (label: string, index: number) => {
  const trimmed = label.trim();
  const slug = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '');

  return {
    id: slug ? `tag-${slug}` : `tag-${index}`,
    name: trimmed,
  };
};

const hasImportedPrefix = (value: string | undefined): boolean =>
  /^\[imported\]\s*/i.test((value || '').trim());

const stripImportedPrefix = (value: string | undefined): string => {
  const normalized = (value || '').trim();
  if (!normalized) {
    return '';
  }
  return normalized.replace(/^\[imported\]\s*/i, '').trim();
};

const resolveManagedProfileBadges = (profile: BrowserProfile): string[] => {
  const managedSource =
    profile.settings?.metadata?.managedSource &&
    typeof profile.settings.metadata.managedSource === 'object'
      ? (profile.settings.metadata.managedSource as Record<string, unknown>)
      : null;
  const sourceUrl =
    (typeof profile.settings?.metadata?.sourceUrl === 'string'
      ? profile.settings.metadata.sourceUrl
      : '') ||
    (typeof (profile as any)?.importSource?.sourceUrl === 'string'
      ? (profile as any).importSource.sourceUrl
      : '');

  const read = (key: string): string | undefined => {
    const direct = managedSource?.[key];
    if (typeof direct === 'string' && direct.trim().length > 0) {
      return direct.trim();
    }
    if (!sourceUrl) {
      return undefined;
    }
    try {
      const value = new URL(sourceUrl).searchParams.get(key)?.trim();
      return value || undefined;
    } catch {
      const queryIndex = sourceUrl.indexOf('?');
      if (queryIndex < 0) {
        return undefined;
      }
      const value = new URLSearchParams(sourceUrl.slice(queryIndex + 1)).get(key)?.trim();
      return value || undefined;
    }
  };

  const company = read('companyName') || read('companyId');
  const org = read('organizationName') || read('organizationId');
  const team = read('teamName') || read('teamId');

  const badges: string[] = [];
  if (company) badges.push(makeScopeBadge('company', company));
  if (org) badges.push(makeScopeBadge('org', org));
  if (team) badges.push(makeScopeBadge('team', team));
  return badges.filter(Boolean);
};

const normalizeProfile = (profile: BrowserProfile): BrowserProfile => {
  const categories = deriveCategories(profile);
  const rawTags = Array.isArray(profile.tags) ? profile.tags : [];
  const normalizedTags =
    rawTags.length > 0
      ? rawTags
          .map((tag, index) => {
            if (typeof tag === 'string') {
              return createTagFromLabel(tag, index);
            }
            if (!tag?.name) {
              return null;
            }
            return {
              id: tag.id || createTagFromLabel(tag.name, index).id,
              name: tag.name,
              color: tag.color,
            };
          })
          .filter((tag): tag is { id: string; name: string; color?: string } => Boolean(tag))
      : categories.map((category, index) => createTagFromLabel(category, index));
  const managedBadges = resolveManagedProfileBadges(profile).map((badge, index) =>
    createTagFromLabel(badge, index)
  );

  const normalizedSettings = {
    ...(profile.settings || {}),
    sessionOptions: {
      ...(profile.settings?.sessionOptions || {}),
    },
  };

  return {
    ...profile,
    name: stripImportedPrefix(profile.name) || profile.name,
    settings: normalizedSettings,
    categories,
    tags: [
      ...managedBadges,
      ...normalizedTags.filter(
        tag => !managedBadges.some(managedTag => managedTag.name === tag.name)
      ),
    ],
  };
};

const getPrimaryCategory = (profile: BrowserProfile): string =>
  profile.categories?.[0] || 'Uncategorized';

const normalizeAllowedOriginToLaunchUrl = (originPattern: string): string | null => {
  const trimmed = originPattern.trim();
  if (!trimmed) {
    return null;
  }

  if (
    trimmed.includes('localhost') ||
    trimmed.includes('127.0.0.1') ||
    trimmed.includes('*.local')
  ) {
    if (trimmed.startsWith('https://')) {
      return 'https://localhost';
    }
    return 'http://localhost';
  }

  const normalized = trimmed
    .replace(/\*+$/g, '')
    .replace(/\/\*+$/g, '')
    .replace(/:\*+$/g, '')
    .trim();

  if (!normalized.startsWith('http://') && !normalized.startsWith('https://')) {
    return null;
  }

  if (normalized.includes('*')) {
    return null;
  }

  return normalized || null;
};

const resolveLaunchUrlForProfile = (profile: BrowserProfile, localhostPort = '49117'): string => {
  const allowedOrigins = profile.settings?.securitySettings?.allowedOrigins;
  if (Array.isArray(allowedOrigins) && allowedOrigins.length > 0) {
    for (const origin of allowedOrigins) {
      const candidate = normalizeAllowedOriginToLaunchUrl(origin);
      if (candidate) {
        if (
          candidate === 'http://localhost' ||
          candidate === 'https://localhost' ||
          candidate === 'http://127.0.0.1' ||
          candidate === 'https://127.0.0.1'
        ) {
          return `http://127.0.0.1:${localhostPort}`;
        }
        return candidate;
      }
    }
    // If all allowed origins are wildcard-only patterns, stay inside local sandbox semantics.
    return `http://127.0.0.1:${localhostPort}`;
  }
  return 'https://google.com';
};

const ProfileInfoTabContent = ({
  item,
  onUpdateProfile,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled,
}: {
  item: BrowserProfile;
  onUpdateProfile?: (
    profileId: string,
    details: { name: string; description: string; categories: string[] }
  ) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
  resetSignal?: number;
  saveSignal?: number;
  disabled?: boolean;
}) => (
  <ProfileInfoTab
    item={item}
    onUpdateProfile={onUpdateProfile}
    onDirtyChange={onDirtyChange}
    onSavingChange={onSavingChange}
    resetSignal={resetSignal}
    saveSignal={saveSignal}
    disabled={disabled}
  />
);

const SecuritySettingsTabContent = ({
  item,
  onUpdate,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled,
}: {
  item: BrowserProfile;
  onUpdate?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
  resetSignal?: number;
  saveSignal?: number;
  disabled?: boolean;
}) => (
  <SecuritySettingsTab
    item={item}
    onUpdate={onUpdate}
    onDirtyChange={onDirtyChange}
    onSavingChange={onSavingChange}
    resetSignal={resetSignal}
    saveSignal={saveSignal}
    disabled={disabled}
  />
);

const SessionHistoryTabContent = ({
  item,
  onProfileStateChange,
}: {
  item: BrowserProfile;
  onProfileStateChange?: () => void | Promise<void>;
}) => <SessionHistoryTab item={item as any} onProfileStateChange={onProfileStateChange} />;

export function BrowserPage() {
  const { t } = useTypedTranslation();
  const toast = useToast();
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [launchingProfiles, setLaunchingProfiles] = useState<Set<string>>(new Set());
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [isClosingAllBrowsers, setIsClosingAllBrowsers] = useState(false);
  const [profileInfoDirty, setProfileInfoDirty] = useState(false);
  const [securityDirty, setSecurityDirty] = useState(false);
  const [profileInfoSaving, setProfileInfoSaving] = useState(false);
  const [securitySaving, setSecuritySaving] = useState(false);
  const [profileSaveSignal, setProfileSaveSignal] = useState(0);
  const [securitySaveSignal, setSecuritySaveSignal] = useState(0);
  const [resetSignal, setResetSignal] = useState(0);
  const [cloneProfileLoading, setCloneProfileLoading] = useState(false);
  const [isCreationFlowOpen, setIsCreationFlowOpen] = useState(false);
  const [creationStep, setCreationStep] = useState<BrowserCreationStep>('details');
  const [creationDetails, setCreationDetails] = useState<BrowserCreationDraft>({
    name: '',
    description: '',
    categories: '',
    allowedOrigins: '',
    blockedOrigins: '',
    dataSharing: 'shared',
    additionalNotes: '',
  });
  const pendingProfileNavigation = useProfileNavigationStore(state => state.pendingRequest);
  const consumeProfileNavigation = useProfileNavigationStore(state => state.consumeNavigation);
  const [showEnhanceChatDialog, setShowEnhanceChatDialog] = useState(false);
  const [_enhanceProvider, setEnhanceProvider] = useState<Provider>('claude');
  const [_enhanceSessionModel, setEnhanceSessionModel] = useState<string | undefined>(undefined);
  const [enhanceSessionInitialMessage, setEnhanceSessionInitialMessage] = useState('');
  const [enhanceSessionInitialSession, setEnhanceSessionInitialSession] =
    useState<SessionConversation | null>(null);
  const [enhanceSessionAutoLaunch, setEnhanceSessionAutoLaunch] = useState(false);
  const [enhanceSessionContext, setEnhanceSessionContext] = useState<string | null>(null);
  const [enhanceExampleTagFilter, setEnhanceExampleTagFilter] = useState<string | string[] | null>(
    null
  );
  const preferredProviderRef = useRef<Provider>('claude');
  const preferredModelRef = useRef<string | undefined>(undefined);
  const [showBrowserDocs, setShowBrowserDocs] = useState(false);
  const [browserDocsTab, setBrowserDocsTab] = useState<'overview' | 'apis'>('overview');
  const serverPortHint = useMemo(() => {
    if (typeof window !== 'undefined' && typeof (window as any) === 'object') {
      const fromWindow = (window as any).AGLIT_SERVER_PORT;
      if (typeof fromWindow === 'string' && fromWindow.trim().length > 0) {
        return fromWindow.trim();
      }
      if (typeof fromWindow === 'number') {
        return String(fromWindow);
      }
    }
    if (typeof process !== 'undefined' && process?.env) {
      const envPort =
        (typeof process.env.SERVER_PORT === 'string' && process.env.SERVER_PORT.trim()) ||
        (typeof process.env.PORT === 'string' && process.env.PORT.trim());
      if (envPort) {
        return envPort;
      }
    }
    return '49117';
  }, []);
  const browserApiBaseUrl = useMemo(() => `http://localhost:${serverPortHint}`, [serverPortHint]);
  const browserDocTabs = useMemo<Array<{ id: typeof browserDocsTab; label: string }>>(
    () => [
      { id: 'overview', label: t('profiles.browser.usageOverview') },
      { id: 'apis', label: 'APIs' },
    ],
    [t]
  );
  const browserProfileOperationIds = useMemo(
    () => ['createBrowserProfile', 'getBrowserProfile', 'updateBrowserProfile'],
    []
  );

  const creationSteps = useMemo<Step[]>(
    () => [
      {
        key: 'details',
        label: t('profiles.browser.details'),
        description: t('profiles.browser.explainProfile'),
      },
      {
        key: 'security',
        label: t('common.nav.security'),
        description: t('profiles.browser.sandboxControls'),
      },
      {
        key: 'build',
        label: t('common.action.confirm'),
        description: t('profiles.browser.usageOverview'),
      },
    ],
    [t]
  );

  const creationStepOrder = useMemo(
    () => creationSteps.map(step => step.key as BrowserCreationStep),
    [creationSteps]
  );

  const creationCurrentIndex = useMemo(
    () => creationStepOrder.findIndex(step => step === creationStep),
    [creationStep, creationStepOrder]
  );

  const isOnFinalCreationStep = creationCurrentIndex === creationStepOrder.length - 1;

  const updateCreationDetails = useCallback(
    <K extends keyof BrowserCreationDraft>(key: K, value: BrowserCreationDraft[K]) => {
      setCreationDetails(prev => ({
        ...prev,
        [key]: value,
      }));
    },
    []
  );
  const handleOpenBrowserDocs = useCallback(() => {
    setShowBrowserDocs(true);
  }, []);
  const handleCloseBrowserDocs = useCallback(() => {
    setShowBrowserDocs(false);
  }, []);

  const closeCreationFlow = useCallback(() => {
    setIsCreationFlowOpen(false);
    setCreationStep('details');
    setCreationSaving(false);
  }, []);

  const fetchPreferredProvider = useCallback(async (): Promise<{
    provider: Provider;
    model?: string;
  }> => {
    try {
      const { chatProvider: provider, chatModel: model } = await fetchProviderSettings();

      if (preferredProviderRef.current !== provider) {
        preferredProviderRef.current = provider;
        setEnhanceProvider(provider);
      }

      const safeModel = model ?? undefined;
      if (preferredModelRef.current !== safeModel) {
        preferredModelRef.current = safeModel;
        setEnhanceSessionModel(safeModel);
      }

      return { provider, model: safeModel };
    } catch (error) {
      console.error('❌ [BrowserPage] Failed to resolve preferred provider:', error);
      return {
        provider: preferredProviderRef.current,
        model: preferredModelRef.current,
      };
    }
  }, []);

  useEffect(() => {
    void fetchPreferredProvider();
  }, [fetchPreferredProvider]);

  const handleCreationBack = useCallback(() => {
    if (creationCurrentIndex <= 0) {
      return;
    }
    const previousKey = creationStepOrder[creationCurrentIndex - 1];
    setCreationStep(previousKey);
  }, [creationCurrentIndex, creationStepOrder]);

  const handleCreationNext = useCallback(() => {
    if (creationCurrentIndex >= creationStepOrder.length - 1) {
      return;
    }
    const nextKey = creationStepOrder[creationCurrentIndex + 1];
    setCreationStep(nextKey);
  }, [creationCurrentIndex, creationStepOrder]);

  const canProceed = useMemo(() => {
    if (creationStep === 'details') {
      return (
        creationDetails.name.trim().length > 0 && creationDetails.description.trim().length > 0
      );
    }
    return true;
  }, [creationDetails.description, creationDetails.name, creationStep]);

  const parseList = useCallback((value: string) => {
    return value
      .split(/[\n,]+/)
      .map(entry => entry.trim())
      .filter(Boolean);
  }, []);

  const creationSummaryPayload = useMemo(() => {
    const allowedOrigins = parseList(creationDetails.allowedOrigins);
    const blockedOrigins = parseList(creationDetails.blockedOrigins);
    const categories = parseList(creationDetails.categories);

    return {
      name: creationDetails.name.trim() || 'Browser Profile',
      description: creationDetails.description.trim(),
      categories,
      allowedOrigins,
      blockedOrigins,
      shareSessionDataAcrossAgents: creationDetails.dataSharing === 'shared',
      additionalNotes: creationDetails.additionalNotes.trim(),
    };
  }, [creationDetails, parseList]);

  const [creationSaving, setCreationSaving] = useState(false);

  const creationSummaryJson = useMemo(
    () =>
      JSON.stringify(
        {
          name: creationSummaryPayload.name,
          description: creationSummaryPayload.description,
          categories: creationSummaryPayload.categories,
          allowedOrigins: creationSummaryPayload.allowedOrigins,
          blockedOrigins: creationSummaryPayload.blockedOrigins,
          shareSessionDataAcrossAgents: creationSummaryPayload.shareSessionDataAcrossAgents,
          additionalNotes: creationSummaryPayload.additionalNotes,
        },
        null,
        2
      ),
    [creationSummaryPayload]
  );

  const renderCreationStepContent = () => {
    if (creationStep === 'details') {
      return (
        <div className="space-y-4">
          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              {t('agents.name')}
            </label>
            <input
              type="text"
              value={creationDetails.name}
              onChange={(event: ChangeEvent<HTMLInputElement>) =>
                updateCreationDetails('name', event.target.value)
              }
              placeholder={t('profiles.browser.newProfile')}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              {t('agents.description')}
            </label>
            <textarea
              value={creationDetails.description}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('description', event.target.value)
              }
              rows={4}
              placeholder={t('profiles.browser.explainProfile')}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              {t('tools.categories')}
            </label>
            <input
              type="text"
              value={creationDetails.categories}
              onChange={(event: ChangeEvent<HTMLInputElement>) =>
                updateCreationDetails('categories', event.target.value)
              }
              placeholder={t('profiles.browser.categoriesPlaceholder')}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400"
            />
            <p className="text-xs text-neutral-500">
              {t('profiles.browser.categoriesPlaceholder')}
            </p>
          </div>
        </div>
      );
    }

    if (creationStep === 'security') {
      return (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-2 lg:col-span-1">
            <label className="block text-sm font-semibold text-neutral-100">
              {t('profiles.status.allowedOrigins')}
            </label>
            <textarea
              value={creationDetails.allowedOrigins}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('allowedOrigins', event.target.value)
              }
              rows={5}
              placeholder={'*.company.com\naccounts.google.com'}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
            />
            <p className="text-xs text-neutral-500">{t('profiles.status.allowedOriginsHelp')}</p>
          </div>

          <div className="space-y-2 lg:col-span-1">
            <label className="block text-sm font-semibold text-neutral-100">
              {t('profiles.status.blockedOrigins')}
            </label>
            <textarea
              value={creationDetails.blockedOrigins}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('blockedOrigins', event.target.value)
              }
              rows={5}
              placeholder={'facebook.com\n*.games'}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-rose-400 focus:outline-none focus:ring-1 focus:ring-rose-400"
            />
            <p className="text-xs text-neutral-500">{t('profiles.status.blockedOriginsHelp')}</p>
          </div>

          <div className="lg:col-span-2 space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              {t('profiles.status.sessionDataPolicy')}
            </label>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => updateCreationDetails('dataSharing', 'shared')}
                className={`rounded-xl border px-3 py-2 text-sm transition-all ${
                  creationDetails.dataSharing === 'shared'
                    ? 'border-sky-400 bg-sky-500/20 text-sky-100'
                    : 'border-white/10 bg-white/5 text-neutral-200 hover:border-sky-300/60 hover:text-sky-100'
                }`}
              >
                {t('profiles.status.sharedWorkspaceData')}
              </button>
              <button
                type="button"
                onClick={() => updateCreationDetails('dataSharing', 'isolated')}
                className={`rounded-xl border px-3 py-2 text-sm transition-all ${
                  creationDetails.dataSharing === 'isolated'
                    ? 'border-amber-400 bg-amber-500/20 text-amber-100'
                    : 'border-white/10 bg-white/5 text-neutral-200 hover:border-amber-300/60 hover:text-amber-100'
                }`}
              >
                {t('profiles.status.isolatedSessionData')}
              </button>
            </div>
            <p className="text-xs text-neutral-500">{t('profiles.status.sessionDataPolicyHelp')}</p>
          </div>

          <div className="lg:col-span-2 space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              {t('profiles.status.additionalNotes')}
            </label>
            <textarea
              value={creationDetails.additionalNotes}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('additionalNotes', event.target.value)
              }
              rows={4}
              placeholder={t('profiles.container.secretsHandling')}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-indigo-400 focus:outline-none focus:ring-1 focus:ring-indigo-400"
            />
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-white/10 bg-white/[0.05] p-4 text-sm text-neutral-200">
          {t('profiles.status.reviewConfiguration')}
        </div>
        <pre className="max-h-64 overflow-auto rounded-xl border border-white/10 bg-slate-950/70 p-4 text-xs text-sky-100">
          {creationSummaryJson}
        </pre>
        <div className="rounded-xl border border-white/10 bg-white/[0.05] p-4 text-xs text-neutral-400">
          {t('profiles.status.profileWillBeCreated')}
        </div>
      </div>
    );
  };

  const loadProfiles = useCallback(async () => {
    try {
      setLoading(true);
      const result = await p1_profileTools.profile(
        { profile: 'browser', action: 'list' },
        'Loading browser profiles'
      );

      if (!result.success || !result.data) {
        console.error('Failed to load browser profiles:', result.error);
        setProfiles([]);
        return;
      }

      const data = result.data as { profiles?: BrowserProfile[] };
      const profileList = (data.profiles ?? []).map(normalizeProfile);
      const managedNames = new Set(
        profileList
          .filter(profile => resolveManagedProfileBadges(profile).length > 0)
          .map(profile => stripImportedPrefix(profile.name).toLowerCase())
      );
      const dedupedProfiles = profileList.filter(profile => {
        const normalizedName = stripImportedPrefix(profile.name).toLowerCase();
        const isManaged = resolveManagedProfileBadges(profile).length > 0;
        const isLegacy = hasImportedPrefix(profile.name) && !isManaged;
        return !(isLegacy && managedNames.has(normalizedName));
      });
      // Sort profiles by name alphabetically
      dedupedProfiles.sort((a: BrowserProfile, b: BrowserProfile) => a.name.localeCompare(b.name));
      setProfiles(dedupedProfiles);

      // Only clear selection if currently selected profile no longer exists
      setSelectedProfileId(prev => {
        if (prev && dedupedProfiles.some((profile: BrowserProfile) => profile.id === prev)) {
          return prev;
        }
        return null;
      });
    } catch (error) {
      console.error('Failed to load browser profiles:', error);
      // Fallback to empty list on error
      setProfiles([]);
    } finally {
      setLoading(false);
    }
  }, [setLoading, setProfiles, setSelectedProfileId]);

  const createProfileFromDraft = useCallback(async () => {
    const payload = creationSummaryPayload;

    const securitySettings: Record<string, unknown> = {};
    if (payload.allowedOrigins.length > 0) {
      securitySettings.allowedOrigins = payload.allowedOrigins;
    }
    if (payload.blockedOrigins.length > 0) {
      securitySettings.blockedOrigins = payload.blockedOrigins;
    }

    const settings: Record<string, unknown> = {
      sessionOptions: {},
    };
    if (Object.keys(securitySettings).length > 0) {
      settings.securitySettings = securitySettings;
    }
    if (payload.categories.length > 0) {
      settings.metadata = { categories: payload.categories };
    }

    if (shouldRequireTouchId()) {
      const auth = await requireTouchId('Create browser profile');
      if (!auth.success) {
        throw new Error(t('common.error.touchIdRequired'));
      }
    }

    const result = await p1_profileTools.profile(
      {
        profile: 'browser',
        action: 'create' as const,
        args: {
          name: payload.name,
          description: payload.description,
          settings: Object.keys(settings).length > 0 ? settings : undefined,
          securitySettings: Object.keys(securitySettings).length > 0 ? securitySettings : undefined,
        },
      },
      'Creating browser profile from wizard'
    );

    if (!result.success || !result.data) {
      throw new Error(result.error || 'Failed to create browser profile');
    }

    const data = result.data as { profile?: BrowserProfile };
    const createdProfile = data.profile ? normalizeProfile(data.profile) : null;

    if (createdProfile) {
      setProfiles(prev => {
        const next = [...prev, createdProfile].sort((a, b) => a.name.localeCompare(b.name));
        return next;
      });
      setSelectedProfileId(createdProfile.id);
      toast.success(t('profiles.status.profileCreated'));
    } else {
      await loadProfiles();
    }
  }, [creationSummaryPayload, loadProfiles, setProfiles, setSelectedProfileId, t, toast]);

  const handleQuickCreateBrowserProfile = useCallback(async () => {
    const baseName = t('profiles.browser.newProfile');
    const existingNames = new Set(profiles.map(profile => profile.name));
    let candidateName = baseName;
    let suffix = 2;
    while (existingNames.has(candidateName)) {
      candidateName = `${baseName} ${suffix}`;
      suffix += 1;
    }

    try {
      if (shouldRequireTouchId()) {
        const auth = await requireTouchId('Create browser profile');
        if (!auth.success) {
          throw new Error(t('common.error.touchIdRequired'));
        }
      }
      const result = await p1_profileTools.profile(
        {
          profile: 'browser',
          action: 'create' as const,
          args: { name: candidateName, description: '' },
        },
        'Quick creating browser profile'
      );

      if (!result.success || !result.data) {
        throw new Error(result.error || t('profiles.status.failedToCreateProfile'));
      }

      const data = result.data as { profile?: BrowserProfile };
      const createdProfile = data.profile ? normalizeProfile(data.profile) : null;

      if (createdProfile) {
        setProfiles(prev => {
          const next = [...prev, createdProfile].sort((a, b) => a.name.localeCompare(b.name));
          return next;
        });
        setSelectedProfileId(createdProfile.id);
        toast.success(t('profiles.status.profileCreated'));
      } else {
        await loadProfiles();
      }
    } catch (error) {
      console.error('Failed to create browser profile:', error);
      toast.error(t('profiles.status.failedToCreateProfile'));
    }
  }, [loadProfiles, profiles, setProfiles, setSelectedProfileId, t, toast]);

  // Load profiles on component mount
  useEffect(() => {
    loadProfiles();
  }, [loadProfiles]);

  useEffect(() => {
    if (loading) {
      return;
    }
    const request = pendingProfileNavigation;
    if (!request || request.type !== 'browser') {
      return;
    }

    setSelectedProfileId(request.profileId);
    consumeProfileNavigation();
  }, [consumeProfileNavigation, loading, pendingProfileNavigation, profiles]);

  // Get selected profile
  const selectedProfile = profiles.find(profile => profile.id === selectedProfileId) || null;
  const isSelectedProfileDefault = selectedProfile ? isDefaultProfile(selectedProfile) : false;
  const isSelectedProfileManaged = selectedProfile
    ? resolveManagedProfileBadges(selectedProfile).length > 0
    : false;

  const browserSessionContext = useMemo(() => {
    if (!selectedProfile) {
      return null;
    }

    try {
      const contextPayload = {
        profile: {
          id: selectedProfile.id,
          name: selectedProfile.name,
          description: selectedProfile.description,
          categories: selectedProfile.categories,
          isDefault: Boolean(selectedProfile.isDefault),
        },
        settings: selectedProfile.settings ?? {},
        usageStats: selectedProfile.usageStats ?? null,
      };

      return [
        'Session context: this is the current browser profile configuration the user is editing. Use it as the reference when proposing changes.',
        JSON.stringify(contextPayload, null, 2),
      ].join('\n\n');
    } catch {
      return null;
    }
  }, [selectedProfile]);

  // Filtering logic
  const filteredProfiles = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      return profiles;
    }

    return profiles.filter(profile => {
      const searchableText = [profile.name, profile.description, ...(profile.categories || [])]
        .join(' ')
        .toLowerCase();

      return searchableText.includes(query);
    });
  }, [profiles, searchQuery]);

  const filters: FilterPill[] = [
    { id: 'all', label: t('common.filter.all'), count: filteredProfiles.length },
  ];

  const profileSections = useMemo(
    () =>
      Array.from(
        filteredProfiles.reduce((map, profile) => {
          const label = getPrimaryCategory(profile);
          const key = label.toLowerCase();
          if (!map.has(key)) {
            map.set(key, { id: key, label, items: [] as BrowserProfile[] });
          }
          map.get(key)!.items.push(profile);
          return map;
        }, new Map<string, { id: string; label: string; items: BrowserProfile[] }>())
      )
        .map(([, section]) => ({
          ...section,
          items: section.items.sort((a, b) => a.name.localeCompare(b.name)),
        }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [filteredProfiles]
  );

  const handleProfileDetailsUpdate = useCallback(
    async (
      profileId: string,
      details: { name: string; description: string; categories: string[] }
    ) => {
      const trimmedName = details.name.trim();
      if (!trimmedName) {
        return;
      }

      const trimmedDescription = details.description.trim();
      const existingProfile = profiles.find(profile => profile.id === profileId);
      const existingMetadata = existingProfile?.settings?.metadata ?? {};
      const nextMetadata = {
        ...existingMetadata,
        categories: details.categories,
      };

      try {
        if (shouldRequireTouchId()) {
          const auth = await requireTouchId('Save browser profile');
          if (!auth.success) {
            throw new Error(t('common.error.touchIdRequired'));
          }
        }
        const result = await p1_profileTools.profile(
          {
            profile: 'browser',
            action: 'update' as const,
            args: {
              profileId,
              name: trimmedName,
              description: trimmedDescription,
              settings: { metadata: nextMetadata },
            },
          },
          'Updating browser profile details'
        );

        if (!result.success || !result.data) {
          throw new Error(result.error || 'Failed to update browser profile');
        }

        const data = result.data as { profile?: BrowserProfile };
        if (data.profile) {
          setProfiles(prev =>
            prev
              .map(profile =>
                profile.id === profileId ? normalizeProfile(data.profile!) : profile
              )
              .sort((a, b) => a.name.localeCompare(b.name))
          );
        }
      } catch (error) {
        console.error('Failed to update browser profile details:', error);
        throw error;
      }
    },
    [profiles, setProfiles, t]
  );

  const handleProfileInfoDirtyChange = useCallback((dirty: boolean) => {
    setProfileInfoDirty(dirty);
  }, []);

  const handleSecurityDirtyChange = useCallback((dirty: boolean) => {
    setSecurityDirty(dirty);
  }, []);

  const handleProfileInfoSavingChange = useCallback((saving: boolean) => {
    setProfileInfoSaving(saving);
  }, []);

  const handleSecuritySavingChange = useCallback((saving: boolean) => {
    setSecuritySaving(saving);
  }, []);

  const tabs: TabConfig[] = useMemo(
    () => [
      {
        id: 'info',
        label: t('profiles.browser.details'),
        icon: <Info size={16} />,
        component: ProfileInfoTabContent,
        additionalProps: {
          onUpdateProfile: handleProfileDetailsUpdate,
          onDirtyChange: handleProfileInfoDirtyChange,
          onSavingChange: handleProfileInfoSavingChange,
          resetSignal,
          saveSignal: profileSaveSignal,
          disabled: isSelectedProfileDefault || isSelectedProfileManaged,
        },
      },
      {
        id: 'security',
        label: t('common.nav.security'),
        icon: <Shield size={16} />,
        component: SecuritySettingsTabContent,
        additionalProps: {
          onUpdate: loadProfiles,
          onDirtyChange: handleSecurityDirtyChange,
          onSavingChange: handleSecuritySavingChange,
          resetSignal,
          saveSignal: securitySaveSignal,
          disabled: isSelectedProfileDefault || isSelectedProfileManaged,
        },
      },
      {
        id: 'history',
        label: t('profiles.browser.sessionHistory'),
        icon: <History size={16} />,
        component: SessionHistoryTabContent,
        additionalProps: {
          onProfileStateChange: loadProfiles,
        },
      },
    ],
    [
      handleProfileDetailsUpdate,
      handleProfileInfoDirtyChange,
      handleProfileInfoSavingChange,
      handleSecurityDirtyChange,
      handleSecuritySavingChange,
      loadProfiles,
      resetSignal,
      profileSaveSignal,
      securitySaveSignal,
      isSelectedProfileDefault,
      isSelectedProfileManaged,
      t,
    ]
  );

  // Action handlers
  const handleLaunchProfile = async (profileId: string) => {
    setLaunchingProfiles(prev => new Set(prev).add(profileId));
    try {
      const profile = profiles.find(item => item.id === profileId);
      const launchUrl = profile
        ? resolveLaunchUrlForProfile(profile, serverPortHint)
        : 'https://google.com';

      const result = await p1_profileTools.profile(
        {
          profile: 'browser',
          action: 'launch',
          args: {
            profileId,
            url: launchUrl,
            headless: false,
          },
        },
        'User launched browser profile from UI'
      );

      if (result.success) {
        // Refresh profiles to get updated lastUsed time
        await loadProfiles();
      } else {
        if (
          result.deferred ||
          isDeferredToolExecutionResult({ error: result.error, raw: result.raw })
        ) {
          return;
        }
        const errorMessage = result.error || t('profiles.status.failedToLaunchProfile');
        console.error('Failed to launch browser profile:', errorMessage);
        toast.error(errorMessage);
      }
    } catch (error) {
      console.error('Failed to launch browser profile:', error);
      toast.error(t('profiles.status.failedToLaunchProfile'));
    } finally {
      setLaunchingProfiles(prev => {
        const newSet = new Set(prev);
        newSet.delete(profileId);
        return newSet;
      });
    }
  };

  const handleDeleteProfile = async () => {
    if (!selectedProfile) return;

    if (selectedProfile.isDefault) {
      toast.error(t('profiles.status.cannotDeleteDefaultProfile'));
      return;
    }
    if (isSelectedProfileManaged) {
      toast.error(t('profiles.status.cannotDeleteManaged'));
      return;
    }

    if (confirm(t('common.confirm.delete'))) {
      try {
        const result = await p1_profileTools.profile(
          { profile: 'browser', action: 'delete', args: { profileId: selectedProfile.id } },
          'User deleted browser profile from UI'
        );

        if (!result.success) {
          throw new Error(result.error || t('profiles.status.failedToDeleteProfile'));
        }

        // Remove from local state
        setProfiles(prev => prev.filter(p => p.id !== selectedProfile.id));

        // Clear selection
        setSelectedProfileId(null);
      } catch {
        toast.error(t('profiles.status.failedToDeleteProfile'));
      }
    }
  };

  // Actions for detail panel
  const actions: ActionConfig[] = selectedProfile
    ? [
        {
          id: 'launch',
          label: launchingProfiles.has(selectedProfile.id)
            ? t('profiles.status.launching')
            : t('common.action.launch'),
          variant: 'primary',
          icon: <Globe size={16} />,
          loading: launchingProfiles.has(selectedProfile.id),
          onClick: () => handleLaunchProfile(selectedProfile.id),
        },
        createBuildAction({
          disabled: isSelectedProfileDefault,
          onClick: () => {
            void handleEnhanceProfile();
          },
        }),
      ]
    : [];

  const hasUnsavedChanges = profileInfoDirty || securityDirty;

  useEffect(() => {
    setProfileInfoDirty(false);
    setSecurityDirty(false);
    setResetSignal(prev => prev + 1);
  }, [selectedProfile?.id]);

  const handleFooterReset = useCallback(() => {
    setResetSignal(prev => prev + 1);
    setProfileInfoDirty(false);
    setSecurityDirty(false);
  }, []);

  const handleFooterSave = useCallback(() => {
    if (
      !hasUnsavedChanges ||
      isSelectedProfileDefault ||
      isSelectedProfileManaged ||
      profileInfoSaving ||
      securitySaving
    ) {
      return;
    }
    setProfileSaveSignal(prev => prev + 1);
    setSecuritySaveSignal(prev => prev + 1);
  }, [
    hasUnsavedChanges,
    isSelectedProfileDefault,
    isSelectedProfileManaged,
    profileInfoSaving,
    securitySaving,
  ]);

  const generateProfileCloneName = useCallback(
    (baseName: string) => {
      const existing = new Set(profiles.map(profile => profile.name.trim()));
      const trimmed = baseName.trim() || 'Browser Profile';
      let candidate = `${trimmed} (Copy)`;
      let counter = 2;
      while (existing.has(candidate)) {
        candidate = `${trimmed} (Copy ${counter})`;
        counter += 1;
      }
      return candidate;
    },
    [profiles]
  );

  const handleCloneProfile = useCallback(async () => {
    if (!selectedProfile) return;
    setCloneProfileLoading(true);
    try {
      const cloneName = generateProfileCloneName(selectedProfile.name || 'Browser Profile');
      const clonedSettings = JSON.parse(JSON.stringify(selectedProfile.settings ?? {}));
      if (clonedSettings?.metadata) {
        const { managed: _managed, slug: _slug, ...restMetadata } = clonedSettings.metadata;
        clonedSettings.metadata = restMetadata;
      }

      const result = await p1_profileTools.profile(
        {
          profile: 'browser',
          action: 'create' as const,
          args: {
            name: cloneName,
            description: selectedProfile.description || '',
            settings: clonedSettings,
            cloneFrom: selectedProfile.id,
          },
        },
        'User cloned browser profile from UI'
      );

      if (!result.success || !result.data) {
        throw new Error(result.error || t('profiles.status.failedToCloneProfile'));
      }

      const data = result.data as { profile?: BrowserProfile };
      const createdProfile = data.profile ? normalizeProfile(data.profile) : null;

      if (createdProfile) {
        setProfiles(prev => {
          const next = [...prev, createdProfile].sort((a, b) => a.name.localeCompare(b.name));
          return next;
        });
        setSelectedProfileId(createdProfile.id);
        toast.success(t('profiles.status.profileCloned'));
      } else {
        await loadProfiles();
      }
    } catch (error) {
      console.error('Failed to clone browser profile:', error);
      toast.error(t('profiles.status.failedToCloneProfile'));
    } finally {
      setCloneProfileLoading(false);
    }
  }, [
    generateProfileCloneName,
    loadProfiles,
    selectedProfile,
    setProfiles,
    setSelectedProfileId,
    t,
    toast,
  ]);
  const handleCreationPrimary = useCallback(async () => {
    if (creationSaving) {
      return;
    }

    if (isOnFinalCreationStep) {
      try {
        setCreationSaving(true);
        await createProfileFromDraft();
        closeCreationFlow();
      } catch (error) {
        console.error('Failed to create browser profile from creation flow:', error);
        toast.error(t('profiles.status.failedToCreateProfile'));
      } finally {
        setCreationSaving(false);
      }
      return;
    }
    handleCreationNext();
  }, [
    closeCreationFlow,
    createProfileFromDraft,
    creationSaving,
    handleCreationNext,
    isOnFinalCreationStep,
    t,
    toast,
  ]);

  const applyBrowserContext = useCallback(() => {
    const contextPayload = resolveRootAgentContext(
      ROOT_AGENT_CONTEXT_IDS.browserProfile,
      browserSessionContext
    );
    setEnhanceSessionContext(contextPayload.sessionContext);
    setEnhanceExampleTagFilter(contextPayload.examplePhraseTagFilter ?? null);
    return contextPayload.defaultInitialMessage ?? '';
  }, [browserSessionContext]);

  const handleEnhanceProfile = useCallback(
    async (examplePhrase?: AgentExamplePhrase | string) => {
      if (!selectedProfile) {
        toast.error(t('profiles.status.selectProfileFirst'));
        return;
      }

      if (selectedProfile.isDefault) {
        toast.info(t('profiles.status.cannotEnhanceDefaultProfile'));
        return;
      }

      const normalizedPhrase =
        typeof examplePhrase === 'string'
          ? normalizeExamplePhrase(examplePhrase)
          : normalizeExamplePhrase(examplePhrase ?? null);
      const starterMessage = normalizedPhrase?.phrase ?? '';
      const autoLaunch = starterMessage.length > 0;

      try {
        const { provider, model } = await fetchPreferredProvider();
        setEnhanceProvider(provider);
        setEnhanceSessionModel(model);
      } catch (error) {
        console.error('Failed to prepare browser profile builder session:', error);
        setEnhanceProvider(preferredProviderRef.current);
        setEnhanceSessionModel(preferredModelRef.current);
        toast.error(t('profiles.status.unableToResolveProvider'));
      }

      const defaultMessage = applyBrowserContext();
      setEnhanceSessionInitialSession(null);
      setEnhanceSessionInitialMessage(starterMessage || defaultMessage);
      setEnhanceSessionAutoLaunch(autoLaunch);
      setShowEnhanceChatDialog(true);
    },
    [
      applyBrowserContext,
      fetchPreferredProvider,
      preferredModelRef,
      preferredProviderRef,
      selectedProfile,
      t,
      toast,
    ]
  );

  const handleEnhanceSessionClose = useCallback(() => {
    setShowEnhanceChatDialog(false);
    setEnhanceSessionInitialMessage('');
    setEnhanceSessionAutoLaunch(false);
    setEnhanceSessionInitialSession(null);
    setEnhanceSessionContext(null);
    setEnhanceExampleTagFilter(null);
  }, []);

  const handleEnhanceAutoLaunchComplete = useCallback(() => {
    setEnhanceSessionAutoLaunch(false);
  }, []);

  const handleCloseAllBrowsers = async () => {
    try {
      setIsClosingAllBrowsers(true);

      if (selectedProfileId) {
        // Close browser resources for the selected profile
        const result = await p1_profileTools.profile(
          {
            profile: 'browser',
            action: 'close_resources',
            args: { profileId: selectedProfileId },
          },
          'User closed browser resources from UI'
        );
        if (!result.success) {
          throw new Error(result.error || 'Failed to close browser resources');
        }
      } else {
        // Close resources for all profiles
        for (const profile of profiles) {
          await p1_profileTools
            .profile(
              {
                profile: 'browser',
                action: 'close_resources',
                args: { profileId: profile.id },
              },
              'User closed all browser resources from UI'
            )
            .catch((error: unknown) => {
              console.warn(`Failed to close browsers for profile ${profile.id}:`, error);
            });
        }
      }

      toast.success(t('profiles.status.allBrowsersClosed'));
      setShowSettingsModal(false);
    } catch (error) {
      console.error('Failed to close all browsers:', error);
      toast.error(t('profiles.status.failedToCloseAllBrowsers'));
    } finally {
      setIsClosingAllBrowsers(false);
    }
  };

  const leftFooterActions: FooterAction[] = selectedProfile
    ? [
        {
          id: 'reset',
          label: t('common.action.reset'),
          variant: 'secondary',
          icon: <RotateCcw size={16} />,
          onClick: handleFooterReset,
          disabled:
            !hasUnsavedChanges ||
            profileInfoSaving ||
            securitySaving ||
            isSelectedProfileDefault ||
            isSelectedProfileManaged,
        },
        {
          id: 'delete',
          label: t('common.action.delete'),
          variant: 'danger',
          icon: <Trash2 size={16} />,
          onClick: () => {
            void handleDeleteProfile();
          },
          disabled:
            isSelectedProfileDefault ||
            isSelectedProfileManaged ||
            profileInfoSaving ||
            securitySaving,
          tooltip: isSelectedProfileDefault
            ? t('profiles.status.cannotDeleteDefaultProfile')
            : isSelectedProfileManaged
              ? t('profiles.status.cannotDeleteManaged')
              : undefined,
        },
      ]
    : [];

  const rightFooterActions: FooterAction[] = selectedProfile
    ? [
        {
          id: 'save',
          label: t('common.action.save'),
          variant: 'primary',
          onClick: handleFooterSave,
          disabled: !hasUnsavedChanges || isSelectedProfileDefault || isSelectedProfileManaged,
          loading: profileInfoSaving || securitySaving,
        },
      ]
    : [];

  return (
    <div className="flex h-full flex-col">
      <SearchListLayout selectedId={selectedProfileId} onBack={() => setSelectedProfileId(null)}>
        <SearchList
          headerActions={
            <button
              onClick={() => setShowSettingsModal(true)}
              className="p-1.5 text-neutral-400 hover:text-neutral-600 dark:text-neutral-500 dark:hover:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded transition-colors"
              title={t('profiles.browser.browserSettings')}
            >
              <Settings size={16} />
            </button>
          }
          sections={profileSections}
          selectedId={selectedProfileId}
          onSelect={setSelectedProfileId}
          loading={loading}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder={t('common.action.search')}
          filters={filters}
          activeFilter="all"
          onFilterChange={() => {}}
          onCreateAction={handleQuickCreateBrowserProfile}
          createButtonText={t('common.action.create')}
          pageTitle={t('builder.browsers.title')}
          pageDescription={t('builder.browsers.description')}
          titleAction={<DocsButton onClick={handleOpenBrowserDocs} />}
          emptyStateTitle={t('profiles.status.noProfilesYet')}
          emptyStateDescription={t('profiles.status.createFirstProfile')}
          noResultsTitle={t('common.empty.noResults')}
          noResultsDescription={t('common.empty.tryDifferentSearch')}
        />

        <DetailView
          item={selectedProfile}
          tabs={tabs}
          actions={actions}
          title={stripImportedPrefix(selectedProfile?.name) || t('profiles.browser.details')}
          subtitle={
            selectedProfile
              ? selectedProfile.description || t('profiles.browser.explainProfile')
              : undefined
          }
          quickActions={
            selectedProfile
              ? [
                  {
                    id: 'clone-browser-profile',
                    icon: <Copy size={14} />,
                    onClick: () => {
                      void handleCloneProfile();
                    },
                    title: t('profiles.status.cloneProfile'),
                    disabled: cloneProfileLoading,
                  },
                ]
              : []
          }
          emptyStateTitle={t('profiles.status.selectProfileToView')}
          emptyStateDescription={t('profiles.status.createOrChooseProfile')}
          footerLeftActions={leftFooterActions}
          footerRightActions={rightFooterActions}
          onBack={() => setSelectedProfileId(null)}
        />
      </SearchListLayout>

      {showBrowserDocs && (
        <Dialog
          isOpen={showBrowserDocs}
          onClose={handleCloseBrowserDocs}
          maxWidth="3xl"
          headerContent={
            <div className="flex flex-col gap-4 px-4 pt-4 sm:px-6 sm:pt-6">
              <div className="flex items-center gap-3">
                <Sparkles className="h-5 w-5 text-cyan-300" />
                <div>
                  <h2 className="text-xl font-semibold text-white">Browser profiles reference</h2>
                  <p className="text-xs text-slate-400">
                    Automate profile lifecycle via the Tools API.
                  </p>
                </div>
              </div>
              <div>
                <div className="flex flex-nowrap items-center gap-2 overflow-x-auto border-b border-slate-800/60 pb-3 scrollbar-thin scrollbar-thumb-slate-700/70 scrollbar-track-transparent">
                  {browserDocTabs.map(tab => {
                    const isActive = browserDocsTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setBrowserDocsTab(tab.id)}
                        className={`flex-shrink-0 rounded-t-lg border-b-2 px-4 py-2 text-sm font-semibold transition ${
                          isActive
                            ? 'border-sky-400 text-sky-100'
                            : 'border-transparent text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          }
        >
          <div className="space-y-6 text-slate-200" role="tabpanel">
            {browserDocsTab === 'overview' && (
              <section id="browser-doc-panel-overview" className="space-y-3">
                <h3 className="text-base font-semibold text-sky-200">Why profiles matter</h3>
                <p>
                  The <strong>Browser</strong> page lets you pre-bake Chromium sessions with trusted
                  cookies, vault credentials, and origin allow-lists so agents hit sensitive apps
                  without re-authenticating. Every change flows through the same APIs our UI calls.
                </p>
                <p>
                  Launch the desktop app with{' '}
                  <code className="mx-1 rounded bg-slate-900/70 px-1 py-0.5 text-[11px]">
                    SERVER_PORT
                  </code>{' '}
                  (or <code className="font-mono text-[11px] text-sky-200">PORT</code>) set so the
                  snippets below reach the correct Express server, even in packaged builds.
                </p>
                <p className="text-xs text-slate-400">
                  Profiles live under{' '}
                  <code className="font-mono text-[11px] text-sky-200">
                    ~/Library/Application Support/Aglit AI
                  </code>{' '}
                  and sync into Anywhere Access sessions; keep audit logs handy when rotating vendor
                  secrets.
                </p>
              </section>
            )}
            {browserDocsTab === 'apis' && (
              <>
                <section className="space-y-3">
                  <h3 className="text-base font-semibold text-sky-200">Browser profile APIs</h3>
                  <p>
                    Create or update profiles through the REST endpoints, then fetch the profile
                    details to verify the latest settings.
                  </p>
                  <DocsExamples
                    baseUrl={browserApiBaseUrl}
                    operationIds={browserProfileOperationIds}
                    exampleGroup="api"
                  />
                  <p className="text-xs text-slate-400">
                    The create/update response includes the{' '}
                    <code className="font-mono text-[11px]">profileId</code> to reuse for launches
                    and audits.
                  </p>
                </section>
              </>
            )}
          </div>
        </Dialog>
      )}

      <Dialog
        isOpen={isCreationFlowOpen}
        onClose={closeCreationFlow}
        title={t('profiles.browser.createBrowserProfile')}
        maxWidth="4xl"
        showCloseButton
      >
        <div className="space-y-6">
          <Stepper
            steps={creationSteps}
            currentStepKey={creationStep}
            showDescriptions
            onStepClick={stepKey => {
              const key = stepKey as BrowserCreationStep;
              const targetIndex = creationStepOrder.indexOf(key);
              if (targetIndex <= creationCurrentIndex) {
                setCreationStep(key);
              }
            }}
            className="w-full"
          />

          <div className="min-h-[280px] rounded-2xl border border-white/10 bg-white/5 p-4 dark:bg-slate-900/60">
            {renderCreationStepContent()}
          </div>

          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={handleCreationBack}
              disabled={creationCurrentIndex <= 0}
              className={`rounded-xl border px-3 py-1.5 text-sm transition-colors ${
                creationCurrentIndex <= 0
                  ? 'cursor-not-allowed border-white/10 text-neutral-600'
                  : 'border-white/20 text-neutral-200 hover:border-white/40 hover:text-white'
              }`}
            >
              {t('common.action.back')}
            </button>

            <GradientButton
              onClick={handleCreationPrimary}
              disabled={!canProceed || creationSaving}
            >
              {creationSaving
                ? t('common.status.processing')
                : isOnFinalCreationStep
                  ? t('profiles.browser.createBrowserProfile')
                  : t('common.action.next')}
            </GradientButton>
          </div>
        </div>
      </Dialog>

      {showEnhanceChatDialog && selectedProfile && (
        <ChatDialog
          isOpen={showEnhanceChatDialog}
          onClose={handleEnhanceSessionClose}
          agentId={ROOT_AGENT_ID}
          initialMessage={enhanceSessionInitialMessage}
          initialSession={enhanceSessionInitialSession}
          autoLaunch={enhanceSessionAutoLaunch}
          onAutoLaunchComplete={handleEnhanceAutoLaunchComplete}
          sessionContext={enhanceSessionContext ?? browserSessionContext}
          examplePhraseTagFilter={enhanceExampleTagFilter || 'browser_profile_builder'}
        />
      )}

      <Dialog
        isOpen={showSettingsModal}
        onClose={() => setShowSettingsModal(false)}
        title={t('profiles.browser.browserSettings')}
        maxWidth="sm"
      >
        <div className="space-y-6 text-slate-200">
          <div className="rounded-2xl border border-blue-300/30 bg-slate-900/70 p-5 shadow-inner">
            <h4 className="text-sm font-semibold text-slate-100 mb-2 uppercase tracking-wide">
              {t('profiles.status.closeAllBrowserSessions')}
            </h4>
            <p className="text-sm text-slate-300/80 leading-relaxed mb-5">
              {t('profiles.status.closeAllBrowsersWarning')}
            </p>
            <button
              type="button"
              onClick={handleCloseAllBrowsers}
              disabled={isClosingAllBrowsers}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-rose-600 via-red-600 to-rose-700 px-4 py-2.5 text-sm font-semibold text-white shadow-[0_0_25px_rgba(225,29,72,0.45)] transition-all duration-200 hover:shadow-[0_0_35px_rgba(225,29,72,0.65)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Trash2 size={16} />
              {isClosingAllBrowsers
                ? t('profiles.status.closing')
                : t('profiles.status.closeAllBrowsers')}
            </button>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setShowSettingsModal(false)}
              className="rounded-xl border border-slate-600/70 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800/70 transition-colors duration-200"
            >
              {t('common.action.close')}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
