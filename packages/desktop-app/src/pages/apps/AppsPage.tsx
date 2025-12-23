import { useCallback, useEffect, useMemo, useState } from 'react';

import { Clock, Info, Plus, RefreshCw, RotateCcw, Save, Settings, Shield, Trash2 } from 'lucide-react';

import { Dialog } from '../../components/Dialog';
import {
  BaseListItem,
  DetailView,
  FilterPill,
  type FooterAction,
  SearchList,
  SearchListLayout,
  TabConfig,
} from '../../components/layouts';
import { systemTools } from '../../generated/tool-client';
import { useToast } from '../../hooks/useToast';
import { SessionHistoryTab } from '../../components/shared/SessionHistoryTab';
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

export function AppsPage() {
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

  // Create profile form state
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileDescription, setNewProfileDescription] = useState('');
  const [newProfileAllowedApps, setNewProfileAllowedApps] = useState('');
  const [isCreating, setIsCreating] = useState(false);

  const loadProfiles = useCallback(async () => {
    try {
      setLoading(true);

      const result = await systemTools.desktopProfile(
        { action: 'list' as const },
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

        return {
          ...profile,
          tags: [
            ...(isManaged ? [{ id: 'managed', name: 'System', color: 'sky' }] : []),
            ...(isFullAccess ? [{ id: 'full', name: 'Full Access', color: 'emerald' }] : []),
          ],
        };
      });

      // Sort: managed profiles first, then by name
      profileItems.sort((a, b) => {
        const aManaged = a.settings?.metadata?.managed === true;
        const bManaged = b.settings?.metadata?.managed === true;
        if (aManaged && !bManaged) return -1;
        if (!aManaged && bManaged) return 1;
        return a.name.localeCompare(b.name);
      });

      setProfiles(profileItems);

      // Preserve selection if profile still exists
      setSelectedProfileId(prev => {
        if (prev && profileItems.some(p => p.id === prev)) {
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
  }, []);

  useEffect(() => {
    loadProfiles();
  }, [loadProfiles]);

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await loadProfiles();
    setIsRefreshing(false);
  }, [loadProfiles]);

  const selectedProfile = profiles.find(p => p.id === selectedProfileId) || null;
  const isManaged = selectedProfile?.settings?.metadata?.managed === true;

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

  const filters: FilterPill[] = [{ id: 'all', label: 'All', count: filteredProfiles.length }];

  // Group profiles
  const profileSections = useMemo(() => {
    const managed: DesktopAppProfile[] = [];
    const custom: DesktopAppProfile[] = [];

    for (const profile of filteredProfiles) {
      if (profile.settings?.metadata?.managed) {
        managed.push(profile);
      } else {
        custom.push(profile);
      }
    }

    const sections = [];
    if (managed.length > 0) {
      sections.push({ id: 'system', label: 'System Defaults', items: managed });
    }
    if (custom.length > 0) {
      sections.push({ id: 'custom', label: 'Custom Profiles', items: custom });
    }

    return sections;
  }, [filteredProfiles]);

  const handleDeleteProfile = useCallback(async () => {
    if (!selectedProfile) return;

    if (isManaged) {
      toast.error('Cannot delete system-managed profiles');
      return;
    }

    if (!confirm(`Are you sure you want to delete "${selectedProfile.name}"?`)) {
      return;
    }

    try {
      setIsDeleting(true);
      const result = await systemTools.desktopProfile(
        { action: 'delete', profileId: selectedProfile.id },
        'Deleting desktop app profile'
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to delete profile');
      }

      toast.success(`Profile "${selectedProfile.name}" deleted`);
      setSelectedProfileId(null);
      await loadProfiles();
    } catch (error) {
      console.error('Failed to delete profile:', error);
      toast.error(`Failed to delete profile`);
    } finally {
      setIsDeleting(false);
    }
  }, [selectedProfile, isManaged, loadProfiles, toast]);

  const handleCreateProfile = useCallback(async () => {
    if (!newProfileName.trim()) {
      toast.error('Profile name is required');
      return;
    }

    const allowedAppIds = newProfileAllowedApps
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);

    if (allowedAppIds.length === 0) {
      toast.error('At least one allowed app ID is required (e.g., "*" for all)');
      return;
    }

    try {
      setIsCreating(true);
      const result = await systemTools.desktopProfile(
        {
          action: 'create',
          name: newProfileName.trim(),
          description: newProfileDescription.trim(),
          allowedAppIds,
        },
        'Creating desktop app profile'
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to create profile');
      }

      toast.success(`Profile "${newProfileName}" created`);
      setShowCreateModal(false);
      setNewProfileName('');
      setNewProfileDescription('');
      setNewProfileAllowedApps('');
      await loadProfiles();
    } catch (error) {
      console.error('Failed to create profile:', error);
      toast.error('Failed to create profile');
    } finally {
      setIsCreating(false);
    }
  }, [newProfileName, newProfileDescription, newProfileAllowedApps, loadProfiles, toast]);

  const handleUpdateProfile = useCallback(
    async (
      profileId: string,
      details: { name: string; description: string; categories: string[] }
    ) => {
      const result = await systemTools.desktopProfile(
        {
          action: 'update',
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
        'Updating desktop app profile'
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to update profile');
      }

      await loadProfiles();
    },
    [loadProfiles, selectedProfile?.settings]
  );

  const handleCloseAllApps = useCallback(async () => {
    try {
      setIsClosingAllApps(true);

      if (selectedProfileId) {
        // Close app resources for the selected profile
        const result = await systemTools.desktopProfile(
          { action: 'close_resources', profileId: selectedProfileId },
          'Closing desktop app profile resources'
        );
        if (!result.success) {
          throw new Error(result.error || 'Failed to close resources');
        }
      } else {
        // Close resources for all profiles
        for (const profile of profiles) {
          await systemTools.desktopProfile(
            { action: 'close_resources', profileId: profile.id },
            'Closing desktop app profile resources'
          ).catch((error: unknown) => {
            console.warn(`Failed to close apps for profile ${profile.id}:`, error);
          });
        }
      }

      toast.success('All app sessions closed successfully');
      setShowSettingsModal(false);
    } catch (error) {
      console.error('Failed to close all apps:', error);
      toast.error('Failed to close all app sessions');
    } finally {
      setIsClosingAllApps(false);
    }
  }, [selectedProfileId, profiles, toast]);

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
        label: 'Details',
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
        label: 'Sessions',
        icon: <Clock size={16} />,
        component: SessionsTabContent,
      },
      {
        id: 'security',
        label: 'App Access',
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
    [handleUpdateProfile, isManaged, loadProfiles, resetSignal, saveSignal, SessionsTabContent]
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
          label: 'Reset Changes',
          variant: 'secondary',
          icon: <RotateCcw size={16} />,
          onClick: handleFooterReset,
          disabled: !isDirty || isSaving || isManaged,
        },
        {
          id: 'delete',
          label: isDeleting ? 'Deleting...' : 'Delete Profile',
          variant: 'danger',
          icon: <Trash2 size={16} />,
          onClick: () => {
            void handleDeleteProfile();
          },
          disabled: isManaged || isSaving || isDeleting,
        },
        {
          id: 'save',
          label: isSaving ? 'Saving...' : 'Save Changes',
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
                title="Create Profile"
              >
                <Plus size={16} />
              </button>
              <button
                onClick={handleRefresh}
                disabled={isRefreshing || loading}
                className="p-1.5 text-slate-500 hover:text-slate-300 hover:bg-slate-700 rounded transition-colors disabled:opacity-50"
                title="Refresh"
              >
                <RefreshCw size={16} className={isRefreshing ? 'animate-spin' : ''} />
              </button>
              <button
                onClick={() => setShowSettingsModal(true)}
                className="p-1.5 text-neutral-400 hover:text-neutral-600 dark:text-neutral-500 dark:hover:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded transition-colors"
                title="App Settings"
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
          searchPlaceholder="Search profiles..."
          filters={filters}
          activeFilter="all"
          onFilterChange={() => {}}
          pageTitle="Apps"
          pageDescription="Desktop app profiles for agent access control"
          emptyStateTitle="No profiles found"
          emptyStateDescription="Create a profile to control which apps agents can access"
          noResultsTitle="No profiles match your search"
          noResultsDescription="Try a different search term"
        />

        <DetailView
          item={selectedProfile}
          tabs={tabs}
          actions={actions}
          title={selectedProfile?.name || 'Profile Details'}
          subtitle={isManaged ? 'System Default' : 'Custom Profile'}
          emptyStateTitle="Select a profile"
          emptyStateDescription="Choose a profile to view its settings"
          onBack={() => setSelectedProfileId(null)}
          footerLeftActions={footerLeftActions}
        />
      </SearchListLayout>

      <Dialog
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        title="Create App Profile"
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400 mb-1">
              Profile Name *
            </label>
            <input
              type="text"
              value={newProfileName}
              onChange={e => setNewProfileName(e.target.value)}
              placeholder="e.g., Finance Apps Only"
              className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400 mb-1">
              Description
            </label>
            <textarea
              value={newProfileDescription}
              onChange={e => setNewProfileDescription(e.target.value)}
              placeholder="Describe what this profile is for..."
              rows={2}
              className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100 resize-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400 mb-1">
              Allowed App IDs *
            </label>
            <input
              type="text"
              value={newProfileAllowedApps}
              onChange={e => setNewProfileAllowedApps(e.target.value)}
              placeholder="browser, com.apple.Safari, * (for all)"
              className="w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100"
            />
            <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              Comma-separated list. Use "*" for full access or bundle IDs
              like "com.apple.Safari"
            </p>
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setShowCreateModal(false)}
              className="rounded-xl border border-neutral-300 dark:border-slate-600 px-4 py-2 text-sm font-medium text-neutral-600 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-slate-700 transition-colors duration-200"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleCreateProfile}
              disabled={isCreating || !newProfileName.trim() || !newProfileAllowedApps.trim()}
              className="rounded-xl bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-500 transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isCreating ? 'Creating...' : 'Create Profile'}
            </button>
          </div>
        </div>
      </Dialog>

      {/* Settings Modal */}
      <Dialog
        isOpen={showSettingsModal}
        onClose={() => setShowSettingsModal(false)}
        title="App Settings"
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-neutral-200 dark:border-slate-700/60 p-4">
            <h4 className="text-sm font-medium text-neutral-900 dark:text-white mb-2">
              Close All Apps
            </h4>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mb-3">
              Close all apps that were opened by agents
              {selectedProfileId ? ' for this profile' : ' across all profiles'}.
            </p>
            <button
              type="button"
              onClick={handleCloseAllApps}
              disabled={isClosingAllApps}
              className="w-full rounded-xl bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-500 transition-colors duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isClosingAllApps ? 'Closing...' : 'Close All Apps'}
            </button>
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="button"
              onClick={() => setShowSettingsModal(false)}
              className="rounded-xl border border-neutral-300 dark:border-slate-600 px-4 py-2 text-sm font-medium text-neutral-600 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-slate-700 transition-colors duration-200"
            >
              Close
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
