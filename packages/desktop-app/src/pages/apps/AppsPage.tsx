import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  Clock,
  Info,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Settings,
  Shield,
  Trash2,
} from 'lucide-react';

import { Dialog } from '../../components/Dialog';
import { makeScopeBadge } from '../../components/ScopeBadge';
import {
  BaseListItem,
  DetailView,
  FilterPill,
  type FooterAction,
  SearchList,
  SearchListLayout,
  TabConfig,
} from '../../components/layouts';
import { SessionHistoryTab } from '../../components/shared/SessionHistoryTab';
import { p1_profileTools } from '../../generated/tool-client';
import { useToast } from '../../hooks/useToast';
import { useProfileNavigationStore } from '../../stores/profileNavigationStore';
import { requireTouchId, shouldRequireTouchId } from '../../utils/touchId';
import { AppAccessSettingsTab } from './components/tabs/AppAccessSettingsTab';
import { ProfileInfoTab } from './components/tabs/ProfileInfoTab';

/** Desktop App Profile as returned by the API */
interface DesktopAppProfile extends BaseListItem {
  isDefault?: boolean;
  isActive?: boolean;
  categories?: string[];
  settings?: {
    securitySettings?: {
      allowedAppIds?: string[];
    };
    metadata?: {
      managed?: boolean;
      categories?: string[];
      slug?: string;
    };
  };
  usageStats?: {
    totalSessions?: number;
    activeSessions?: number;
  };
}

const stripImportedPrefix = (value: string | undefined): string => {
  const normalized = (value || '').trim();
  if (!normalized) {
    return '';
  }
  return normalized.replace(/^\[imported\]\s*/i, '').trim();
};

const hasImportedPrefix = (value: string | undefined): boolean =>
  /^\[imported\]\s*/i.test((value || '').trim());

