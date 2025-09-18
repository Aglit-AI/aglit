import React, { useEffect, useState } from 'react';

import {
  Monitor,
  Plus,
  Settings,
  Shield,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';

import { ProfileCard, ProfileTag } from '../components/common/ProfileCard';
import { ProfileFilter } from '../components/common/ProfileFilter';
import {
  TERMINAL_SECURITY_PRESETS,
  TerminalAccessControls,
  TerminalProfile as BaseTerminalProfile,
  TerminalSecurityPreset,
} from '../../shared/types/terminal-types';
import api from '../services/api';

// Extended TerminalProfile interface with tags
interface TerminalProfile extends BaseTerminalProfile {
  tags?: ProfileTag[];
}

export function TerminalPage() {
  const [profiles, setProfiles] = useState<TerminalProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileDescription, setNewProfileDescription] = useState('');
  const [newProfileWorkingDir, setNewProfileWorkingDir] = useState('');
  const [showAccessControls, setShowAccessControls] = useState(false);
  const [selectedPreset, setSelectedPreset] = useState<string>('');
  const [accessControls, setAccessControls] = useState<TerminalAccessControls>({
    allowAllCommands: true,
    allowedDirectories: [],
    blockedDirectories: [],
    allowedCommands: [],
    blockedCommands: [],
  });
  const [isClosingAll, setIsClosingAll] = useState(false);
  const [launchingProfiles, setLaunchingProfiles] = useState<Set<string>>(new Set());
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [settingsProfileId, setSettingsProfileId] = useState<string>('');
  const [editingProfile, setEditingProfile] = useState<TerminalProfile | null>(null);

  // Filtering state
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [selectedStatus, setSelectedStatus] = useState('all');

  // Load profiles on component mount
  useEffect(() => {
    loadProfiles();
  }, []);

  const loadProfiles = async () => {
    try {
      setLoading(true);
      const response = await api.listTerminalProfiles();
      setProfiles(response.profiles || []);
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

        const response = await api.createTerminalProfile(profileData);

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
          blockedDirectories: [],
          allowedCommands: [],
          blockedCommands: [],
        });
        setShowCreateModal(false);
      } catch (error) {
        console.error('Failed to create terminal profile:', error);
        // TODO: Show error toast
      }
    }
  };

  const handleLaunchProfile = async (profileId: string) => {
    try {
      console.log('Launching terminal profile:', profileId);

      // Set loading state for this profile
      setLaunchingProfiles(prev => new Set(prev).add(profileId));

      // Use the execute_command tool with the terminal profile
      const response = await api.executeAgentTool(
        'terminal-agent', // Agent ID
        'execute_command', // Tool name
        {
          command: 'echo "Terminal session started"',
          terminalProfile: profileId, // Use the terminal profile
        }
      );

      if (!response.isError) {
        console.log('✅ Terminal profile launched successfully');
        // Refresh profiles to get updated lastUsed time
        await loadProfiles();
      } else {
        console.error('❌ Failed to launch terminal profile:', response.content);
        // TODO: Show error toast
      }
    } catch (error) {
      console.error('Failed to launch terminal profile:', error);
      // TODO: Show error toast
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
    try {
      await api.deleteTerminalProfile(profileId);
      // Refresh the profile list
      await loadProfiles();
    } catch (error) {
      console.error('Failed to delete terminal profile:', error);
      // TODO: Show error toast
    }
  };

  const handleCloseAllTerminals = async () => {
    try {
      setIsClosingAll(true);
      console.log('Closing all terminal sessions...');

      const response = await api.closeAllTerminalSessions();

      if (!response.isError) {
        console.log('✅ All terminal sessions closed successfully');
        // Refresh profiles to update any state changes
        await loadProfiles();
      } else {
        console.error('❌ Failed to close all terminal sessions:', response.content);
        // TODO: Show error toast
      }
    } catch (error) {
      console.error('Failed to close all terminal sessions:', error);
      // TODO: Show error toast
    } finally {
      setIsClosingAll(false);
    }
  };

  const handleOpenSettings = async (profileId: string) => {
    try {
      const response = await api.getTerminalProfile(profileId);
      if (response && response.profile) {
        setEditingProfile(response.profile);
        setSettingsProfileId(profileId);
        setShowSettingsModal(true);
      }
    } catch (error) {
      console.error('Failed to load profile for editing:', error);
    }
  };

  const handleSaveSettings = async () => {
    if (!editingProfile) return;

    try {
      await api.updateTerminalProfile(editingProfile.id, {
        name: editingProfile.name,
        description: editingProfile.description,
        settings: editingProfile.settings,
      });

      // Refresh profiles list
      await loadProfiles();

      // Close modal
      setShowSettingsModal(false);
      setEditingProfile(null);
      setSettingsProfileId('');
    } catch (error) {
      console.error('Failed to update terminal profile:', error);
    }
  };

  // Filtering logic
  const getAllTags = () => {
    const tagMap = new Map<string, ProfileTag>();
    profiles.forEach(profile => {
      profile.tags?.forEach(tag => {
        tagMap.set(tag.id, tag);
      });
    });
    return Array.from(tagMap.values());
  };

  const getFilteredProfiles = () => {
    return profiles.filter(profile => {
      // Status filter
      if (selectedStatus === 'active' && !profile.isActive) return false;
      if (selectedStatus === 'inactive' && profile.isActive) return false;

      // Tag filter
      if (selectedTags.length > 0) {
        const profileTagIds = profile.tags?.map(tag => tag.id) || [];
        const hasSelectedTag = selectedTags.some(tagId => profileTagIds.includes(tagId));
        if (!hasSelectedTag) return false;
      }

      return true;
    });
  };

  const handleTagClick = (tag: ProfileTag) => {
    setSelectedTags(prev =>
      prev.includes(tag.id)
        ? prev.filter(id => id !== tag.id)
        : [...prev, tag.id]
    );
  };

  const handleTagToggle = (tagId: string) => {
    setSelectedTags(prev =>
      prev.includes(tagId)
        ? prev.filter(id => id !== tagId)
        : [...prev, tagId]
    );
  };

  const handleStatusChange = (statusId: string) => {
    setSelectedStatus(statusId);
  };

  const handleClearFilters = () => {
    setSelectedTags([]);
    setSelectedStatus('all');
  };

  const filteredProfiles = getFilteredProfiles();
  const availableTags = getAllTags();
  const statusFilters = [
    { id: 'all', name: 'All', count: profiles.length },
    { id: 'active', name: 'Active', count: profiles.filter(p => p.isActive).length },
    { id: 'inactive', name: 'Inactive', count: profiles.filter(p => !p.isActive).length },
  ];

  return (
    <div className="h-full flex flex-col bg-neutral-50 dark:bg-neutral-900">
      {/* Header */}
      <div className="flex-shrink-0 p-6 border-b border-neutral-200 dark:border-neutral-700">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">
              Terminal Profiles
            </h1>
            <p className="text-sm text-neutral-600 dark:text-neutral-400 mt-1">
              Create and manage secure terminal sessions with access controls
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <span className="text-xs text-neutral-500 dark:text-neutral-400">
                Available presets:
              </span>
              {TERMINAL_SECURITY_PRESETS.map(preset => (
                <span
                  key={preset.name}
                  className="text-xs bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 px-2 py-1 rounded-full"
                  title={preset.description}
                >
                  {preset.name}
                </span>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={handleCloseAllTerminals}
              disabled={isClosingAll}
              className="flex items-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-700 disabled:bg-red-400 text-white rounded-lg transition-colors"
            >
              {isClosingAll ? (
                <>
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                  Closing...
                </>
              ) : (
                <>
                  <X size={16} />
                  Close All Terminals
                </>
              )}
            </button>
            <button
              onClick={() => setShowCreateModal(true)}
              className="flex items-center gap-2 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg transition-colors"
            >
              <Plus size={16} />
              New Profile
            </button>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 p-6 overflow-auto">
        {loading ? (
          // Loading state
          <div className="flex flex-col items-center justify-center h-full text-center">
            <div className="w-8 h-8 border-2 border-primary-600 border-t-transparent rounded-full animate-spin mb-4"></div>
            <p className="text-neutral-600 dark:text-neutral-400">Loading terminal profiles...</p>
          </div>
        ) : profiles.length === 0 ? (
          // Empty state
          <div className="flex flex-col items-center justify-center h-full text-center">
            <div className="w-16 h-16 bg-neutral-100 dark:bg-neutral-800 rounded-full flex items-center justify-center mb-4">
              <Terminal className="w-8 h-8 text-neutral-400" />
            </div>
            <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
              No terminal profiles yet
            </h3>
            <p className="text-neutral-600 dark:text-neutral-400 mb-4 max-w-md">
              Create your first terminal profile to establish secure command execution environments
              with customizable access controls and restrictions.
            </p>
            <button
              onClick={() => setShowCreateModal(true)}
              className="flex items-center gap-2 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg transition-colors"
            >
              <Plus size={16} />
              Create Your First Profile
            </button>
          </div>
        ) : (
          <>
            {/* Filter Section */}
            {(availableTags.length > 0 || profiles.length > 1) && (
              <ProfileFilter
                availableTags={availableTags}
                selectedTags={selectedTags}
                statusFilters={statusFilters}
                selectedStatus={selectedStatus}
                onTagToggle={handleTagToggle}
                onStatusChange={handleStatusChange}
                onClearFilters={handleClearFilters}
              />
            )}

            {/* Profile Grid */}
            {filteredProfiles.length === 0 ? (
              <div className="text-center py-12">
                <p className="text-neutral-600 dark:text-neutral-400">
                  No profiles match the current filters.
                </p>
                <button
                  onClick={handleClearFilters}
                  className="mt-2 text-sm text-primary-600 hover:text-primary-700 dark:text-primary-400 dark:hover:text-primary-300"
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3 gap-6">
                {filteredProfiles.map(profile => (
                  <ProfileCard
                    key={profile.id}
                    id={profile.id}
                    name={profile.name}
                    description={profile.description}
                    icon={<Terminal size={20} />}
                    isActive={profile.isActive}
                    tags={profile.tags}
                    onTagClick={handleTagClick}
                    metadata={{
                      createdAt: profile.createdAt,
                      lastUsed: profile.lastUsed,
                      additionalInfo: profile.defaultWorkingDirectory
                        ? {
                            icon: <Monitor size={12} />,
                            text: profile.defaultWorkingDirectory,
                          }
                        : undefined,
                    }}
                    actions={{
                      launch: {
                        label: 'Launch',
                        icon: <Terminal size={16} />,
                        onClick: () => handleLaunchProfile(profile.id),
                        isLoading: launchingProfiles.has(profile.id),
                        loadingText: 'Launching...',
                      },
                      settings: {
                        onClick: () => handleOpenSettings(profile.id),
                      },
                      delete: {
                        onClick: () => handleDeleteProfile(profile.id),
                      },
                    }}
                    securityIndicator={{
                      show: !!profile.settings?.accessControls,
                      icon: <Shield size={16} />,
                      title: 'Access controls enabled',
                    }}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>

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

                <div className="grid grid-cols-3 gap-3 mb-4">
                  {TERMINAL_SECURITY_PRESETS.map(preset => (
                    <button
                      key={preset.name}
                      type="button"
                      onClick={() => handlePresetSelection(preset.name)}
                      className={`p-3 text-left border rounded-lg transition-colors ${
                        selectedPreset === preset.name
                          ? 'border-primary-500 bg-primary-50 dark:bg-primary-900/20'
                          : 'border-neutral-300 dark:border-neutral-600 hover:border-primary-300 dark:hover:border-primary-700'
                      }`}
                    >
                      <div className="font-medium text-sm text-neutral-900 dark:text-neutral-100">
                        {preset.name}
                      </div>
                      <div className="text-xs text-neutral-600 dark:text-neutral-400 mt-1">
                        {preset.description}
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
                        Blocked Commands (one per line)
                      </label>
                      <textarea
                        value={accessControls.blockedCommands?.join('\n') || ''}
                        onChange={e =>
                          setAccessControls(prev => ({
                            ...prev,
                            blockedCommands: e.target.value.split('\n').filter(c => c.trim()),
                          }))
                        }
                        placeholder="rm -rf&#10;sudo&#10;su"
                        rows={2}
                        className="w-full px-2 py-1 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                      />
                    </div>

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

      {/* Settings Modal */}
      {showSettingsModal && editingProfile && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-neutral-800 rounded-lg p-6 w-full max-w-2xl mx-4 max-h-[90vh] overflow-y-auto">
            <h2 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4">
              Edit Terminal Profile: {editingProfile.name}
            </h2>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">
                  Profile Name
                </label>
                <input
                  type="text"
                  value={editingProfile.name}
                  onChange={e =>
                    setEditingProfile(prev => (prev ? { ...prev, name: e.target.value } : null))
                  }
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">
                  Description
                </label>
                <textarea
                  value={editingProfile.description}
                  onChange={e =>
                    setEditingProfile(prev =>
                      prev ? { ...prev, description: e.target.value } : null
                    )
                  }
                  rows={3}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">
                  Default Working Directory
                </label>
                <input
                  type="text"
                  value={editingProfile.defaultWorkingDirectory || ''}
                  onChange={e =>
                    setEditingProfile(prev =>
                      prev ? { ...prev, defaultWorkingDirectory: e.target.value } : null
                    )
                  }
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                />
              </div>

              {/* Security Information Display */}
              <div className="border-t border-neutral-200 dark:border-neutral-700 pt-4">
                <div className="flex items-center gap-2 mb-4">
                  <Shield size={16} className="text-blue-500" />
                  <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                    Security Configuration
                  </span>
                </div>

                {editingProfile.settings?.accessControls ? (
                  <div className="bg-neutral-50 dark:bg-neutral-700/50 p-4 rounded-lg space-y-3">
                    <div className="grid grid-cols-2 gap-4 text-xs">
                      <div>
                        <span className="font-medium text-neutral-600 dark:text-neutral-400">
                          Shell:
                        </span>
                        <span className="ml-2 text-neutral-800 dark:text-neutral-200">
                          {editingProfile.settings.accessControls.useRestrictedShell
                            ? 'rbash (restricted)'
                            : 'bash'}
                        </span>
                      </div>
                      <div>
                        <span className="font-medium text-neutral-600 dark:text-neutral-400">
                          Root Access:
                        </span>
                        <span className="ml-2 text-neutral-800 dark:text-neutral-200">
                          {editingProfile.settings.accessControls.restrictRootAccess
                            ? 'Blocked'
                            : 'Allowed'}
                        </span>
                      </div>
                      <div>
                        <span className="font-medium text-neutral-600 dark:text-neutral-400">
                          Commands:
                        </span>
                        <span className="ml-2 text-neutral-800 dark:text-neutral-200">
                          {editingProfile.settings.accessControls.allowAllCommands
                            ? 'All allowed'
                            : 'Restricted'}
                        </span>
                      </div>
                      <div>
                        <span className="font-medium text-neutral-600 dark:text-neutral-400">
                          Timeout:
                        </span>
                        <span className="ml-2 text-neutral-800 dark:text-neutral-200">
                          {editingProfile.settings.accessControls.maxExecutionTime
                            ? `${editingProfile.settings.accessControls.maxExecutionTime / 1000}s`
                            : 'No limit'}
                        </span>
                      </div>
                    </div>

                    {editingProfile.settings.accessControls.allowedCommands &&
                      editingProfile.settings.accessControls.allowedCommands.length > 0 && (
                        <div>
                          <span className="font-medium text-neutral-600 dark:text-neutral-400 text-xs">
                            Allowed Commands:
                          </span>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {editingProfile.settings.accessControls.allowedCommands.map(
                              (cmd, index) => (
                                <span
                                  key={index}
                                  className="text-xs bg-green-100 dark:bg-green-900 text-green-800 dark:text-green-200 px-2 py-1 rounded"
                                >
                                  {cmd}
                                </span>
                              )
                            )}
                          </div>
                        </div>
                      )}

                    {editingProfile.settings.accessControls.blockedCommands &&
                      editingProfile.settings.accessControls.blockedCommands.length > 0 && (
                        <div>
                          <span className="font-medium text-neutral-600 dark:text-neutral-400 text-xs">
                            Blocked Commands:
                          </span>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {editingProfile.settings.accessControls.blockedCommands.map(
                              (cmd, index) => (
                                <span
                                  key={index}
                                  className="text-xs bg-red-100 dark:bg-red-900 text-red-800 dark:text-red-200 px-2 py-1 rounded"
                                >
                                  {cmd}
                                </span>
                              )
                            )}
                          </div>
                        </div>
                      )}

                    {editingProfile.settings.accessControls.allowedDirectories &&
                      editingProfile.settings.accessControls.allowedDirectories.length > 0 && (
                        <div>
                          <span className="font-medium text-neutral-600 dark:text-neutral-400 text-xs">
                            Allowed Directories:
                          </span>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {editingProfile.settings.accessControls.allowedDirectories.map(
                              (dir, index) => (
                                <span
                                  key={index}
                                  className="text-xs bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 px-2 py-1 rounded"
                                >
                                  {dir}
                                </span>
                              )
                            )}
                          </div>
                        </div>
                      )}
                  </div>
                ) : (
                  <div className="text-sm text-neutral-600 dark:text-neutral-400">
                    No security restrictions configured. This profile allows all commands and
                    directories.
                  </div>
                )}
              </div>
            </div>

            <div className="flex gap-3 mt-6">
              <button
                onClick={() => {
                  setShowSettingsModal(false);
                  setEditingProfile(null);
                  setSettingsProfileId('');
                }}
                className="flex-1 px-4 py-2 border border-neutral-300 dark:border-neutral-600 text-neutral-700 dark:text-neutral-300 rounded-lg hover:bg-neutral-50 dark:hover:bg-neutral-700 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveSettings}
                className="flex-1 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg transition-colors"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
