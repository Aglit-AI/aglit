import { useCallback, useEffect, useMemo, useState } from 'react';

import { TerminalSecuritySettings } from '@aglit-ai/types';
import { HelpCircle, History, Info, RotateCcw, Shield, Terminal, Trash2 } from 'lucide-react';

import {
  ActionConfig,
  BaseListItem,
  DetailPanel,
  FilterPill,
  type FooterAction,
  ListSidebar,
  PageFooter,
  TabConfig,
  TwoPaneLayout,
} from '../../components/layouts';
import api from '../../hooks/api';
import { useToast } from '../../hooks/useToast';
import { ProfileInfoTab } from './components/tabs/ProfileInfoTab';
import { SecuritySettingsTab } from './components/tabs/SecuritySettingsTab';
import { SessionHistoryTab } from './components/tabs/SessionHistoryTab';

// Terminal Profile interface extending BaseListItem
interface TerminalProfile extends BaseListItem {
  settings?: {
    securitySettings?: TerminalSecuritySettings;
    sandbox?: TerminalSecuritySettings; // legacy fallback
    metadata?: {
      managed?: boolean;
      slug?: string;
    };
  };
}

interface TerminalProfileInfoTabProps {
  item: TerminalProfile;
  onUpdateProfile?: (
    profileId: string,
    details: { name: string; description: string }
  ) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  resetSignal?: number;
  onSavingChange?: (saving: boolean) => void;
  saveSignal?: number;
  disabled?: boolean;
}

interface TerminalSecurityTabProps {
  item: TerminalProfile;
  onUpdateSecurity?: (profileId: string, config: TerminalSecuritySettings) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  resetSignal?: number;
  onSavingChange?: (saving: boolean) => void;
  saveSignal?: number;
  disabled?: boolean;
}

