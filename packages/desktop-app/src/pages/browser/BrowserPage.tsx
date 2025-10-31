import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';

import type { SessionConversation } from '@aglit-ai/types';
import { Copy, Earth as Globe, History, Info, Key, RotateCcw, Settings, Shield, Trash2 } from 'lucide-react';

import { Dialog } from '../../components/Dialog';
import { GradientButton } from '../../components/GradientButton';
import { Step, Stepper } from '../../components/Stepper';
import {
  ActionConfig,
  BaseListItem,
  DetailView,
  FilterPill,
  type FooterAction,
  ListSidebar,
  TabConfig,
  TwoPaneLayout,
} from '../../components/layouts';
import { SessionDialog } from '../../components/session-viewer/session-dialog/SessionDialog';
import api from '../../hooks/api';
import { useToast } from '../../hooks/useToast';
import { useProfileNavigationStore } from '../../stores/profileNavigationStore';
import { createBuildAction } from '../../utils/buildAction';
import { fetchProviderSettings } from '../../utils/providerSettings';
import { PasswordsTab } from './components/tabs/PasswordsTab';
import { ProfileInfoTab } from './components/tabs/ProfileInfoTab';
import { SecuritySettingsTab } from './components/tabs/SecuritySettingsTab';
import { SessionHistoryTab } from './components/tabs/SessionHistoryTab';
import { useVmExecutionTarget } from '../../hooks/useVmExecutionTarget';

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
    sessionOptions?: {
      sharedProfileData?: boolean;
    };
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
  summary: string;
  usageNotes: string;
  keySites: string;
  categories: string;
  allowedOrigins: string;
  blockedOrigins: string;
  dataSharing: 'shared' | 'isolated';
  additionalNotes: string;
}

const isDefaultProfile = (profile: BrowserProfile) => profile.isDefault === true;

type SessionProvider = 'claude' | 'codex';

const BROWSER_PROFILE_BUILDER_AGENT_ID = 'browser-profile-builder';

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
    ? profile.tags.map(tag => tag.name).filter(Boolean)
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

  const sharedProfileData =
    profile.settings?.sessionOptions?.sharedProfileData ?? true;

  const normalizedSettings = {
    ...(profile.settings || {}),
    sessionOptions: {
      ...(profile.settings?.sessionOptions || {}),
      sharedProfileData,
    },
  };

  return {
    ...profile,
    settings: normalizedSettings,
    categories,
    tags: normalizedTags,
  };
};

const primaryCategory = (profile: BrowserProfile): string =>
  profile.categories?.[0] || 'Uncategorized';

const getPrimaryCategory = (profile: BrowserProfile): string =>
  profile.categories?.[0] || 'Uncategorized';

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

const SessionHistoryTabContent = ({ item }: { item: BrowserProfile }) => (
  <SessionHistoryTab item={item as any} />
);

const PasswordsTabContent = ({
  item,
  disabled,
}: {
  item: BrowserProfile | null;
  disabled: boolean;
}) => {
  if (!item) {
    return (
      <div className="px-4 py-8 text-sm text-neutral-500 dark:text-neutral-400">
        Select a browser profile to manage stored credentials.
      </div>
    );
  }

  return <PasswordsTab profileId={item.id} profileName={item.name} disabled={disabled} />;
};

