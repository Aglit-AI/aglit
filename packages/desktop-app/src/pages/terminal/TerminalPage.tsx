import { Info, Lock, Shield, Terminal } from 'lucide-react';
import { useEffect, useState } from 'react';

import {
  TERMINAL_SECURITY_PRESETS,
  TerminalAccessControls
} from '../../../shared/types/terminal-types';
import { ActionConfig, BaseListItem, DetailPanel, FilterPill, ListSidebar, TabConfig, TwoPaneLayout } from '../../components/layouts';
import api from '../../hooks/api';
import { AccessControlsTab } from './components/tabs/AccessControlsTab';
import { ProfileInfoTab } from './components/tabs/ProfileInfoTab';
import { SecurityPresetsTab } from './components/tabs/SecurityPresetsTab';

// Terminal Profile interface extending BaseListItem
interface TerminalProfile extends BaseListItem {
  defaultWorkingDirectory?: string;
  settings?: {
    accessControls?: TerminalAccessControls;
  };
}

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
  const [showAccessControls, setShowAccessControls] = useState(false);
  const [selectedPreset, setSelectedPreset] = useState<string>('');
  const [accessControls, setAccessControls] = useState<TerminalAccessControls>({
    allowAllCommands: true,
    allowedDirectories: [],
    allowedCommands: [],
  });
  const [isClosingAll, setIsClosingAll] = useState(false);
  const [launchingProfiles, setLaunchingProfiles] = useState<Set<string>>(new Set());
  const [executionMode, setExecutionMode] = useState<'container' | 'unrestricted'>('container');

  // Load profiles on component mount and create default containerized profile
  useEffect(() => {
    loadProfiles();
    createDefaultContainerProfile();
  }, []);

  const createDefaultContainerProfile = async () => {
    try {
      // Check if we already have a containerized profile
      const response = await api.call({ method: 'GET', path: '/terminals/profiles' });
      const profileList = response.profiles || [];

      const hasContainerProfile = profileList.some((profile: TerminalProfile) =>
        profile.name.includes('Container') || profile.name.includes('Secure')
      );

      if (!hasContainerProfile) {
        console.log('Creating default containerized terminal profile...');

        // Create a containerized terminal profile with moderate security
        const moderatePreset = TERMINAL_SECURITY_PRESETS.find(p => p.name === 'Moderate');

        await api.call({
          method: 'POST',
          path: '/terminals/profiles',
          body: {
            name: 'Secure Terminal ~',
            description: 'Containerized terminal with balanced security for safe command execution',
            defaultWorkingDirectory: '~',
            settings: {
              accessControls: moderatePreset?.accessControls
            }
          }
        });

        console.log('✅ Created default containerized terminal profile');
        // Refresh the list to show the new profile
        await loadProfiles();
      }
    } catch (error) {
      console.log('Note: Could not create default container profile (backend may not be running)');
    }
  };

  const loadProfiles = async () => {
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
  };

  const handlePresetSelection = (presetName: string) => {
    setSelectedPreset(presetName);
    const preset = TERMINAL_SECURITY_PRESETS.find(p => p.name === presetName);
    if (preset) {
      setAccessControls(preset.accessControls);
      setShowAccessControls(true);
    }
  };

  const handleCreateProfile = async () => {
    if (newProfileName.trim()) {
      try {
        const profileData = {
          name: newProfileName.trim(),
          description: newProfileDescription.trim(),
          defaultWorkingDirectory: newProfileWorkingDir.trim() || undefined,
          settings: {
            accessControls: showAccessControls ? accessControls : undefined,
          },
        };

        const response = await api.call({
          method: 'POST',
          path: '/terminals/profiles',
          body: profileData
        });

        // Refresh the profile list
        await loadProfiles();

        // Reset form
        setNewProfileName('');
        setNewProfileDescription('');
        setNewProfileWorkingDir('');
        setShowAccessControls(false);
        setSelectedPreset('');
        setAccessControls({
          allowAllCommands: true,
          allowedDirectories: [],
          allowedCommands: [],
        });
        setShowCreateModal(false);
      } catch (error) {
        console.error('Failed to create terminal profile:', error);
      }
    }
  };

  const handleLaunchProfile = async (profileId: string) => {
    try {
      console.log('Launching terminal profile:', profileId);

      // Set loading state for this profile
      setLaunchingProfiles(prev => new Set(prev).add(profileId));

      // Use the dedicated terminal profile launch API
      const response = await api.call({
        method: 'POST',
        path: '/terminals/profiles/:profileId/launch',
        params: { profileId },
        body: {
          command: 'echo "Terminal session started"',
          executionMode: executionMode
        }
      });

      if (response.success) {
        console.log('✅ Terminal profile launched successfully');
        console.log('Session ID:', response.session?.sessionId);
        // Refresh profiles to get updated lastUsed time
        await loadProfiles();
      } else {
        console.error('❌ Failed to launch terminal profile:', response.error || 'Unknown error');
      }
    } catch (error) {
      console.error('Failed to launch terminal profile:', error);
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
      }
    }
  };

  const handleCloseAllTerminals = async () => {
    try {
      setIsClosingAll(true);
      console.log('Closing all terminal sessions...');

      // TODO: Implement closeAllTerminalSessions endpoint in backend
      // This was a wrapper method that doesn't have a direct backend implementation
      const response = { isError: false, message: 'No terminal sessions to close' };

      if (!response.isError) {
        console.log('✅ All terminal sessions closed successfully');
        await loadProfiles();
      } else {
        console.error('❌ Failed to close all terminal sessions:', response.content);
      }
    } catch (error) {
      console.error('Failed to close all terminal sessions:', error);
    } finally {
      setIsClosingAll(false);
    }
  };

  // Get selected profile
  const selectedProfile = profiles.find(profile => profile.id === selectedProfileId) || null;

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
        profile.defaultWorkingDirectory,
        ...(profile.tags?.map(tag => tag.name) || [])
      ].join(' ').toLowerCase();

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

  // Tab configuration for detail panel
  const tabs: TabConfig[] = [
    {
      id: 'info',
      label: 'Profile Info',
      icon: <Info size={16} />,
      component: ProfileInfoTab
    },
    {
      id: 'presets',
      label: 'Security Presets',
      icon: <Shield size={16} />,
      component: SecurityPresetsTab
    },
    {
      id: 'access',
      label: 'Access Controls',
      icon: <Lock size={16} />,
      component: AccessControlsTab,
      badge: selectedProfile?.settings?.accessControls ? '⚡' : undefined
    }
  ];

  // Actions for detail panel
  const actions: ActionConfig[] = selectedProfile ? [
    {
      id: 'close-all',
      label: isClosingAll ? 'Closing...' : 'Close All',
      variant: 'secondary',
      loading: isClosingAll,
      onClick: handleCloseAllTerminals
    },
    {
      id: 'launch',
      label: launchingProfiles.has(selectedProfile.id) ? 'Launching...' : 'Launch Terminal',
      variant: 'primary',
      icon: <Terminal size={16} />,
      loading: launchingProfiles.has(selectedProfile.id),
      onClick: () => handleLaunchProfile(selectedProfile.id)
    }
  ] : [];

  // Security mode toggle component
  const securityToggle = (
    <div className="flex items-center gap-3 mb-4 p-3 bg-neutral-50 dark:bg-neutral-800 rounded-lg border border-neutral-200 dark:border-neutral-700">
      <Shield size={16} className={executionMode === 'container' ? 'text-green-600' : 'text-orange-600'} />
      <div className="flex-1">
        <div className="font-medium text-sm text-neutral-900 dark:text-neutral-100">
          Security: {executionMode === 'container' ? 'Container Isolation' : 'Unrestricted Access'}
        </div>
        <div className="text-xs text-neutral-600 dark:text-neutral-400">
          {executionMode === 'container'
            ? 'Commands run in isolated container with filesystem protection'
            : 'Full system access - use with caution'
          }
        </div>
      </div>
      <button
        onClick={() => setExecutionMode(prev => prev === 'container' ? 'unrestricted' : 'container')}
        className={`px-3 py-1 text-xs rounded-full transition-colors ${
          executionMode === 'container'
            ? 'bg-green-100 text-green-800 hover:bg-green-200 dark:bg-green-900 dark:text-green-200'
            : 'bg-orange-100 text-orange-800 hover:bg-orange-200 dark:bg-orange-900 dark:text-orange-200'
        }`}
      >
        Switch to {executionMode === 'container' ? 'Unrestricted' : 'Container'}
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
          {item.defaultWorkingDirectory && (
            <div className={`text-xs mt-1 ${isSelected ? 'text-blue-300' : 'text-blue-600'}`}>
              {item.defaultWorkingDirectory}
            </div>
          )}
          {item.isActive && (
            <div className={`text-xs mt-1 ${isSelected ? 'text-green-300' : 'text-green-600'}`}>
              Active session
            </div>
          )}
          {item.settings?.accessControls && (
            <div className={`text-xs mt-1 ${isSelected ? 'text-orange-300' : 'text-orange-600'}`}>
              <Shield size={12} className="inline mr-1" />
              Security configured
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
          title="Terminal Profiles"
          items={filteredProfiles}
          selectedId={selectedProfileId}
          onSelect={setSelectedProfileId}
          loading={loading}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Search profiles..."
          filters={filters}
          activeFilter={filter}
          onFilterChange={(filterId) => setFilter(filterId as typeof filter)}
          onCreateAction={() => setShowCreateModal(true)}
          createButtonText="Create"
          renderItem={renderListItem}
          emptyStateTitle="No terminal profiles yet"
          emptyStateDescription="Create your first terminal profile"
        />

        <DetailPanel
          item={selectedProfile}
          tabs={tabs}
          actions={actions}
          title={selectedProfile?.name}
          subtitle={selectedProfile?.description || 'Terminal execution profile'}
          emptyStateTitle="Select a terminal profile to view details"
          emptyStateDescription="Create a new profile or choose one from the list"
          headerContent={selectedProfile ? securityToggle : undefined}
        />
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
                  Default Working Directory (Optional)
                </label>
                <input
                  type="text"
                  value={newProfileWorkingDir}
                  onChange={e => setNewProfileWorkingDir(e.target.value)}
                  placeholder="e.g., ~ (home) or ~/Projects or ~/Documents"
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                />
              </div>

              {/* Security Presets */}
              <div className="border-t border-neutral-200 dark:border-neutral-700 pt-4">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <Shield size={16} className="text-blue-500" />
                    <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                      Security Configuration
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 mb-4">
                  {TERMINAL_SECURITY_PRESETS.map(preset => (
                    <button
                      key={preset.name}
                      type="button"
                      onClick={() => handlePresetSelection(preset.name)}
                      className={`p-4 text-left border rounded-lg transition-colors ${
                        selectedPreset === preset.name
                          ? 'border-primary-500 bg-primary-50 dark:bg-primary-900/20'
                          : 'border-neutral-300 dark:border-neutral-600 hover:border-primary-300 dark:hover:border-primary-700'
                      }`}
                    >
                      <div className="flex items-center gap-2 mb-2">
                        <div className="font-medium text-sm text-neutral-900 dark:text-neutral-100">
                          {preset.name}
                        </div>
                        {preset.name === 'Strict' && <Shield size={12} className="text-red-500" />}
                        {preset.name === 'Moderate' && <Shield size={12} className="text-yellow-500" />}
                        {preset.name === 'Permissive' && <Shield size={12} className="text-green-500" />}
                      </div>
                      <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-2">
                        {preset.description}
                      </div>
                      <div className="text-xs text-neutral-500 dark:text-neutral-500">
                        Commands: {preset.accessControls.allowAllCommands
                          ? `All (blocked: ${preset.accessControls.blockedCommands?.length || 0})`
                          : `${preset.accessControls.allowedCommands?.length || 0} allowed`
                        } •
                        Timeout: {Math.round((preset.accessControls.maxExecutionTime || 30000) / 1000)}s •
                        Shell: {preset.accessControls.useRestrictedShell ? 'rbash' : 'bash'}
                      </div>
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => setShowAccessControls(!showAccessControls)}
                  className="text-sm text-primary-600 hover:text-primary-700 dark:text-primary-400 dark:hover:text-primary-300"
                >
                  {showAccessControls ? 'Hide' : 'Show'} Advanced Security Options
                </button>

                {showAccessControls && (
                  <div className="mt-4 space-y-4 bg-neutral-50 dark:bg-neutral-700/50 p-4 rounded-lg">
                    <div>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={accessControls.allowAllCommands}
                          onChange={e =>
                            setAccessControls(prev => ({
                              ...prev,
                              allowAllCommands: e.target.checked,
                            }))
                          }
                          className="rounded"
                        />
                        <span className="text-xs text-neutral-600 dark:text-neutral-400">
                          Allow all commands by default
                        </span>
                      </label>
                    </div>

                    {!accessControls.allowAllCommands && (
                      <div>
                        <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                          Allowed Commands (one per line)
                        </label>
                        <textarea
                          value={accessControls.allowedCommands?.join('\n') || ''}
                          onChange={e =>
                            setAccessControls(prev => ({
                              ...prev,
                              allowedCommands: e.target.value.split('\n').filter(c => c.trim()),
                            }))
                          }
                          placeholder="ls&#10;cat&#10;grep&#10;find"
                          rows={3}
                          className="w-full px-2 py-1 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                        />
                      </div>
                    )}


                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                        Allowed Directories (one per line)
                      </label>
                      <textarea
                        value={accessControls.allowedDirectories?.join('\n') || ''}
                        onChange={e =>
                          setAccessControls(prev => ({
                            ...prev,
                            allowedDirectories: e.target.value.split('\n').filter(d => d.trim()),
                          }))
                        }
                        placeholder="~/Projects&#10;~/Documents&#10;/tmp"
                        rows={2}
                        className="w-full px-2 py-1 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <label className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={accessControls.restrictRootAccess || false}
                          onChange={e =>
                            setAccessControls(prev => ({
                              ...prev,
                              restrictRootAccess: e.target.checked,
                            }))
                          }
                          className="rounded text-xs"
                        />
                        <span className="text-xs text-neutral-600 dark:text-neutral-400">
                          Restrict root access
                        </span>
                      </label>
                      <label className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={accessControls.useRestrictedShell || false}
                          onChange={e =>
                            setAccessControls(prev => ({
                              ...prev,
                              useRestrictedShell: e.target.checked,
                            }))
                          }
                          className="rounded text-xs"
                        />
                        <span className="text-xs text-neutral-600 dark:text-neutral-400">
                          Use rbash
                        </span>
                      </label>
                    </div>
                  </div>
                )}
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