const resolveManagedProfileBadges = (profile: DesktopAppProfile): string[] => {
  const metadata =
    profile.settings?.metadata && typeof profile.settings.metadata === 'object'
      ? (profile.settings.metadata as Record<string, unknown>)
      : null;
  const managedSource =
    metadata?.managedSource && typeof metadata.managedSource === 'object'
      ? (metadata.managedSource as Record<string, unknown>)
      : null;
  const sourceUrl =
    (typeof (profile as any)?.importSource?.sourceUrl === 'string'
      ? (profile as any).importSource.sourceUrl
      : '') || (typeof metadata?.sourceUrl === 'string' ? metadata.sourceUrl : '');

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

const isManagedAppProfile = (profile: DesktopAppProfile | null | undefined): boolean =>
  Boolean(
    profile?.settings?.metadata?.managed ||
    (profile ? resolveManagedProfileBadges(profile).length > 0 : false)
  );

export function AppsPage() {
  const { t } = useTypedTranslation();
  const toast = useToast();
  const [profiles, setProfiles] = useState<DesktopAppProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isClosingAllApps, setIsClosingAllApps] = useState(false);

  // Footer save/reset signals
  const [resetSignal, setResetSignal] = useState(0);
  const [saveSignal, setSaveSignal] = useState(0);
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const pendingProfileNavigation = useProfileNavigationStore(state => state.pendingRequest);
  const consumeProfileNavigation = useProfileNavigationStore(state => state.consumeNavigation);

  // Create profile form state
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileDescription, setNewProfileDescription] = useState('');
  const [newProfileAllowedApps, setNewProfileAllowedApps] = useState('');
  const [isCreating, setIsCreating] = useState(false);

  const loadProfiles = useCallback(async () => {
    try {
      setLoading(true);

      const result = await p1_profileTools.profile(
        { profile: 'desktop', action: 'list' as const },
        'Loading desktop app profiles'
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to load profiles');
      }

      const data = result.data as { profiles?: DesktopAppProfile[] } | undefined;
      const profileList = data?.profiles ?? [];

      // Add tags for display
      const profileItems: DesktopAppProfile[] = profileList.map(profile => {
        const isFullAccess = profile.settings?.securitySettings?.allowedAppIds?.includes('*');
        const isManaged = profile.settings?.metadata?.managed === true;
        const managedBadges = resolveManagedProfileBadges(profile);

        return {
          ...profile,
          name: stripImportedPrefix(profile.name) || profile.name,
          tags: [
            ...managedBadges.map((badge, index) => ({
              id: `managed-scope-${profile.id}-${index}`,
              name: badge,
              color: 'bg-cyan-900/30 text-cyan-200',
            })),
            ...(isManaged
              ? [{ id: 'managed', name: t('profiles.apps.system'), color: 'sky' }]
              : []),
            ...(isFullAccess
              ? [{ id: 'full', name: t('profiles.apps.fullAccess'), color: 'emerald' }]
              : []),
          ],
        };
      });

      const managedNames = new Set(
        profileItems
          .filter(profile => resolveManagedProfileBadges(profile).length > 0)
          .map(profile => stripImportedPrefix(profile.name).toLowerCase())
      );
      const dedupedProfileItems = profileItems.filter(profile => {
        const normalizedName = stripImportedPrefix(profile.name).toLowerCase();
        const isManagedProfile = resolveManagedProfileBadges(profile).length > 0;
        const isLegacy = hasImportedPrefix(profile.name) && !isManagedProfile;
        return !(isLegacy && managedNames.has(normalizedName));
      });

      // Sort: managed profiles first, then by name
      dedupedProfileItems.sort((a, b) => {
        const aManaged = a.settings?.metadata?.managed === true;
        const bManaged = b.settings?.metadata?.managed === true;
        if (aManaged && !bManaged) return -1;
        if (!aManaged && bManaged) return 1;
        return a.name.localeCompare(b.name);
      });

      setProfiles(dedupedProfileItems);

      // Preserve selection if profile still exists
      setSelectedProfileId(prev => {
        if (prev && dedupedProfileItems.some(p => p.id === prev)) {
          return prev;
        }
        return null;
      });
    } catch (error) {
      console.error('Failed to load desktop app profiles:', error);
      setProfiles([]);
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    loadProfiles();
  }, [loadProfiles]);

  useEffect(() => {
    if (loading) {
      return;
    }
    const request = pendingProfileNavigation;
    if (!request || request.type !== 'desktop') {
      return;
    }

    setSelectedProfileId(request.profileId);
    consumeProfileNavigation();
  }, [consumeProfileNavigation, loading, pendingProfileNavigation, profiles]);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await loadProfiles();
    setIsRefreshing(false);
  }, [loadProfiles]);

  const selectedProfile = profiles.find(p => p.id === selectedProfileId) || null;
  const isManaged = isManagedAppProfile(selectedProfile);

  // Filter profiles by search query
  const filteredProfiles = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      return profiles;
    }

    return profiles.filter(profile => {
      const searchableText = [profile.name, profile.description].join(' ').toLowerCase();
      return searchableText.includes(query);
    });
  }, [profiles, searchQuery]);

  const filters: FilterPill[] = [
    { id: 'all', label: t('common.action.all'), count: filteredProfiles.length },
  ];

  // Group profiles
  const profileSections = useMemo(() => {
    const managed: DesktopAppProfile[] = [];
    const custom: DesktopAppProfile[] = [];

    for (const profile of filteredProfiles) {
      if (isManagedAppProfile(profile)) {
        managed.push(profile);
      } else {
        custom.push(profile);
      }
    }

    const sections = [];
    if (managed.length > 0) {
      sections.push({ id: 'system', label: t('profiles.apps.systemDefaults'), items: managed });
    }
    if (custom.length > 0) {
      sections.push({ id: 'custom', label: t('profiles.apps.customProfiles'), items: custom });
    }

    return sections;
  }, [filteredProfiles, t]);

  const handleDeleteProfile = useCallback(async () => {
    if (!selectedProfile) return;

    if (isManaged) {
      toast.error(t('profiles.status.cannotDeleteManaged'));
      return;
    }

    if (!confirm(t('profiles.apps.confirmDelete', { name: selectedProfile.name }))) {
      return;
    }

    try {
      setIsDeleting(true);
      const result = await p1_profileTools.profile(
        {
          profile: 'desktop',
          action: 'delete',
          args: { profileId: selectedProfile.id },
        },
        'Deleting desktop app profile'
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to delete profile');
      }

      toast.success(t('profiles.status.profileDeleted', { name: selectedProfile.name }));
      setSelectedProfileId(null);
      await loadProfiles();
    } catch (error) {
      console.error('Failed to delete profile:', error);
      toast.error(t('profiles.status.deleteFailed'));
    } finally {
      setIsDeleting(false);
    }
  }, [selectedProfile, isManaged, loadProfiles, toast, t]);

  const handleCreateProfile = useCallback(async () => {
    if (!newProfileName.trim()) {
      toast.error(t('profiles.status.nameRequired'));
      return;
    }

    const allowedAppIds = newProfileAllowedApps
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);

    if (allowedAppIds.length === 0) {
      toast.error(t('profiles.status.appIdRequired'));
      return;
    }

    try {
      setIsCreating(true);
      if (shouldRequireTouchId()) {
        const auth = await requireTouchId('Create app profile');
        if (!auth.success) {
          throw new Error(t('common.error.touchIdRequired'));
        }
      }
      const result = await p1_profileTools.profile(
        {
          profile: 'desktop',
          action: 'create',
          args: {
            name: newProfileName.trim(),
            description: newProfileDescription.trim(),
            allowedAppIds,
          },
        },
        'Creating desktop app profile'
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to create profile');
      }

      toast.success(t('profiles.status.profileCreated', { name: newProfileName }));
      setShowCreateModal(false);
      setNewProfileName('');
      setNewProfileDescription('');
      setNewProfileAllowedApps('');
      await loadProfiles();
    } catch (error) {
      console.error('Failed to create profile:', error);
      toast.error(t('profiles.status.createFailed'));
    } finally {
      setIsCreating(false);
    }
  }, [newProfileName, newProfileDescription, newProfileAllowedApps, loadProfiles, toast, t]);

  const handleUpdateProfile = useCallback(
    async (
      profileId: string,
      details: { name: string; description: string; categories: string[] }
    ) => {
      if (shouldRequireTouchId()) {
        const auth = await requireTouchId('Save app profile');
        if (!auth.success) {
          throw new Error(t('common.error.touchIdRequired'));
        }
      }
      const result = await p1_profileTools.profile(
        {
          profile: 'desktop',
          action: 'update',
          args: {
            profileId,
            name: details.name,
            description: details.description,
            settings: {
              ...(selectedProfile?.settings || {}),
              metadata: {
                ...(selectedProfile?.settings?.metadata || {}),
                categories: details.categories,
              },
            },
          },
        },
        'Updating desktop app profile'
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to update profile');
      }

      await loadProfiles();
    },
    [loadProfiles, selectedProfile?.settings, t]
  );

  const handleCloseAllApps = useCallback(async () => {
    try {
      setIsClosingAllApps(true);

      if (selectedProfileId) {
        // Close app resources for the selected profile
        const result = await p1_profileTools.profile(
          {
            profile: 'desktop',
            action: 'close_resources',
            args: { profileId: selectedProfileId },
          },
          'Closing desktop app profile resources'
        );
        if (!result.success) {
          throw new Error(result.error || 'Failed to close resources');
        }
      } else {
        // Close resources for all profiles
        for (const profile of profiles) {
          await p1_profileTools
            .profile(
              {
                profile: 'desktop',
                action: 'close_resources',
                args: { profileId: profile.id },
              },
              'Closing desktop app profile resources'
            )
            .catch((error: unknown) => {
              console.warn(`Failed to close apps for profile ${profile.id}:`, error);
            });
        }
      }

      toast.success(t('profiles.status.allAppsClosed'));
      setShowSettingsModal(false);
    } catch (error) {
      console.error('Failed to close all apps:', error);
      toast.error(t('profiles.status.closeAppsFailed'));
    } finally {
      setIsClosingAllApps(false);
    }
  }, [selectedProfileId, profiles, toast, t]);

  // Wrapper component for the Sessions tab
  const SessionsTabContent = useCallback(
    ({ item }: { item: DesktopAppProfile }) => {
      const allowedAppIds = item.settings?.securitySettings?.allowedAppIds || [];
      return (
        <SessionHistoryTab
          sessionType="desktop"
          profileId={item.id}
          appIds={allowedAppIds}
          isActive={item.isActive}
          usageStats={item.usageStats}
          onProfileStateChange={loadProfiles}
        />
      );
    },
    [loadProfiles]
  );

  const tabs: TabConfig[] = useMemo(
    () => [
      {
        id: 'details',
        label: t('profiles.apps.tabs.details'),
        icon: <Info size={16} />,
        component: ProfileInfoTab,
        additionalProps: {
          onUpdateProfile: handleUpdateProfile,
          onDirtyChange: setIsDirty,
          onSavingChange: setIsSaving,
          resetSignal,
          saveSignal,
          disabled: isManaged,
        },
      },
      {
        id: 'sessions',
        label: t('profiles.apps.tabs.sessions'),
        icon: <Clock size={16} />,
        component: SessionsTabContent,
      },
      {
        id: 'security',
        label: t('profiles.apps.tabs.appAccess'),
        icon: <Shield size={16} />,
        component: AppAccessSettingsTab,
        additionalProps: {
          onUpdate: loadProfiles,
          onDirtyChange: setIsDirty,
          onSavingChange: setIsSaving,
          resetSignal,
          saveSignal,
          disabled: isManaged,
        },
      },
    ],
    [handleUpdateProfile, isManaged, loadProfiles, resetSignal, saveSignal, SessionsTabContent, t]
  );

  // Header actions (empty - all actions in footer now)
  const actions: {
    id: string;
    label: string;
    variant: 'primary' | 'secondary';
    icon: React.ReactNode;
    loading?: boolean;
    onClick: () => void;
  }[] = [];

  const handleFooterReset = useCallback(() => {
    setResetSignal(prev => prev + 1);
  }, []);

  const handleFooterSave = useCallback(() => {
    setSaveSignal(prev => prev + 1);
  }, []);

  const footerLeftActions: FooterAction[] = selectedProfile
    ? [
        {
          id: 'reset',
          label: t('common.action.resetChanges'),
          variant: 'secondary',
          icon: <RotateCcw size={16} />,
          onClick: handleFooterReset,
          disabled: !isDirty || isSaving || isManaged,
        },
        {
          id: 'delete',
          label: isDeleting ? t('common.status.deleting') : t('profiles.apps.deleteProfile'),
          variant: 'danger',
          icon: <Trash2 size={16} />,
          onClick: () => {
            void handleDeleteProfile();
          },
          disabled: isManaged || isSaving || isDeleting,
        },
        {
          id: 'save',
          label: isSaving ? t('common.status.saving') : t('common.action.saveChanges'),
          variant: 'primary',
          icon: <Save size={16} />,
          onClick: handleFooterSave,
          disabled: !isDirty || isSaving || isManaged,
        },
      ]
    : [];

  return (
    <div className="flex h-full flex-col">
      <SearchListLayout selectedId={selectedProfileId} onBack={() => setSelectedProfileId(null)}>
        <SearchList
          headerActions={
            <div className="flex items-center gap-1">
              <button
                onClick={() => setShowCreateModal(true)}
                className="p-1.5 text-slate-500 hover:text-slate-300 hover:bg-slate-700 rounded transition-colors"
                title={t('profiles.apps.createProfile')}
              >
                <Plus size={16} />
              </button>
              <button
                onClick={handleRefresh}
                disabled={isRefreshing || loading}
                className="p-1.5 text-slate-500 hover:text-slate-300 hover:bg-slate-700 rounded transition-colors disabled:opacity-50"
                title={t('common.action.refresh')}
              >
                <RefreshCw size={16} className={isRefreshing ? 'animate-spin' : ''} />
              </button>
              <button
                onClick={() => setShowSettingsModal(true)}
                className="p-1.5 text-neutral-400 hover:text-neutral-600 dark:text-neutral-500 dark:hover:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded transition-colors"
                title={t('profiles.apps.appSettings')}
              >
                <Settings size={16} />
              </button>
            </div>
          }
          sections={profileSections}
          selectedId={selectedProfileId}
          onSelect={setSelectedProfileId}
          loading={loading}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder={t('profiles.apps.searchPlaceholder')}
          filters={filters}
          activeFilter="all"
          onFilterChange={() => {}}
          pageTitle={t('profiles.apps.pageTitle')}
          pageDescription={t('profiles.apps.pageDescription')}
          emptyStateTitle={t('profiles.apps.emptyStateTitle')}
          emptyStateDescription={t('profiles.apps.emptyStateDescription')}
          noResultsTitle={t('profiles.apps.noResultsTitle')}
          noResultsDescription={t('profiles.apps.noResultsDescription')}
        />

        <DetailView
          item={selectedProfile}
          tabs={tabs}
          actions={actions}
          title={stripImportedPrefix(selectedProfile?.name) || t('profiles.apps.profileDetails')}
          subtitle={isManaged ? t('profiles.apps.systemDefault') : t('profiles.apps.customProfile')}
          emptyStateTitle={t('profiles.apps.selectProfile')}
          emptyStateDescription={t('profiles.apps.selectProfileDescription')}
          onBack={() => setSelectedProfileId(null)}
          footerLeftActions={footerLeftActions}
        />
      </SearchListLayout>

      <Dialog
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        title={t('profiles.apps.createAppProfile')}
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400 mb-1">
              {t('profiles.apps.profileNameLabel')}
            </label>
            <input
              type="text"
              value={newProfileName}
              onChange={e => setNewProfileName(e.target.value)}
              placeholder={t('profiles.apps.profileNamePlaceholder')}
              className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400 mb-1">
              {t('profiles.apps.descriptionLabel')}
            </label>
            <textarea
              value={newProfileDescription}
              onChange={e => setNewProfileDescription(e.target.value)}
              placeholder={t('profiles.apps.descriptionPlaceholder')}
              rows={2}
              className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100 resize-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400 mb-1">
              {t('profiles.apps.allowedAppIdsLabel')}
            </label>
            <input
              type="text"
              value={newProfileAllowedApps}
              onChange={e => setNewProfileAllowedApps(e.target.value)}
              placeholder={t('profiles.apps.allowedAppIdsPlaceholder')}
              className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
            />
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              {t('profiles.apps.allowedAppIdsHint')}
            </p>
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setShowCreateModal(false)}
              className="rounded-xl border border-neutral-300 dark:border-slate-600 px-4 py-2 text-sm font-medium text-neutral-600 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-slate-700 transition-colors duration-200"
            >
              {t('common.action.cancel')}
            </button>
            <button
              type="button"
              onClick={handleCreateProfile}
              disabled={isCreating || !newProfileName.trim() || !newProfileAllowedApps.trim()}
              className="rounded-xl bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500 transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isCreating ? t('common.status.creating') : t('profiles.apps.createProfile')}
            </button>
          </div>
        </div>
      </Dialog>

      {/* Settings Modal */}
      <Dialog
        isOpen={showSettingsModal}
        onClose={() => setShowSettingsModal(false)}
        title={t('profiles.apps.appSettings')}
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-neutral-200 dark:border-slate-700/60 p-4">
            <h4 className="text-sm font-medium text-neutral-900 dark:text-white mb-2">
              {t('profiles.apps.closeAllApps')}
            </h4>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mb-3">
              {selectedProfileId
                ? t('profiles.apps.closeAllAppsDescriptionProfile')
                : t('profiles.apps.closeAllAppsDescriptionAll')}
            </p>
            <button
              type="button"
              onClick={handleCloseAllApps}
              disabled={isClosingAllApps}
              className="w-full rounded-xl bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-500 transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isClosingAllApps ? t('common.status.closing') : t('profiles.apps.closeAllApps')}
            </button>
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="button"
              onClick={() => setShowSettingsModal(false)}
              className="rounded-xl border border-neutral-300 dark:border-slate-600 px-4 py-2 text-sm font-medium text-neutral-600 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-slate-700 transition-colors duration-200"
            >
              {t('common.action.close')}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