const TerminalProfileInfoTabContent = ({
  item,
  onUpdateProfile,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled,
}: TerminalProfileInfoTabProps) => (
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

const TerminalSecuritySettingsTabContent = ({
  item,
  onUpdateSecurity,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled,
}: TerminalSecurityTabProps) => (
  <SecuritySettingsTab
    item={item}
    onUpdateSecurity={onUpdateSecurity}
    onDirtyChange={onDirtyChange}
    onSavingChange={onSavingChange}
    resetSignal={resetSignal}
    saveSignal={saveSignal}
    disabled={disabled}
  />
);

const TerminalSessionHistoryTabContent = ({ item }: { item: TerminalProfile }) => (
  <SessionHistoryTab item={item} />
);

const DEFAULT_ALLOWED_COMMANDS = [
  'ls',
  'cat',
  'grep',
  'find',
  'mkdir',
  'cp',
  'mv',
  'echo',
  'pwd',
  'head',
  'tail',
  'wc',
  'sort',
  'uniq',
  'touch',
  'file',
  'du',
  'df',
  'claude',
  'codex',
  'aglit',
];

const DEFAULT_SECURITY_CONFIG: TerminalSecuritySettings = {
  allowedReadDirectories: ['${workspace}', '${session}', '/tmp'],
  allowedWriteDirectories: ['${workspace}', '${session}', '/tmp'],
  allowedCommands: [...DEFAULT_ALLOWED_COMMANDS],
};

const profileRequiresDocker = (profile: TerminalProfile | null | undefined): boolean => {
  if (!profile) return false;
  const security = profile.settings?.securitySettings || profile.settings?.sandbox;
  if (!security) return false;

  const commands = Array.isArray(security.allowedCommands) ? security.allowedCommands : [];
  const readDirs = Array.isArray(security.allowedReadDirectories)
    ? security.allowedReadDirectories
    : [];
  const writeDirs = Array.isArray(security.allowedWriteDirectories)
    ? security.allowedWriteDirectories
    : [];

  const hasCommandRestrictions = commands.length > 0 && !commands.includes('*');
  const hasReadRestrictions = readDirs.length > 0 && !readDirs.includes('*');
  const hasWriteRestrictions = writeDirs.length > 0 && !writeDirs.includes('*');

  return hasCommandRestrictions || hasReadRestrictions || hasWriteRestrictions;
};

export function TerminalPage() {
  const [profiles, setProfiles] = useState<TerminalProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileDescription, setNewProfileDescription] = useState('');
  const [newProfileWorkingDir, setNewProfileWorkingDir] = useState('');
  const [securityConfig, setSecurityConfig] = useState<TerminalSecuritySettings>(() => ({
    allowedReadDirectories: [...(DEFAULT_SECURITY_CONFIG.allowedReadDirectories || [])],
    allowedWriteDirectories: [...(DEFAULT_SECURITY_CONFIG.allowedWriteDirectories || [])],
    allowedCommands: [...(DEFAULT_SECURITY_CONFIG.allowedCommands || [])],
  }));
  const [launchingProfiles, setLaunchingProfiles] = useState<Set<string>>(new Set());
  const [executionMode, setExecutionMode] = useState<'container' | 'unrestricted'>('unrestricted');
  const [profileInfoDirty, setProfileInfoDirty] = useState(false);
  const [securityDirty, setSecurityDirty] = useState(false);
  const [profileInfoSaving, setProfileInfoSaving] = useState(false);
  const [securitySaving, setSecuritySaving] = useState(false);
  const [profileSaveSignal, setProfileSaveSignal] = useState(0);
  const [securitySaveSignal, setSecuritySaveSignal] = useState(0);
  const [resetSignal, setResetSignal] = useState(0);
  const [dockerError, setDockerError] = useState<string | null>(null);
  const toast = useToast();

  const loadProfiles = useCallback(async () => {
    try {
      setLoading(true);
      const response = await api.call({ method: 'GET', path: '/terminals/profiles' });
      const profileList = response.profiles || [];
      setProfiles(profileList);

      // Set initial selection
      setSelectedProfileId(prev => {
        if (prev && profileList.some((profile: TerminalProfile) => profile.id === prev)) {
          return prev;
        }
        return profileList.length > 0 ? profileList[0].id : null;
      });
    } catch (error) {
      console.error('Failed to load terminal profiles:', error);
    } finally {
      setLoading(false);
    }
  }, [setLoading, setProfiles, setSelectedProfileId]);

  // Load profiles on component mount and create default containerized profile
  useEffect(() => {
    loadProfiles();
  }, [loadProfiles]);

  const handleCreateProfile = async () => {
    if (!newProfileName.trim()) {
      return;
    }

    try {
      const sanitizedReadDirectories = Array.from(
        new Set(
          (securityConfig.allowedReadDirectories || []).map(dir => dir.trim()).filter(Boolean)
        )
      );

      const sanitizedWriteDirectories = Array.from(
        new Set(
          (securityConfig.allowedWriteDirectories || []).map(dir => dir.trim()).filter(Boolean)
        )
      );

      if (sanitizedReadDirectories.length === 0) {
        sanitizedReadDirectories.push(...(DEFAULT_SECURITY_CONFIG.allowedReadDirectories || []));
      }

      if (sanitizedWriteDirectories.length === 0) {
        sanitizedWriteDirectories.push(...(DEFAULT_SECURITY_CONFIG.allowedWriteDirectories || []));
      }

      const mergedReadDirectories = Array.from(
        new Set([...sanitizedReadDirectories, ...sanitizedWriteDirectories])
      );

      const sanitizedCommands = securityConfig.allowedCommands
        ? Array.from(new Set(securityConfig.allowedCommands.map(cmd => cmd.trim()).filter(Boolean)))
        : undefined;

      const workingDirectory = newProfileWorkingDir.trim() || undefined;

      const effectiveCommands = (() => {
        if (!sanitizedCommands || sanitizedCommands.length === 0) {
          return [...DEFAULT_ALLOWED_COMMANDS];
        }

        if (sanitizedCommands.includes('*')) {
          return ['*'];
        }

        return sanitizedCommands;
      })();

      const profileData = {
        name: newProfileName.trim(),
        description: newProfileDescription.trim() || undefined,
        settings: {
          securitySettings: {
            ...(workingDirectory ? { workingDirectory } : {}),
            allowedReadDirectories: mergedReadDirectories,
            allowedWriteDirectories: sanitizedWriteDirectories,
            allowedCommands: effectiveCommands,
          },
        },
      };

      await api.call({
        method: 'POST',
        path: '/terminals/profiles',
        body: profileData,
      });

      await loadProfiles();

      setNewProfileName('');
      setNewProfileDescription('');
      setNewProfileWorkingDir('');
      setSecurityConfig({
        allowedReadDirectories: [...(DEFAULT_SECURITY_CONFIG.allowedReadDirectories || [])],
        allowedWriteDirectories: [...(DEFAULT_SECURITY_CONFIG.allowedWriteDirectories || [])],
        allowedCommands: [...(DEFAULT_SECURITY_CONFIG.allowedCommands || [])],
      });
      setShowCreateModal(false);
    } catch (error) {
      console.error('Failed to create terminal profile:', error);
      toast.error('Failed to create terminal profile. Please try again.');
    }
  };

  const handleLaunchProfile = async (profileId: string) => {
    try {
      console.log('Launching terminal profile:', profileId);
      const profileForLaunch = profiles.find(profile => profile.id === profileId) || null;
      const requiresDockerForLaunch = profileRequiresDocker(profileForLaunch);
      setDockerError(null);

      // Set loading state for this profile
      setLaunchingProfiles(prev => new Set(prev).add(profileId));

      // Use the dedicated terminal profile launch API
      const response = await api.call({
        method: 'POST',
        path: '/terminals/profiles/:profileId/launch',
        params: { profileId },
        body: {
          executionMode: executionMode,
          agentId: 'terminal-profile',
        },
      });

      if (response.success) {
        console.log('✅ Terminal profile launched successfully');
        console.log('Session ID:', response.session?.sessionId);
        // Refresh profiles to get updated lastUsed time
        await loadProfiles();
        toast.success(
          requiresDockerForLaunch
            ? 'Terminal launched inside Docker container.'
            : 'Terminal launched successfully.'
        );
        setDockerError(null);
      } else {
        console.error('❌ Failed to launch terminal profile:', response.error || 'Unknown error');
        toast.error(response.message || 'Failed to launch terminal profile.');
        setDockerError(response.message || 'Docker is required for this terminal profile.');
      }
    } catch (error) {
      console.error('Failed to launch terminal profile:', error);
      const message = error instanceof Error ? error.message : String(error);
      const normalized = message.toLowerCase();
      if (normalized.includes('docker') || normalized.includes('container')) {
        toast.error(
          'Docker is required for this terminal profile. Please start Docker Desktop and try again.'
        );
        setDockerError(
          'Docker daemon is not available. Please start Docker Desktop and try again.'
        );
      } else {
        toast.error('Failed to launch terminal profile. Please try again.');
        setDockerError('Failed to launch terminal profile. Please try again.');
      }
    } finally {
      // Remove loading state for this profile
      setLaunchingProfiles(prev => {
        const newSet = new Set(prev);
        newSet.delete(profileId);
        return newSet;
      });
    }
  };

  const handleDeleteProfile = async (profileId: string) => {
    if (window.confirm('Are you sure you want to delete this terminal profile?')) {
      try {
        await api.call({ method: 'DELETE', path: `/terminals/profiles/${profileId}` });
        setProfiles(prev => prev.filter(p => p.id !== profileId));
        if (selectedProfileId === profileId) {
          setSelectedProfileId(null);
        }
      } catch (error) {
        console.error('Failed to delete terminal profile:', error);
        toast.error('Failed to delete terminal profile.');
      }
    }
  };

  const handleSecurityUpdate = useCallback(
    async (profileId: string, config: TerminalSecuritySettings) => {
      const sanitizedReadDirectories = Array.from(
        new Set((config.allowedReadDirectories || []).map(dir => dir.trim()).filter(Boolean))
      );

      const sanitizedWriteDirectories = Array.from(
        new Set((config.allowedWriteDirectories || []).map(dir => dir.trim()).filter(Boolean))
      );

      if (sanitizedReadDirectories.length === 0) {
        sanitizedReadDirectories.push(...(DEFAULT_SECURITY_CONFIG.allowedReadDirectories || []));
      }

      if (sanitizedWriteDirectories.length === 0) {
        sanitizedWriteDirectories.push(...(DEFAULT_SECURITY_CONFIG.allowedWriteDirectories || []));
      }

      const mergedReadDirectories = Array.from(
        new Set([...sanitizedReadDirectories, ...sanitizedWriteDirectories])
      );

      const sanitizedCommands = config.allowedCommands
        ? Array.from(new Set(config.allowedCommands.map(cmd => cmd.trim()).filter(Boolean)))
        : [];

      const effectiveCommands = (() => {
        if (!sanitizedCommands.length) {
          return [...DEFAULT_ALLOWED_COMMANDS];
        }

        if (sanitizedCommands.includes('*')) {
          return ['*'];
        }

        return sanitizedCommands;
      })();

      const workingDirectory = config.workingDirectory?.trim() || undefined;

      const securityPayload: TerminalSecuritySettings = {
        ...(workingDirectory ? { workingDirectory } : {}),
        allowedReadDirectories: mergedReadDirectories,
        allowedWriteDirectories: sanitizedWriteDirectories,
        allowedCommands: effectiveCommands,
      };

      try {
        const response = await api.call({
          method: 'PUT',
          path: `/terminals/profiles/${profileId}`,
          body: {
            settings: {
              securitySettings: securityPayload,
            },
          },
        });

        const updatedProfile = response.profile;

        setProfiles(prev =>
          prev.map(profile => {
            if (profile.id !== profileId) {
              return profile;
            }

            if (updatedProfile) {
              return updatedProfile;
            }

            return {
              ...profile,
              settings: {
                ...profile.settings,
                securitySettings: securityPayload,
              },
            };
          })
        );
      } catch (error) {
        console.error('Failed to update terminal security settings:', error);
        throw error;
      }
    },
    []
  );

  const handleProfileDetailsUpdate = useCallback(
    async (profileId: string, details: { name: string; description: string }) => {
      try {
        const payload = {
          name: details.name.trim(),
          description: details.description,
        };

        const response = await api.call({
          method: 'PUT',
          path: `/terminals/profiles/${profileId}`,
          body: payload,
        });

        const updatedProfile = response.profile;

        setProfiles(prev =>
          prev.map(profile => {
            if (profile.id !== profileId) {
              return profile;
            }

            if (updatedProfile) {
              return updatedProfile;
            }

            return {
              ...profile,
              name: payload.name,
              description: payload.description,
            };
          })
        );
      } catch (error) {
        console.error('Failed to update terminal profile details:', error);
        throw error;
      }
    },
    [setProfiles]
  );

  // Get selected profile
  const selectedProfile = profiles.find(profile => profile.id === selectedProfileId) || null;
  const requiresDocker = profileRequiresDocker(selectedProfile);

  useEffect(() => {
    if (requiresDocker) {
      setExecutionMode('container');
    }
  }, [requiresDocker]);

  useEffect(() => {
    setDockerError(null);
  }, [selectedProfileId]);
  const isSelectedProfileManaged = Boolean(selectedProfile?.settings?.metadata?.managed);

  // Filtering logic
  const filteredProfiles = profiles.filter(profile => {
    // Status filter
    if (filter === 'active' && !profile.isActive) return false;
    if (filter === 'inactive' && profile.isActive) return false;

    // Search filter
    const query = searchQuery.trim().toLowerCase();
    if (query) {
      const searchableText = [
        profile.name,
        profile.description,
        profile.settings?.securitySettings?.workingDirectory ||
          profile.settings?.sandbox?.workingDirectory,
        ...(profile.tags?.map(tag => tag.name) || []),
      ]
        .join(' ')
        .toLowerCase();

      if (!searchableText.includes(query)) return false;
    }

    return true;
  });

  // Count for filter pills
  const counts = {
    all: profiles.length,
    active: profiles.filter(p => p.isActive).length,
    inactive: profiles.filter(p => !p.isActive).length,
  };

  // Filter pills configuration
  const filters: FilterPill[] = [
    { id: 'all', label: 'All Profiles', count: counts.all },
    { id: 'active', label: 'Active', count: counts.active },
    { id: 'inactive', label: 'Inactive', count: counts.inactive },
  ];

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
        label: 'Profile Info',
        icon: <Info size={16} />,
        component: TerminalProfileInfoTabContent,
        additionalProps: {
          onUpdateProfile: handleProfileDetailsUpdate,
          onDirtyChange: handleProfileInfoDirtyChange,
          onSavingChange: handleProfileInfoSavingChange,
          resetSignal,
          saveSignal: profileSaveSignal,
          disabled: isSelectedProfileManaged,
        },
      },
      {
        id: 'security',
        label: 'Security',
        icon: <Shield size={16} />,
        component: TerminalSecuritySettingsTabContent,
        additionalProps: {
          onUpdateSecurity: handleSecurityUpdate,
          onDirtyChange: handleSecurityDirtyChange,
          onSavingChange: handleSecuritySavingChange,
          resetSignal,
          saveSignal: securitySaveSignal,
          disabled: isSelectedProfileManaged,
        },
      },
      {
        id: 'sessions',
        label: 'Sessions',
        icon: <History size={16} />,
        component: TerminalSessionHistoryTabContent,
      },
    ],
    [
      handleProfileDetailsUpdate,
      handleProfileInfoDirtyChange,
      handleProfileInfoSavingChange,
      handleSecurityDirtyChange,
      handleSecuritySavingChange,
      handleSecurityUpdate,
      resetSignal,
      profileSaveSignal,
      securitySaveSignal,
      isSelectedProfileManaged,
    ]
  );

  // Actions for detail panel
  const actions: ActionConfig[] = selectedProfile
    ? [
        {
          id: 'launch',
          label: launchingProfiles.has(selectedProfile.id)
            ? 'Launching...'
            : requiresDocker
              ? 'Launch Terminal (Docker)'
              : 'Launch Terminal',
          variant: 'primary',
          icon: <Terminal size={16} />,
          loading: launchingProfiles.has(selectedProfile.id),
          onClick: () => handleLaunchProfile(selectedProfile.id),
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
    if (!hasUnsavedChanges || isSelectedProfileManaged || profileInfoSaving || securitySaving) {
      return;
    }
    setProfileSaveSignal(prev => prev + 1);
    setSecuritySaveSignal(prev => prev + 1);
  }, [hasUnsavedChanges, isSelectedProfileManaged, profileInfoSaving, securitySaving]);

  const leftFooterActions: FooterAction[] = selectedProfile
    ? [
        {
          id: 'reset',
          label: 'Reset Changes',
          variant: 'secondary',
          icon: <RotateCcw size={16} />,
          onClick: handleFooterReset,
          disabled:
            !hasUnsavedChanges || profileInfoSaving || securitySaving || isSelectedProfileManaged,
        },
        {
          id: 'delete',
          label: 'Delete Profile',
          variant: 'danger',
          icon: <Trash2 size={16} />,
          onClick: () => {
            void handleDeleteProfile(selectedProfile.id);
          },
          disabled: isSelectedProfileManaged || profileInfoSaving || securitySaving,
          tooltip: isSelectedProfileManaged ? 'Managed profiles cannot be deleted' : undefined,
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
          disabled: !hasUnsavedChanges || isSelectedProfileManaged,
          loading: profileInfoSaving || securitySaving,
        },
      ]
    : [];

  // Security mode toggle component
  const securityToggle = (
    <div className="flex items-center gap-3 mb-4 p-3 bg-neutral-50 dark:bg-neutral-800 rounded-lg border border-neutral-200 dark:border-neutral-700">
      <Shield
        size={16}
        className={
          requiresDocker || executionMode === 'container' ? 'text-green-600' : 'text-orange-600'
        }
      />
      <div className="flex-1">
        <div className="font-medium text-sm text-neutral-900 dark:text-neutral-100">
          Security:{' '}
          {requiresDocker || executionMode === 'container'
            ? 'Container Isolation'
            : 'Unrestricted Access'}
        </div>
        <div className="text-xs text-neutral-600 dark:text-neutral-400">
          {requiresDocker || executionMode === 'container'
            ? 'Commands run in isolated Docker container with filesystem and command allowlists'
            : 'Full system access - use with caution'}
        </div>
        {requiresDocker && (
          <div className="mt-2 inline-flex items-center gap-2 text-xs font-medium text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-900/30 px-2 py-1 rounded-full">
            Requires Docker
          </div>
        )}
      </div>
      <button
        onClick={() =>
          setExecutionMode(prev => (prev === 'container' ? 'unrestricted' : 'container'))
        }
        disabled={requiresDocker}
        className={`px-3 py-1 text-xs rounded-full transition-colors ${
          requiresDocker || executionMode === 'container'
            ? 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200'
            : 'bg-orange-100 text-orange-800 hover:bg-orange-200 dark:bg-orange-900 dark:text-orange-200'
        } ${requiresDocker ? 'cursor-not-allowed opacity-60' : ''}`}
      >
        {requiresDocker
          ? 'Docker Required'
          : `Switch to ${executionMode === 'container' ? 'Unrestricted' : 'Container'}`}
      </button>
    </div>
  );

  // Custom list item renderer to include terminal-specific icon
  const renderListItem = (item: TerminalProfile, isSelected: boolean, onClick: () => void) => (
    <div
      key={item.id}
      className={`px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
        isSelected
          ? 'sidebar-selected text-white shadow-lg'
          : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
      }`}
      onClick={onClick}
    >
      <div className="flex items-start gap-3">
        <div
          className={`p-2 rounded-lg ${
            isSelected
              ? 'bg-white/15 text-white'
              : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
          }`}
        >
          <Terminal className="w-5 h-5" />
        </div>
        <div className="flex-1 min-w-0">
          <div
            className={`flex items-center gap-2 font-medium truncate ${isSelected ? 'text-white' : ''}`}
          >
            <span className="truncate">{item.name}</span>
            {profileRequiresDocker(item) && (
              <span
                className={`${isSelected ? 'bg-white/20 text-white' : 'bg-blue-100 text-blue-700'} text-[10px] uppercase tracking-wide px-2 py-0.5 rounded-full`}
              >
                Requires Docker
              </span>
            )}
          </div>
          <div
            className={`text-xs leading-relaxed line-clamp-2 ${
              isSelected ? 'text-white/80' : 'text-neutral-500 dark:text-neutral-400'
            }`}
          >
            {item.description || 'No description available'}
          </div>
          {(item.settings?.securitySettings?.workingDirectory ||
            item.settings?.sandbox?.workingDirectory) && (
            <div className={`text-xs mt-1 ${isSelected ? 'text-blue-300' : 'text-blue-600'}`}>
              {item.settings?.securitySettings?.workingDirectory ||
                item.settings?.sandbox?.workingDirectory}
            </div>
          )}
          {item.isActive && (
            <div className={`text-xs mt-1 ${isSelected ? 'text-green-300' : 'text-green-600'}`}>
              Active session
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="h-full">
      <TwoPaneLayout>
        <ListSidebar
          title="Terminals"
          description="Create, secure, and launch predefined terminal environments for your agents."
          items={filteredProfiles}
          selectedId={selectedProfileId}
          onSelect={setSelectedProfileId}
          loading={loading}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Search profiles..."
          filters={filters}
          activeFilter={filter}
          onFilterChange={filterId => setFilter(filterId as typeof filter)}
          onCreateAction={() => setShowCreateModal(true)}
          createButtonText="Create"
          renderItem={renderListItem}
          emptyStateTitle="No terminal profiles yet"
          emptyStateDescription="Create your first terminal profile"
        />

        <div className="flex-1 flex flex-col min-h-0">
          <DetailPanel
            item={selectedProfile}
            tabs={tabs}
            actions={actions}
            title={selectedProfile?.name}
            subtitle={selectedProfile?.description || 'Terminal execution profile'}
            emptyStateTitle="Select a terminal profile to view details"
            emptyStateDescription="Create a new profile or choose one from the list"
            headerContent={
              selectedProfile ? (
                <div className="space-y-3">
                  {dockerError && (
                    <div className="text-xs px-3 py-2 rounded-lg bg-red-100 text-red-800 dark:bg-red-900/60 dark:text-red-100 border border-red-200 dark:border-red-800">
                      {dockerError}
                    </div>
                  )}
                  {securityToggle}
                </div>
              ) : undefined
            }
          />

          {(leftFooterActions.length > 0 || rightFooterActions.length > 0) && (
            <div className="h-[70px] border-t border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900">
              <PageFooter
                leftActions={leftFooterActions}
                rightActions={rightFooterActions}
                className="h-full"
                paddingClassName="px-6 sm:px-8 lg:px-12"
              />
            </div>
          )}
        </div>
      </TwoPaneLayout>

      {/* Create Profile Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-neutral-800 rounded-lg p-6 w-full max-w-2xl mx-4 max-h-[90vh] overflow-y-auto">
            <h2 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4">
              Create New Terminal Profile
            </h2>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">
                  Profile Name
                </label>
                <input
                  type="text"
                  value={newProfileName}
                  onChange={e => setNewProfileName(e.target.value)}
                  placeholder="e.g., Development Terminal"
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">
                  Description (Optional)
                </label>
                <textarea
                  value={newProfileDescription}
                  onChange={e => setNewProfileDescription(e.target.value)}
                  placeholder="Describe what this terminal profile will be used for"
                  rows={3}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">
                  Working Directory (Optional)
                </label>
                <input
                  type="text"
                  value={newProfileWorkingDir}
                  onChange={e => setNewProfileWorkingDir(e.target.value)}
                  placeholder="e.g., ~ (home) or ~/Projects or ~/Documents"
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                />
              </div>

              <div className="border-t border-neutral-200 dark:border-neutral-700 pt-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-4">
                  <div className="flex items-center gap-2">
                    <Shield size={16} className="text-blue-500" />
                    <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                      Security Configuration
                    </span>
                  </div>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Customize the sandbox for this profile. Leave commands empty to keep the default
                    safe command allowlist.
                  </p>
                </div>

                <div className="space-y-4 bg-neutral-50 dark:bg-neutral-700/50 p-4 rounded-lg">
                  <div>
                    <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                      Allowed Commands (one per line)
                    </label>
                    <textarea
                      value={securityConfig.allowedCommands?.join('\n') || ''}
                      onChange={e =>
                        setSecurityConfig(prev => ({
                          ...prev,
                          allowedCommands: e.target.value
                            .split('\n')
                            .map(cmd => cmd.trim())
                            .filter(Boolean),
                        }))
                      }
                      placeholder="ls\nnpm\ngit"
                      rows={3}
                      className="w-full px-2 py-1 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                    />
                    <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1">
                      Leave blank to keep the default safe commands and list additional binaries to
                      expand the allowlist.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                        Allowed Read Directories (one per line)
                      </label>
                      <textarea
                        value={(securityConfig.allowedReadDirectories || []).join('\n')}
                        onChange={e =>
                          setSecurityConfig(prev => ({
                            ...prev,
                            allowedReadDirectories: e.target.value
                              .split('\n')
                              .map(dir => dir.trim())
                              .filter(Boolean),
                          }))
                        }
                        placeholder={'${workspace}\n${session}\n~\n/tmp'}
                        rows={3}
                        className="w-full px-2 py-1 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                      />
                      <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1 flex flex-wrap items-center gap-2">
                        <span className="flex items-center gap-1">
                          Use <code className="font-mono">{'${workspace}'}</code>
                          <span className="group relative inline-flex items-center">
                            <HelpCircle
                              className="h-3.5 w-3.5 text-neutral-400 dark:text-neutral-500 cursor-help"
                              aria-label="Workspace placeholder information"
                            />
                            <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900 px-2 py-1 text-[10px] opacity-0 group-hover:opacity-100 transition-opacity duration-150 shadow-lg z-10">
                              Expands to the root of your current project workspace.
                            </span>
                          </span>
                        </span>
                        <span>and</span>
                        <span className="flex items-center gap-1">
                          <code className="font-mono">{'${session}'}</code>
                          <span className="group relative inline-flex items-center">
                            <HelpCircle
                              className="h-3.5 w-3.5 text-neutral-400 dark:text-neutral-500 cursor-help"
                              aria-label="Session placeholder information"
                            />
                            <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900 px-2 py-1 text-[10px] opacity-0 group-hover:opacity-100 transition-opacity duration-150 shadow-lg z-10">
                              Resolves to the isolated storage directory for this agent session.
                            </span>
                          </span>
                        </span>
                        <span>placeholders to scope what the agent may inspect.</span>
                      </p>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                        Allowed Write Directories (one per line)
                      </label>
                      <textarea
                        value={(securityConfig.allowedWriteDirectories || []).join('\n')}
                        onChange={e =>
                          setSecurityConfig(prev => ({
                            ...prev,
                            allowedWriteDirectories: e.target.value
                              .split('\n')
                              .map(dir => dir.trim())
                              .filter(Boolean),
                          }))
                        }
                        placeholder={'${session}\n${session_tools}\n/tmp'}
                        rows={3}
                        className="w-full px-2 py-1 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                      />
                      <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1 flex flex-wrap items-center gap-2">
                        <span className="flex items-center gap-1">
                          <code className="font-mono">{'${session}'}</code>
                          <span className="group relative inline-flex items-center">
                            <HelpCircle
                              className="h-3.5 w-3.5 text-neutral-400 dark:text-neutral-500 cursor-help"
                              aria-label="Session placeholder information"
                            />
                            <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900 px-2 py-1 text-[10px] opacity-0 group-hover:opacity-100 transition-opacity duration-150 shadow-lg z-10">
                              Resolves to the isolated storage directory for this agent session.
                            </span>
                          </span>
                        </span>
                        <span className="flex items-center gap-1">
                          <code className="font-mono">{'${session_tools}'}</code>
                          <span className="group relative inline-flex items-center">
                            <HelpCircle
                              className="h-3.5 w-3.5 text-neutral-400 dark:text-neutral-500 cursor-help"
                              aria-label="Tool directory placeholder information"
                            />
                            <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900 px-2 py-1 text-[10px] opacity-0 group-hover:opacity-100 transition-opacity duration-150 shadow-lg z-10">
                              Points to ~/.aglit-ai/tools/&lt;session-id&gt; for the active session.
                            </span>
                          </span>
                        </span>
                        <span>so Only trusted output locations gain write access.</span>
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex gap-3 mt-6">
              <button
                onClick={() => setShowCreateModal(false)}
                className="flex-1 px-4 py-2 border border-neutral-300 dark:border-neutral-600 text-neutral-700 dark:text-neutral-300 rounded-lg hover:bg-neutral-50 dark:hover:bg-neutral-700 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleCreateProfile}
                disabled={!newProfileName.trim()}
                className="flex-1 px-4 py-2 bg-primary-600 hover:bg-primary-700 disabled:bg-neutral-300 disabled:text-neutral-500 text-white rounded-lg transition-colors"
              >
                Create Profile
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