export function BrowserPage() {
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
  const [showBuilderDialog, setShowBuilderDialog] = useState(false);
  const [builderProvider, setBuilderProvider] = useState<SessionProvider>('claude');
  const [builderModel, setBuilderModel] = useState<string | null>(null);
  const [builderInitialMessage, setBuilderInitialMessage] = useState('');
  const [builderInitialSession, setBuilderInitialSession] =
    useState<SessionConversation | null>(null);
  const [builderAgentId, setBuilderAgentId] = useState<string>(BROWSER_PROFILE_BUILDER_AGENT_ID);
  const [builderAutoLaunch, setBuilderAutoLaunch] = useState(false);
  const [builderMessagePlaceholder, setBuilderMessagePlaceholder] = useState(
    'Describe how to adjust this browser profile (e.g., tighten allowed origins or duplicate it for staging).'
  );
  const preferredProviderRef = useRef<SessionProvider>('claude');
  const preferredModelRef = useRef<string | null>(null);
  const [isCreationFlowOpen, setIsCreationFlowOpen] = useState(false);
  const [creationStep, setCreationStep] = useState<BrowserCreationStep>('details');
  const [creationDetails, setCreationDetails] = useState<BrowserCreationDraft>({
    name: '',
    summary: '',
    usageNotes: '',
    keySites: '',
    categories: '',
    allowedOrigins: '',
    blockedOrigins: '',
    dataSharing: 'shared',
    additionalNotes: '',
  });
  const pendingProfileNavigation = useProfileNavigationStore(state => state.pendingRequest);
  const consumeProfileNavigation = useProfileNavigationStore(state => state.consumeNavigation);
  const { runInVm, activeVm } = useVmExecutionTarget();

  // Memoized callbacks for SessionDialog to prevent unnecessary re-renders
  const handleBuilderDialogClose = useCallback(() => {
    setShowBuilderDialog(false);
    setBuilderInitialSession(null);
    setBuilderAutoLaunch(false);
  }, []);

  const creationSteps = useMemo<Step[]>(
    () => [
      {
        key: 'details',
        label: 'Details',
        description: 'Describe the profile’s purpose and core workflows.',
      },
      {
        key: 'security',
        label: 'Policies',
        description: 'Outline security guardrails and data handling rules.',
      },
      {
        key: 'build',
        label: 'Build',
        description: 'Send the context to the Browser Profile Builder.',
      },
    ],
    []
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

  const computeDefaultProfileName = useCallback(() => {
    const baseName = 'New Browser Profile';
    const existingNames = new Set(profiles.map(profile => profile.name.trim()));
    let candidate = baseName;
    let suffix = 2;
    while (existingNames.has(candidate)) {
      candidate = `${baseName} ${suffix}`;
      suffix += 1;
    }
    return candidate;
  }, [profiles]);

  const resetCreationDraft = useCallback(() => {
    setCreationDetails({
      name: computeDefaultProfileName(),
      summary: '',
      usageNotes: '',
      keySites: '',
      categories: '',
      allowedOrigins: '',
      blockedOrigins: '',
      dataSharing: 'shared',
      additionalNotes: '',
    });
  }, [computeDefaultProfileName]);

  const updateCreationDetails = useCallback(
    <K extends keyof BrowserCreationDraft>(key: K, value: BrowserCreationDraft[K]) => {
      setCreationDetails(prev => ({
        ...prev,
        [key]: value,
      }));
    },
    []
  );

  const handleOpenCreationFlow = useCallback(() => {
    resetCreationDraft();
    setCreationStep('details');
    setIsCreationFlowOpen(true);
  }, [resetCreationDraft]);

  const closeCreationFlow = useCallback(() => {
    setIsCreationFlowOpen(false);
    setCreationStep('details');
  }, []);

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
      return creationDetails.name.trim().length > 0 && creationDetails.summary.trim().length > 0;
    }
    return true;
  }, [creationDetails.name, creationDetails.summary, creationStep]);

  const parseList = useCallback((value: string) => {
    return value
      .split(/[\n,]+/)
      .map(entry => entry.trim())
      .filter(Boolean);
  }, []);

  const creationSummaryPayload = useMemo(() => {
    const allowedOrigins = parseList(creationDetails.allowedOrigins);
    const blockedOrigins = parseList(creationDetails.blockedOrigins);
    const keySites = parseList(creationDetails.keySites);
    const categories = parseList(creationDetails.categories);
    const usageNotes = creationDetails.usageNotes
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);

    return {
      name: creationDetails.name.trim() || 'Browser Profile',
      summary: creationDetails.summary.trim(),
      usageNotes,
      keySites,
      categories,
      allowedOrigins,
      blockedOrigins,
      shareSessionDataAcrossAgents: creationDetails.dataSharing === 'shared',
      additionalNotes: creationDetails.additionalNotes.trim(),
    };
  }, [creationDetails, parseList]);

  const buildCreationPrompt = useCallback(() => {
    const payload = creationSummaryPayload;
    const instructions: string[] = [
      'You are the Browser Profile Builder agent. Produce a new automation-ready browser profile using the specification below.',
      'Return a JSON payload that can be sent to POST /browser-profiles (include name, description, metadata.categories, and settings.securitySettings/sessionOptions) plus any manual follow-up validation steps.',
      'If the request omits information, fill sensible defaults but clearly call out assumptions in the follow-up steps.',
      '',
      '## Profile Specification',
      '```json',
      JSON.stringify(payload, null, 2),
      '```',
    ];

    if (!payload.summary) {
      instructions.splice(
        1,
        0,
        'The summary field may be blank; infer a concise description from the rest of the specification.'
      );
    }

    return instructions.join('\n');
  }, [creationSummaryPayload]);

  const creationSummaryJson = useMemo(
    () =>
      JSON.stringify(
        {
          name: creationSummaryPayload.name,
          summary: creationSummaryPayload.summary,
          usageNotes: creationSummaryPayload.usageNotes,
          keySites: creationSummaryPayload.keySites,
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
            <label className="block text-sm font-semibold text-neutral-100">Profile name</label>
            <input
              type="text"
              value={creationDetails.name}
              onChange={(event: ChangeEvent<HTMLInputElement>) =>
                updateCreationDetails('name', event.target.value)
              }
              placeholder="New Browser Profile"
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              Summary / mission
            </label>
            <textarea
              value={creationDetails.summary}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('summary', event.target.value)
              }
              rows={3}
              placeholder="Explain what this profile unlocks (e.g., staging admin access, analytics dashboards, partner tooling)."
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400"
            />
          </div>

          <div className="space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">Usage notes</label>
            <textarea
              value={creationDetails.usageNotes}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('usageNotes', event.target.value)
              }
              rows={3}
              placeholder={'When to use this profile...\nImportant prerequisites...\nValidation steps...'}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400"
            />
            <p className="text-xs text-neutral-500">
              Optional. Provide one note per line so the builder can convert them into documentation.
            </p>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <label className="block text-sm font-semibold text-neutral-100">
                Key sites or services
              </label>
              <textarea
                value={creationDetails.keySites}
                onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                  updateCreationDetails('keySites', event.target.value)
                }
                rows={3}
                placeholder={'app.company.com\naccounts.company.com'}
                className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400"
              />
              <p className="text-xs text-neutral-500">List domains or products, one per line.</p>
            </div>
            <div className="space-y-2">
              <label className="block text-sm font-semibold text-neutral-100">Categories</label>
              <input
                type="text"
                value={creationDetails.categories}
                onChange={(event: ChangeEvent<HTMLInputElement>) =>
                  updateCreationDetails('categories', event.target.value)
                }
                placeholder="Security, Internal Tools"
                className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400"
              />
              <p className="text-xs text-neutral-500">Comma-separated list used for tagging.</p>
            </div>
          </div>
        </div>
      );
    }

    if (creationStep === 'security') {
      return (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-2 lg:col-span-1">
            <label className="block text-sm font-semibold text-neutral-100">Allowed origins</label>
            <textarea
              value={creationDetails.allowedOrigins}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('allowedOrigins', event.target.value)
              }
              rows={5}
              placeholder={'*.company.com\naccounts.google.com'}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400"
            />
            <p className="text-xs text-neutral-500">
              Optional. One origin per line; wildcards are supported.
            </p>
          </div>

          <div className="space-y-2 lg:col-span-1">
            <label className="block text-sm font-semibold text-neutral-100">Blocked origins</label>
            <textarea
              value={creationDetails.blockedOrigins}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('blockedOrigins', event.target.value)
              }
              rows={5}
              placeholder={'facebook.com\n*.games'}
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-rose-400 focus:outline-none focus:ring-1 focus:ring-rose-400"
            />
            <p className="text-xs text-neutral-500">
              Optional. The builder will translate these into security settings.
            </p>
          </div>

          <div className="lg:col-span-2 space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              Session data policy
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
                Shared workspace data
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
                Isolated session data
              </button>
            </div>
            <p className="text-xs text-neutral-500">
              Choose whether browser storage and cookies should persist across flows or reset each
              time.
            </p>
          </div>

          <div className="lg:col-span-2 space-y-2">
            <label className="block text-sm font-semibold text-neutral-100">
              Additional security or implementation notes
            </label>
            <textarea
              value={creationDetails.additionalNotes}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                updateCreationDetails('additionalNotes', event.target.value)
              }
              rows={4}
              placeholder="Mention credentials, secret management, MFA requirements, or capture notes the builder should consider."
              className="w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-indigo-400 focus:outline-none focus:ring-1 focus:ring-indigo-400"
            />
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-white/10 bg-white/[0.05] p-4 text-sm text-neutral-200">
          We’ll send the specification below to the Browser Profile Builder. Review it before
          continuing.
        </div>
        <pre className="max-h-64 overflow-auto rounded-xl border border-white/10 bg-slate-950/70 p-4 text-xs text-sky-100">
          {creationSummaryJson}
        </pre>
        <div className="rounded-xl border border-white/10 bg-white/[0.05] p-4 text-xs text-neutral-400">
          The builder will translate this into a new profile and outline any manual validation
          steps. Add final context above if something is missing.
        </div>
      </div>
    );
  };

  const loadProfiles = useCallback(async () => {
    try {
      setLoading(true);
      const response = await api.call<{ profiles: BrowserProfile[] }>({
        method: 'GET',
        path: '/browser-profiles',
      });

      const profileList = (response.profiles || []).map(normalizeProfile);
      // Sort profiles by name alphabetically
      profileList.sort((a, b) => a.name.localeCompare(b.name));
      setProfiles(profileList);

      // Set initial selection
      setSelectedProfileId(prev => {
        if (prev && profileList.some(profile => profile.id === prev)) {
          return prev;
        }
        return profileList.length > 0 ? profileList[0].id : null;
      });
    } catch (error) {
      console.error('Failed to load browser profiles:', error);
      // Fallback to empty list on error
      setProfiles([]);
    } finally {
      setLoading(false);
    }
  }, [setLoading, setProfiles, setSelectedProfileId]);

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

  const filters: FilterPill[] = [{ id: 'all', label: 'All', count: filteredProfiles.length }];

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
        const response = await api.call<{ profile: BrowserProfile }>({
          method: 'PUT',
          path: '/browser-profiles/:profileId',
          params: { profileId },
          body: {
            name: trimmedName,
            description: trimmedDescription,
            categories: details.categories,
            settings: {
              metadata: nextMetadata,
            },
          },
        });

        if (response.profile) {
          setProfiles(prev =>
            prev
              .map(profile =>
                profile.id === profileId ? normalizeProfile(response.profile) : profile
              )
              .sort((a, b) => a.name.localeCompare(b.name))
          );
        }
      } catch (error) {
        console.error('Failed to update browser profile details:', error);
        throw error;
      }
    },
    [profiles, setProfiles]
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
        label: 'Details',
        icon: <Info size={16} />,
        component: ProfileInfoTabContent,
        additionalProps: {
          onUpdateProfile: handleProfileDetailsUpdate,
          onDirtyChange: handleProfileInfoDirtyChange,
          onSavingChange: handleProfileInfoSavingChange,
          resetSignal,
          saveSignal: profileSaveSignal,
          disabled: isSelectedProfileDefault,
        },
      },
      {
        id: 'security',
        label: 'Security',
        icon: <Shield size={16} />,
        component: SecuritySettingsTabContent,
        additionalProps: {
          onUpdate: loadProfiles,
          onDirtyChange: handleSecurityDirtyChange,
          onSavingChange: handleSecuritySavingChange,
          resetSignal,
          saveSignal: securitySaveSignal,
          disabled: isSelectedProfileDefault,
        },
      },
      // Temporarily hidden - Passwords tab
      // {
      //   id: 'passwords',
      //   label: 'Passwords',
      //   icon: <Key size={16} />,
      //   component: PasswordsTabContent,
      //   additionalProps: {
      //     disabled: isSelectedProfileDefault,
      //   },
      // },
      {
        id: 'history',
        label: 'Sessions',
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
    ]
  );

  // Action handlers
  const handleLaunchProfile = async (profileId: string) => {
    setLaunchingProfiles(prev => new Set(prev).add(profileId));
    try {
      console.log('Launching browser profile:', profileId);

      // Use the new dedicated browser profile launch API
      const response = await api.call({
        method: 'POST',
        path: '/browser-profiles/:profileId/launch',
        params: { profileId },
        body: {
          headless: false,
          url: 'https://google.com', // Navigate to Google automatically
        },
      });

      if (response.success) {
        console.log('✅ Browser profile launched successfully');
        console.log('Security settings applied:', response.securitySettings);

        // Refresh profiles to get updated lastUsed time
        await loadProfiles();
      } else {
        console.error('❌ Failed to launch browser profile:', response.error || 'Unknown error');
      }
    } catch (error) {
      console.error('Failed to launch browser profile:', error);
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
      toast.error('Default browser profiles cannot be deleted.');
      return;
    }

    if (
      confirm('Are you sure you want to delete this browser profile? This action cannot be undone.')
    ) {
      try {
        await api.call({
          method: 'DELETE',
          path: '/browser-profiles/:profileId',
          params: { profileId: selectedProfile.id },
        });

        // Remove from local state
        setProfiles(prev => prev.filter(p => p.id !== selectedProfile.id));

        // Clear selection
        setSelectedProfileId(null);

        console.log('✅ Browser profile deleted successfully');
      } catch (error) {
        console.error('Failed to delete browser profile:', error);
        toast.error('Failed to delete browser profile.');
      }
    }
  };

  // Actions for detail panel
  const actions: ActionConfig[] = selectedProfile
    ? [
        {
          id: 'launch',
          label: launchingProfiles.has(selectedProfile.id) ? 'Launching...' : 'Launch',
          variant: 'primary',
          icon: <Globe size={16} />,
          loading: launchingProfiles.has(selectedProfile.id),
          onClick: () => handleLaunchProfile(selectedProfile.id),
        },
        createBuildAction({
          onClick: () => {
            void handleEnhanceProfile();
          },
          onPhraseClick: phrase => {
            void handleEnhanceProfile(phrase.phrase);
          },
          examplePhrases: [
            { phrase: 'Restrict this profile to *.company.com only.' },
            { phrase: 'Allow docs.google.com and drive.google.com as trusted origins.' },
            { phrase: 'Document how this profile should be used and validated.' },
          ],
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
    if (!hasUnsavedChanges || isSelectedProfileDefault || profileInfoSaving || securitySaving) {
      return;
    }
    setProfileSaveSignal(prev => prev + 1);
    setSecuritySaveSignal(prev => prev + 1);
  }, [hasUnsavedChanges, isSelectedProfileDefault, profileInfoSaving, securitySaving]);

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
        const { managed, slug, ...restMetadata } = clonedSettings.metadata;
        clonedSettings.metadata = restMetadata;
      }

      const response = await api.call<{ profile?: BrowserProfile }>({
        method: 'POST',
        path: '/browser-profiles',
        body: {
          name: cloneName,
          description: selectedProfile.description || '',
          settings: clonedSettings,
        },
      });

      const createdProfile = response?.profile
        ? normalizeProfile(response.profile as BrowserProfile)
        : null;

      if (createdProfile) {
        setProfiles(prev => {
          const next = [...prev, createdProfile].sort((a, b) => a.name.localeCompare(b.name));
          return next;
        });
        setSelectedProfileId(createdProfile.id);
        toast.success('Browser profile cloned.');
      } else {
        await loadProfiles();
      }
    } catch (error) {
      console.error('Failed to clone browser profile:', error);
      toast.error('Failed to clone browser profile.');
    } finally {
      setCloneProfileLoading(false);
    }
  }, [
    generateProfileCloneName,
    loadProfiles,
    selectedProfile,
    setProfiles,
    setSelectedProfileId,
    toast,
  ]);


  const buildBrowserProfileEnhancementPrompt = useCallback(
    (profile: BrowserProfile, userPrompt?: string): string => {
      const security = profile.settings?.securitySettings;
      const snapshot = {
        id: profile.id,
        name: profile.name,
        description: profile.description,
        categories: profile.categories ?? [],
        allowedOrigins: security?.allowedOrigins ?? [],
        blockedOrigins: security?.blockedOrigins ?? [],
        isDefault: profile.isDefault ?? false,
      };

      const goal = userPrompt?.trim()
        ? userPrompt.trim()
        : 'Recommend practical improvements that balance developer productivity with strong security policies.';

      return [
        'You are the Browser Profile Builder agent. Review the current profile and propose concrete improvements.',
        'Respond with recommended allowlist adjustments, documentation updates, and any follow-up validation steps.',
        '',
        '## Current Profile Snapshot',
        JSON.stringify(snapshot, null, 2),
        '',
        `## Requested Focus\n${goal}`,
      ].join('\n');
    },
    []
  );

  const fetchPreferredProvider = useCallback(
    async (): Promise<{ provider: SessionProvider; model: string | null }> => {
      try {
        const { provider, model } = await fetchProviderSettings();

        if (preferredProviderRef.current !== provider) {
          preferredProviderRef.current = provider;
          setBuilderProvider(provider);
        }

        if (preferredModelRef.current !== model) {
          preferredModelRef.current = model;
          setBuilderModel(model);
        }

        return { provider, model };
      } catch (error) {
        console.error('❌ [BrowserPage] Failed to resolve preferred provider:', error);
        return {
          provider: preferredProviderRef.current,
          model: preferredModelRef.current,
        };
      }
    },
    []
  );

  useEffect(() => {
    void fetchPreferredProvider();
  }, [fetchPreferredProvider]);

  const launchBuilderAgent = useCallback(
    async ({
      agentId,
      initialMessage,
      initialSession = null,
      autoLaunch = false,
      placeholder,
    }: {
      agentId: string;
      initialMessage: string;
      initialSession?: SessionConversation | null;
      autoLaunch?: boolean;
      placeholder: string;
    }) => {
      try {
        const { provider, model } = await fetchPreferredProvider();
        setBuilderInitialSession(initialSession ?? null);
        setBuilderInitialMessage(initialMessage);
        setBuilderProvider(provider);
        setBuilderModel(model);
        setBuilderAgentId(agentId);
        setBuilderAutoLaunch(Boolean(autoLaunch));
        setBuilderMessagePlaceholder(placeholder);
        setShowBuilderDialog(true);
      } catch (error) {
        console.error('Failed to start builder session:', error);
        setBuilderInitialSession(initialSession ?? null);
        setBuilderInitialMessage(initialMessage);
        setBuilderProvider(preferredProviderRef.current);
        setBuilderModel(preferredModelRef.current);
        setBuilderAgentId(agentId);
        setBuilderAutoLaunch(false);
        setBuilderMessagePlaceholder(placeholder);
        setShowBuilderDialog(true);
        toast.error('Unable to start builder session. Please try again.');
      }
    },
    [fetchPreferredProvider, toast]
  );

  const handleCreationPrimary = useCallback(() => {
    if (isOnFinalCreationStep) {
      const prompt = buildCreationPrompt();
      void launchBuilderAgent({
        agentId: BROWSER_PROFILE_BUILDER_AGENT_ID,
        initialMessage: prompt,
        placeholder:
          'Describe any refinements or context the builder should know before finalizing this profile.',
        autoLaunch: false,
      });
      closeCreationFlow();
      return;
    }
    handleCreationNext();
  }, [
    buildCreationPrompt,
    closeCreationFlow,
    handleCreationNext,
    isOnFinalCreationStep,
    launchBuilderAgent,
  ]);

  const handleEnhanceProfile = useCallback(
    async (userInstruction?: string) => {
      if (!selectedProfile) {
        toast.error('Select a browser profile to enhance first.');
        return;
      }

      const prompt = buildBrowserProfileEnhancementPrompt(selectedProfile, userInstruction);
      await launchBuilderAgent({
        agentId: BROWSER_PROFILE_BUILDER_AGENT_ID,
        initialMessage: prompt,
        placeholder:
          'Describe how to adjust this browser profile (e.g., tighten allowed origins or duplicate it for staging).',
        autoLaunch: false,
      });
    },
    [buildBrowserProfileEnhancementPrompt, launchBuilderAgent, selectedProfile, toast]
  );

  const handleCloseAllBrowsers = async () => {
    try {
      setIsClosingAllBrowsers(true);
      console.log('Closing all browser sessions...');

      await api.call({
        method: 'POST',
        path: '/agents/root-agent/tools/execute',
        body: {
          params: {
            name: '1p_browser_close_browser',
            arguments: {
              closeAll: true,
            },
          },
        },
      });

      toast.success('All browser sessions closed successfully');
      setShowSettingsModal(false);
    } catch (error) {
      console.error('Failed to close all browsers:', error);
      toast.error('Failed to close all browser sessions');
    } finally {
      setIsClosingAllBrowsers(false);
    }
  };

  const leftFooterActions: FooterAction[] = selectedProfile
    ? [
        {
          id: 'reset',
          label: 'Reset Changes',
          variant: 'secondary',
          icon: <RotateCcw size={16} />,
          onClick: handleFooterReset,
          disabled:
            !hasUnsavedChanges || profileInfoSaving || securitySaving || isSelectedProfileDefault,
        },
        {
          id: 'delete',
          label: 'Delete Profile',
          variant: 'danger',
          icon: <Trash2 size={16} />,
          onClick: () => {
            void handleDeleteProfile();
          },
          disabled: isSelectedProfileDefault || profileInfoSaving || securitySaving,
          tooltip: isSelectedProfileDefault ? 'Default profiles cannot be deleted' : undefined,
        },
      ]
    : [];

  const rightFooterActions: FooterAction[] = selectedProfile
    ? [
        {
          id: 'save',
          label: 'Save Changes',
          variant: 'primary',
          onClick: handleFooterSave,
          disabled: !hasUnsavedChanges || isSelectedProfileDefault,
          loading: profileInfoSaving || securitySaving,
        },
      ]
    : [];

  // Custom list item renderer matching task card layout (no icons, tags at bottom)
  const renderListItem = useCallback(
    (item: BrowserProfile, isSelected: boolean, onClick: () => void) => {
      const tags = Array.isArray(item.tags)
        ? item.tags.map((tag, index) =>
            typeof tag === 'string'
              ? { id: `${item.id}-tag-${index}`, name: tag }
              : { id: tag.id ?? `${item.id}-tag-${index}`, name: tag.name, color: tag.color }
          )
        : [];

      return (
        <div
          onClick={onClick}
          className={`relative px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
            isSelected
              ? 'sidebar-selected text-white shadow-lg'
              : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
          }`}
        >
          <div className="flex flex-col gap-2 pr-2">
            <div className={`font-medium truncate ${isSelected ? 'text-white' : ''}`}>
              {item.name}
            </div>
            <div
              className={`text-xs leading-relaxed line-clamp-2 ${
                isSelected ? 'text-white/80' : 'text-neutral-500 dark:text-neutral-400'
              }`}
            >
              {item.description || 'No description available'}
            </div>
            {tags.length > 0 && (
              <div className="flex items-center gap-1 overflow-hidden flex-nowrap">
                {tags.slice(0, 2).map(tag => (
                  <span
                    key={tag.id}
                    className={`text-xs px-2 py-0.5 rounded-full whitespace-nowrap ${
                      isSelected
                        ? 'bg-white/20 text-white'
                        : 'bg-neutral-200 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300'
                    }`}
                  >
                    {tag.name}
                  </span>
                ))}
                {tags.length > 2 && (
                  <span
                    className={`text-xs px-2 py-0.5 rounded-full whitespace-nowrap ${
                      isSelected ? 'bg-white/20 text-white' : 'bg-slate-900/50 text-slate-100'
                    }`}
                  >
                    +{tags.length - 2}
                  </span>
                )}
              </div>
            )}
            {(item.settings?.securitySettings?.workingDirectory ||
              item.settings?.sandbox?.workingDirectory) && (
              <div className={`text-xs ${isSelected ? 'text-blue-300' : 'text-blue-600'}`}>
                {item.settings?.securitySettings?.workingDirectory ||
                  item.settings?.sandbox?.workingDirectory}
              </div>
            )}
          </div>
        </div>
      );
    },
    []
  );

  const vmExecutionHint = runInVm ? (
    <div className="px-8 pb-6">
      <div className="flex gap-3 rounded-2xl border border-sky-400/40 bg-sky-500/10 px-4 py-3 text-sm text-sky-100">
        <Info className="mt-0.5 h-4 w-4 flex-none" />
        <div className="space-y-1">
          <p className="font-medium text-sky-100">
            Browser sessions launch inside{' '}
            {activeVm?.name ? (
              <span className="underline decoration-dotted">{activeVm.name}</span>
            ) : (
              'the selected VM'
            )}
            .
          </p>
          <p className="text-sky-100/80">
            Open the VM to validate interactions. Aglit proxies browser activity through that
            machine and mounts the shared{' '}
            <code className="rounded bg-sky-500/20 px-1.5">~/.aglit-ai</code> directory so captures
            stay in sync.
          </p>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <div className="flex h-full flex-col">
      <TwoPaneLayout>
        <ListSidebar
          title="Browsers"
          description="Manage browser profiles and security settings for automated browser tasks"
          headerActions={
            <button
              onClick={() => setShowSettingsModal(true)}
              className="p-1.5 text-neutral-400 hover:text-neutral-600 dark:text-neutral-500 dark:hover:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded transition-colors"
              title="Browser Settings"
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
          searchPlaceholder="Search profiles..."
          filters={filters}
          activeFilter="all"
          onFilterChange={() => {}}
          onCreateAction={handleOpenCreationFlow}
          createButtonText="Create"
          renderItem={renderListItem}
          emptyStateTitle="No browser profiles yet"
          emptyStateDescription="Create your first browser profile"
          noResultsTitle="No profiles match your search"
          noResultsDescription="Try a different search term"
        />

        <DetailView
          item={selectedProfile}
          tabs={tabs}
          actions={actions}
          title={selectedProfile?.name || 'Details'}
          subtitle={
            selectedProfile
              ? selectedProfile.description ||
                'Add context so teammates know when to use this profile.'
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
                    title: 'Clone browser profile',
                    disabled: cloneProfileLoading,
                  },
                ]
              : []
          }
          emptyStateTitle="Select a browser profile to view details"
          emptyStateDescription="Create a new profile or choose one from the list"
          footerLeftActions={leftFooterActions}
          footerRightActions={rightFooterActions}
          afterPanel={vmExecutionHint}
        />
      </TwoPaneLayout>

      <Dialog
        isOpen={isCreationFlowOpen}
        onClose={closeCreationFlow}
        title="Create Browser Profile"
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
              Back
            </button>

            <GradientButton onClick={handleCreationPrimary} disabled={!canProceed}>
              {isOnFinalCreationStep ? 'Open Browser Profile Builder' : 'Next'}
            </GradientButton>
          </div>
        </div>
      </Dialog>

      {showBuilderDialog && (
        <SessionDialog
          isOpen={showBuilderDialog}
          onClose={handleBuilderDialogClose}
          agentId={builderAgentId}
          provider={builderProvider}
          defaultModel={builderModel}
          initialMessage={builderInitialMessage}
          messagePlaceholder={builderMessagePlaceholder}
          initialSession={builderInitialSession}
          autoLaunch={builderAutoLaunch}
        />
      )}

      <Dialog
        isOpen={showSettingsModal}
        onClose={() => setShowSettingsModal(false)}
        title="Browser Settings"
        maxWidth="sm"
      >
        <div className="space-y-6 text-slate-200">
          <div className="rounded-2xl border border-blue-300/30 bg-slate-900/70 p-5 shadow-inner">
            <h4 className="text-sm font-semibold text-slate-100 mb-2 uppercase tracking-wide">
              Close All Browser Sessions
            </h4>
            <p className="text-sm text-slate-300/80 leading-relaxed mb-5">
              Closing all browser sessions will terminate every active agent window, including any
              forked instances. This action cannot be undone.
            </p>
            <button
              type="button"
              onClick={handleCloseAllBrowsers}
              disabled={isClosingAllBrowsers}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-rose-600 via-red-600 to-rose-700 px-4 py-2.5 text-sm font-semibold text-white shadow-[0_0_25px_rgba(225,29,72,0.45)] transition-all duration-200 hover:shadow-[0_0_35px_rgba(225,29,72,0.65)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Trash2 size={16} />
              {isClosingAllBrowsers ? 'Closing...' : 'Close All Browsers'}
            </button>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setShowSettingsModal(false)}
              className="rounded-xl border border-slate-600/70 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800/70 transition-colors duration-200"
            >
              Close
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
