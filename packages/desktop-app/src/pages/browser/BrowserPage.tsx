import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { SessionConversation } from '@aglit-ai/types';
import { Edit3, Globe, History, Info, RotateCcw, Settings, Shield, Sparkles, Trash2 } from 'lucide-react';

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
import { AgentSessionDialog } from '../../components/AgentSessionDialog';
import api from '../../hooks/api';
import { useToast } from '../../hooks/useToast';
import { ProfileInfoTab } from './components/tabs/ProfileInfoTab';
import { SecuritySettingsTab } from './components/tabs/SecuritySettingsTab';
import { SessionHistoryTab } from './components/tabs/SessionHistoryTab';

// Browser security settings interface
interface BrowserSecuritySettings {
  allowedOrigins?: string[];
  blockedOrigins?: string[];
}

// Browser Profile interface extending BaseListItem
interface BrowserProfile extends BaseListItem {
  isDefault?: boolean;
  categories?: string[];
  settings?: {
    securitySettings?: BrowserSecuritySettings;
    metadata?: Record<string, any>;
    [key: string]: any;
  };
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

const normalizeProfile = (profile: BrowserProfile): BrowserProfile => ({
  ...profile,
  categories: deriveCategories(profile),
});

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

export function BrowserPage() {
  const toast = useToast();
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileDescription, setNewProfileDescription] = useState('');
  const [launchingProfiles, setLaunchingProfiles] = useState<Set<string>>(new Set());
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [isClosingAllBrowsers, setIsClosingAllBrowsers] = useState(false);
  const [editingProfile, setEditingProfile] = useState<BrowserProfile | null>(null);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editProfileName, setEditProfileName] = useState('');
  const [editProfileDescription, setEditProfileDescription] = useState('');
  const [editProfileCategory, setEditProfileCategory] = useState('');
  const [newProfileCategory, setNewProfileCategory] = useState('');
  const [profileInfoDirty, setProfileInfoDirty] = useState(false);
  const [securityDirty, setSecurityDirty] = useState(false);
  const [profileInfoSaving, setProfileInfoSaving] = useState(false);
  const [securitySaving, setSecuritySaving] = useState(false);
  const [profileSaveSignal, setProfileSaveSignal] = useState(0);
  const [securitySaveSignal, setSecuritySaveSignal] = useState(0);
  const [resetSignal, setResetSignal] = useState(0);
  const [showEnhanceSessionDialog, setShowEnhanceSessionDialog] = useState(false);
  const [enhanceSessionProvider, setEnhanceSessionProvider] = useState<SessionProvider>('claude');
  const [enhanceSessionInitialMessage, setEnhanceSessionInitialMessage] = useState('');
  const [enhanceSessionInitialSession, setEnhanceSessionInitialSession] =
    useState<SessionConversation | null>(null);
  const preferredProviderRef = useRef<SessionProvider>('claude');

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
      const searchableText = [
        profile.name,
        profile.description,
        ...(profile.categories || []),
      ]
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
      {
        id: 'history',
        label: 'Sessions',
        icon: <History size={16} />,
        component: SessionHistoryTabContent,
      },
    ],
    [
      handleProfileDetailsUpdate,
      handleProfileInfoDirtyChange,
      handleSecurityDirtyChange,
      loadProfiles,
      resetSignal,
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

  const handleEditProfile = () => {
    if (selectedProfile) {
      setEditingProfile(selectedProfile);
      setEditProfileName(selectedProfile.name);
      setEditProfileDescription(selectedProfile.description || '');
      setEditProfileCategory((selectedProfile.categories || []).join(', '));
      setShowEditModal(true);
    }
  };

  const handleSaveProfile = async () => {
    if (!editingProfile || !editProfileName.trim()) return;

    try {
      const trimmedCategory = editProfileCategory.trim();
      const categories = trimmedCategory
        ? Array.from(
            new Set(
              editProfileCategory
                .split(',')
                .map(token => token.trim())
                .filter(Boolean)
            )
          )
        : [];
      const existingMetadata = editingProfile.settings?.metadata ?? {};
      const nextMetadata = {
        ...existingMetadata,
        categories,
      };

      const response = await api.call<{ profile: BrowserProfile }>({
        method: 'PUT',
        path: '/browser-profiles/:profileId',
        params: { profileId: editingProfile.id },
        body: {
          name: editProfileName.trim(),
          description: editProfileDescription.trim(),
          categories,
          settings: {
            metadata: nextMetadata,
          },
        },
      });

      if (response.profile) {
        // Update profile in local state
        setProfiles(prev =>
          prev
            .map(p => (p.id === editingProfile.id ? normalizeProfile(response.profile) : p))
            .sort((a, b) => a.name.localeCompare(b.name))
        );

        // Close modal and reset form
        setShowEditModal(false);
        setEditingProfile(null);
        setEditProfileName('');
        setEditProfileDescription('');
        setEditProfileCategory('');

        toast.success('Browser profile saved successfully');
        console.log('✅ Browser profile updated successfully:', response.profile.name);
      }
    } catch (error) {
      console.error('Failed to update browser profile:', error);
      // TODO: Show error notification to user
    }
  };

  const handleCreateProfile = async () => {
    if (!newProfileName.trim()) return;

    try {
      const categories = Array.from(
        new Set(
          newProfileCategory
            .split(',')
            .map(token => token.trim())
            .filter(Boolean)
        )
      );
      const metadata = { categories };
      const response = await api.call<{ profile: BrowserProfile }>({
        method: 'POST',
        path: '/browser-profiles',
        body: {
          name: newProfileName.trim(),
          description: newProfileDescription.trim(),
          categories,
          settings: {
            metadata,
          },
        },
      });

      if (response.profile) {
        // Add new profile to local state and sort by name
        setProfiles(prev => {
          const newProfiles = [normalizeProfile(response.profile), ...prev];
          newProfiles.sort((a, b) => a.name.localeCompare(b.name));
          return newProfiles;
        });

        // Select the new profile
        setSelectedProfileId(response.profile.id);

        // Close modal and reset form
        setShowCreateModal(false);
        setNewProfileName('');
        setNewProfileDescription('');
        setNewProfileCategory('');

        toast.success('Browser profile created successfully');
        console.log('✅ Browser profile created successfully:', response.profile.name);
      }
    } catch (error) {
      console.error('Failed to create browser profile:', error);
      // TODO: Show error notification to user
    }
  };

  const handleDeleteProfile = async () => {
    if (!selectedProfile) return;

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
        // TODO: Show error notification to user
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
        {
          id: 'enhance',
          label: 'Enhance',
          variant: 'secondary',
          icon: <Sparkles size={16} />,
          onClick: () => {
            void handleEnhanceProfile();
          },
          onPhraseClick: phrase => {
            void handleEnhanceProfile(phrase.phrase);
          },
          examplePhrases: [
            { phrase: 'Restrict this profile to *.company.com only.', safeForAutoLaunch: true },
            { phrase: 'Allow docs.google.com and drive.google.com as trusted origins.' },
            { phrase: 'Document how this profile should be used and validated.' },
          ],
        },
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

  const fetchPreferredProvider = useCallback(async (): Promise<SessionProvider> => {
    try {
      const response = await api.call<{
        success: boolean;
        settings: { llmProvider?: 'anthropic' | 'openai' };
      }>({
        method: 'GET',
        path: '/system/user-settings',
      });

      if (response.success && response.settings.llmProvider) {
        const resolved = response.settings.llmProvider === 'anthropic' ? 'claude' : 'codex';
        if (preferredProviderRef.current !== resolved) {
          preferredProviderRef.current = resolved;
          setEnhanceSessionProvider(resolved);
        }
        return resolved;
      }

      return preferredProviderRef.current;
    } catch (error) {
      console.error('❌ [BrowserPage] Failed to resolve preferred provider:', error);
      return preferredProviderRef.current;
    }
  }, []);

  useEffect(() => {
    void fetchPreferredProvider();
  }, [fetchPreferredProvider]);

  const handleEnhanceProfile = useCallback(
    async (userInstruction?: string) => {
      if (!selectedProfile) {
        toast.error('Select a browser profile to enhance first.');
        return;
      }

      try {
        const prompt = buildBrowserProfileEnhancementPrompt(selectedProfile, userInstruction);
        const provider = await fetchPreferredProvider();

        setEnhanceSessionInitialSession(null);
        setEnhanceSessionInitialMessage(prompt);
        setEnhanceSessionProvider(provider);
        setShowEnhanceSessionDialog(true);
      } catch (error) {
        console.error('Failed to prepare browser profile enhancement session:', error);
        toast.error('Unable to start enhancement session. Please try again.');
      }
    },
    [buildBrowserProfileEnhancementPrompt, fetchPreferredProvider, selectedProfile, toast]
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
            name: '1p_close_browser',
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

  // Custom list item renderer to include browser-specific icon
  const renderListItem = useCallback(
    (item: BrowserProfile, isSelected: boolean, onClick: () => void) => (
      <div
        onClick={onClick}
        className={`relative px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
          isSelected
            ? 'sidebar-selected text-white shadow-lg'
            : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
        }`}
      >
        <div className="flex items-start gap-3 pr-6">
          <div
            className={`p-2 rounded-lg ${
              isSelected
                ? 'bg-white/15 text-white'
                : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
            }`}
          >
            <Globe className="w-5 h-5" />
          </div>
          <div className="flex-1 min-w-0">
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
            {item.categories && item.categories.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {item.categories.map(category => (
                  <span
                    key={`${item.id}-${category}`}
                    className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      isSelected
                        ? 'bg-white/15 text-white'
                        : 'bg-neutral-100 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-200'
                    }`}
                  >
                    {category}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    ),
    []
  );

  return (
    <div className="h-full">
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
          onCreateAction={() => setShowCreateModal(true)}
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
          quickActions={
            selectedProfile && !isDefaultProfile(selectedProfile)
              ? [
                  {
                    id: 'edit-profile',
                    icon: <Edit3 size={14} />,
                    onClick: handleEditProfile,
                    title: 'Edit profile',
                  },
                ]
              : []
          }
          subtitle={
            selectedProfile
              ? selectedProfile.description || 'Add context so teammates know when to use this profile.'
              : undefined
          }
          emptyStateTitle="Select a browser profile to view details"
          emptyStateDescription="Create a new profile or choose one from the list"
          footerLeftActions={leftFooterActions}
          footerRightActions={rightFooterActions}
        />
      </TwoPaneLayout>

      {/* Create Profile Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-neutral-800 rounded-lg p-6 w-96 max-w-md mx-4">
            <h3 className="text-lg font-semibold mb-4 text-neutral-900 dark:text-neutral-100">
              Create Browser Profile
            </h3>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1 text-neutral-900 dark:text-neutral-100">
                  Profile Name
                </label>
                <input
                  type="text"
                  value={newProfileName}
                  onChange={e => setNewProfileName(e.target.value)}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100"
                  placeholder="Enter profile name"
                  autoFocus
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1 text-neutral-900 dark:text-neutral-100">
                  Description (Optional)
                </label>
                <textarea
                  value={newProfileDescription}
                  onChange={e => setNewProfileDescription(e.target.value)}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100"
                  placeholder="Brief description of this profile"
                  rows={3}
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1 text-neutral-900 dark:text-neutral-100">
                  Categories (Optional)
                </label>
                <input
                  type="text"
                  value={newProfileCategory}
                  onChange={e => setNewProfileCategory(e.target.value)}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100"
                  placeholder="Managed, Production"
                />
              </div>
            </div>

            <div className="flex justify-end gap-3 mt-6">
              <button
                onClick={() => {
                  setShowCreateModal(false);
                  setNewProfileName('');
                  setNewProfileDescription('');
                  setNewProfileCategory('');
                }}
                className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleCreateProfile}
                disabled={!newProfileName.trim()}
                className="px-4 py-2 text-sm font-medium text-white bg-sky-600 hover:bg-sky-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors"
              >
                Create Profile
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Profile Modal */}
      {showEditModal && editingProfile && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-neutral-800 rounded-lg p-6 w-96 max-w-md mx-4">
            <h3 className="text-lg font-semibold mb-4 text-neutral-900 dark:text-neutral-100">
              Edit Browser Profile
            </h3>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1 text-neutral-900 dark:text-neutral-100">
                  Profile Name
                </label>
                <input
                  type="text"
                  value={editProfileName}
                  onChange={e => setEditProfileName(e.target.value)}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100"
                  placeholder="Enter profile name"
                  autoFocus
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1 text-neutral-900 dark:text-neutral-100">
                  Description (Optional)
                </label>
                <textarea
                  value={editProfileDescription}
                  onChange={e => setEditProfileDescription(e.target.value)}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100"
                  placeholder="Brief description of this profile"
                  rows={3}
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1 text-neutral-900 dark:text-neutral-100">
                  Category (Optional)
                </label>
                <input
                  type="text"
                  value={editProfileCategory}
                  onChange={e => setEditProfileCategory(e.target.value)}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100"
                  placeholder="e.g., Web Dev"
                />
              </div>
            </div>

            <div className="flex justify-end gap-3 mt-6">
              <button
                onClick={() => {
                  setShowEditModal(false);
                  setEditingProfile(null);
                  setEditProfileName('');
                  setEditProfileDescription('');
                  setEditProfileCategory('');
                }}
                className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-lg transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveProfile}
                disabled={!editProfileName.trim()}
                className="px-4 py-2 text-sm font-medium text-white bg-sky-600 hover:bg-sky-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}

      <AgentSessionDialog
        isOpen={showEnhanceSessionDialog}
        onClose={() => {
          setShowEnhanceSessionDialog(false);
          setEnhanceSessionInitialSession(null);
        }}
        agentId={BROWSER_PROFILE_BUILDER_AGENT_ID}
        provider={enhanceSessionProvider}
        initialMessage={enhanceSessionInitialMessage}
        shouldPrefillInitialMessage={false}
        messagePlaceholder="Describe how to adjust this browser profile (e.g., tighten allowed origins or duplicate it for staging)."
        initialSession={enhanceSessionInitialSession}
      />

      {/* Browser Settings Modal */}
      {showSettingsModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-neutral-800 rounded-lg p-6 w-96 max-w-md mx-4">
            <h3 className="text-lg font-semibold mb-4 text-neutral-900 dark:text-neutral-100">
              Browser Settings
            </h3>

            <div className="space-y-4">
              <div className="p-4 bg-neutral-50 dark:bg-neutral-700/50 rounded-lg">
                <h4 className="text-sm font-medium mb-2 text-neutral-900 dark:text-neutral-100">
                  Close All Browser Sessions
                </h4>
                <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-4">
                  This will close all active browser sessions including all forked profile
                  instances. This action cannot be undone.
                </p>
                <button
                  onClick={handleCloseAllBrowsers}
                  disabled={isClosingAllBrowsers}
                  className="w-full px-4 py-2 text-sm font-medium text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg transition-colors flex items-center justify-center gap-2"
                >
                  <Trash2 size={16} />
                  {isClosingAllBrowsers ? 'Closing...' : 'Close All Browsers'}
                </button>
              </div>
            </div>

            <div className="flex justify-end gap-3 mt-6">
              <button
                onClick={() => setShowSettingsModal(false)}
                className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 rounded-lg transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
