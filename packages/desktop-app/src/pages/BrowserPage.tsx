import React, { useEffect, useState } from 'react';

import {
  Globe,
  Monitor,
  Plus,
  Shield,
  X,
} from 'lucide-react';

import { ProfileCard, ProfileTag } from '../components/common/ProfileCard';
import { ProfileFilter } from '../components/common/ProfileFilter';
import api from '../services/api';

// Browser security settings interface
interface BrowserSecuritySettings {
  allowedOrigins?: string[]; // e.g., ["https://company.com", "https://*.trusted.com"] - empty = allow all
  blockedOrigins?: string[]; // e.g., ["https://*.ads.com", "https://malicious.com"] - checked first
}

// Browser Profile interface
interface BrowserProfile {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  lastUsed?: string;
  isActive?: boolean;
  tags?: ProfileTag[];
  settings?: {
    securitySettings?: BrowserSecuritySettings;
    [key: string]: any;
  };
}

// Mock data for now - will be replaced with API calls
const mockProfiles: BrowserProfile[] = [
  {
    id: 'profile-1',
    name: 'Work Profile',
    description: 'For work-related browsing and automation',
    createdAt: '2025-01-10T10:00:00Z',
    lastUsed: '2025-01-15T14:30:00Z',
    tags: [
      { id: 'work', name: 'Work', color: 'blue' },
      { id: 'secure', name: 'Secure', color: 'green' }
    ],
  },
  {
    id: 'profile-2',
    name: 'Testing Profile',
    description: 'For testing websites and applications',
    createdAt: '2025-01-12T09:15:00Z',
    lastUsed: '2025-01-14T16:45:00Z',
    tags: [
      { id: 'testing', name: 'Testing', color: 'yellow' },
      { id: 'development', name: 'Development', color: 'purple' }
    ],
  },
];

const formatRelativeTime = (dateString: string) => {
  const date = new Date(dateString);
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return date.toLocaleDateString();
};

export function BrowserPage() {
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileDescription, setNewProfileDescription] = useState('');
  const [showSecuritySettings, setShowSecuritySettings] = useState(false);
  const [securitySettings, setSecuritySettings] = useState<BrowserSecuritySettings>({
    allowedOrigins: [],
    blockedOrigins: [],
  });
  const [isClosingAll, setIsClosingAll] = useState(false);
  const [launchingProfiles, setLaunchingProfiles] = useState<Set<string>>(new Set());
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [editingProfile, setEditingProfile] = useState<BrowserProfile | null>(null);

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
      const response = await api.listBrowserProfiles();
      setProfiles(response.profiles || []);
    } catch (error) {
      console.error('Failed to load browser profiles:', error);
    } finally {
      setLoading(false);
    }
  };


  const handleCreateProfile = async () => {
    if (newProfileName.trim()) {
      try {
        const profileData = {
          name: newProfileName.trim(),
          description: newProfileDescription.trim(),
          settings: {
            securitySettings: showSecuritySettings ? securitySettings : undefined,
          },
        };

        const response = await api.createBrowserProfile(profileData);

        // Refresh the profile list
        await loadProfiles();

        // Reset form
        setNewProfileName('');
        setNewProfileDescription('');
        setShowSecuritySettings(false);
        setSecuritySettings({
          allowedOrigins: [],
          blockedOrigins: [],
        });
        setShowCreateModal(false);
      } catch (error) {
        console.error('Failed to create browser profile:', error);
        // TODO: Show error toast
      }
    }
  };

  const handleLaunchProfile = async (profileId: string) => {
    try {
      console.log('Launching profile via browser tool:', profileId);

      // Set loading state for this profile
      setLaunchingProfiles(prev => new Set(prev).add(profileId));

      // Use the existing browse_website tool with the browserProfile parameter
      const response = await api.executeAgentTool(
        'browser-explorer', // Agent ID
        'browse_website', // Tool name
        {
          url: 'about:blank', // Default starting page
          browserProfile: profileId, // Use the browser profile
          headless: false, // Visible browser
          profileMode: 'isolated', // Use isolated profile for faster launch and true separation
        }
      );

      if (!response.isError) {
        console.log('✅ Profile launched successfully via browser tool');
        // Refresh profiles to get updated lastUsed time (profile marked as used by session manager)
        await loadProfiles();
      } else {
        console.error('❌ Failed to launch profile via browser tool:', response.content);
        // TODO: Show error toast
      }
    } catch (error) {
      console.error('Failed to launch browser profile via browser tool:', error);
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
      await api.deleteBrowserProfile(profileId);
      // Refresh the profile list
      await loadProfiles();
    } catch (error) {
      console.error('Failed to delete browser profile:', error);
      // TODO: Show error toast
    }
  };

  const handleCloseAllBrowsers = async () => {
    try {
      setIsClosingAll(true);
      console.log('Closing all browser sessions...');

      const response = await api.closeAllBrowserSessions();

      if (!response.isError) {
        console.log('✅ All browser sessions closed successfully');
        // Refresh profiles to update any state changes
        await loadProfiles();
      } else {
        console.error('❌ Failed to close all browser sessions:', response.content);
        // TODO: Show error toast
      }
    } catch (error) {
      console.error('Failed to close all browser sessions:', error);
      // TODO: Show error toast
    } finally {
      setIsClosingAll(false);
    }
  };

  const handleSaveSettings = async () => {
    if (!editingProfile) return;

    try {
      await api.updateBrowserProfile(editingProfile.id, {
        name: editingProfile.name,
        description: editingProfile.description,
        settings: editingProfile.settings,
      });

      // Refresh profiles list
      await loadProfiles();

      // Close modal
      setShowSettingsModal(false);
      setEditingProfile(null);
    } catch (error) {
      console.error('Failed to update browser profile:', error);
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
    <div
      className="h-full flex flex-col bg-neutral-50 dark:bg-neutral-900"
      data-testid="browser-profiles-page"
    >
      {/* Header */}
      <div className="flex-shrink-0 p-6 border-b border-neutral-200 dark:border-neutral-700">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">
              Browser Profiles
            </h1>
            <p className="text-sm text-neutral-600 dark:text-neutral-400 mt-1">
              Create and manage persistent browser profiles for automation tasks
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={handleCloseAllBrowsers}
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
                  Close All Browsers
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
            <p className="text-neutral-600 dark:text-neutral-400">Loading browser profiles...</p>
          </div>
        ) : profiles.length === 0 ? (
          // Empty state
          <div className="flex flex-col items-center justify-center h-full text-center">
            <div className="w-16 h-16 bg-neutral-100 dark:bg-neutral-800 rounded-full flex items-center justify-center mb-4">
              <Monitor className="w-8 h-8 text-neutral-400" />
            </div>
            <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
              No browser profiles yet
            </h3>
            <p className="text-neutral-600 dark:text-neutral-400 mb-4 max-w-md">
              Create your first browser profile to maintain persistent login sessions and browsing
              state for automation tasks.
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
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
                {filteredProfiles.map(profile => (
                  <ProfileCard
                    key={profile.id}
                    id={profile.id}
                    name={profile.name}
                    description={profile.description}
                    icon={<Globe size={20} />}
                    isActive={profile.isActive}
                    tags={profile.tags}
                    onTagClick={handleTagClick}
                    metadata={{
                      createdAt: profile.createdAt,
                      lastUsed: profile.lastUsed,
                    }}
                    actions={{
                      launch: {
                        label: 'Launch',
                        icon: <Globe size={16} />,
                        onClick: () => handleLaunchProfile(profile.id),
                        isLoading: launchingProfiles.has(profile.id),
                        loadingText: 'Launching...',
                      },
                      settings: {
                        onClick: () => {
                          setEditingProfile(profile);
                          setShowSettingsModal(true);
                        },
                      },
                      delete: {
                        onClick: () => handleDeleteProfile(profile.id),
                      },
                    }}
                    securityIndicator={{
                      show: !!profile.settings?.securitySettings,
                      icon: <Shield size={16} />,
                      title: 'Security settings enabled',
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
          <div className="bg-white dark:bg-neutral-800 rounded-lg p-6 w-full max-w-md mx-4">
            <h2 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4">
              Create New Browser Profile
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
                  placeholder="e.g., Work Profile"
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
                  placeholder="Describe what this profile will be used for"
                  rows={3}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                />
              </div>

              {/* Security Settings Toggle */}
              <div className="border-t border-neutral-200 dark:border-neutral-700 pt-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Shield size={16} className="text-blue-500" />
                    <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                      Security Settings
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowSecuritySettings(!showSecuritySettings)}
                    className="text-sm text-primary-600 hover:text-primary-700 dark:text-primary-400 dark:hover:text-primary-300"
                  >
                    {showSecuritySettings ? 'Hide' : 'Configure'}
                  </button>
                </div>
                {showSecuritySettings && (
                  <div className="mt-4 space-y-3 bg-neutral-50 dark:bg-neutral-700/50 p-3 rounded-lg">
                    <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-2">
                      Leave empty to allow all origins. Blocked origins take precedence.
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                        Blocked Origins (one per line)
                      </label>
                      <textarea
                        value={securitySettings.blockedOrigins?.join('\n') || ''}
                        onChange={e =>
                          setSecuritySettings(prev => ({
                            ...prev,
                            blockedOrigins: e.target.value.split('\n').filter(d => d.trim()),
                          }))
                        }
                        placeholder="https://*.ads.com&#10;https://malicious-site.com"
                        rows={2}
                        className="w-full px-2 py-1 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                        Allowed Origins (one per line) - Optional
                      </label>
                      <textarea
                        value={securitySettings.allowedOrigins?.join('\n') || ''}
                        onChange={e =>
                          setSecuritySettings(prev => ({
                            ...prev,
                            allowedOrigins: e.target.value.split('\n').filter(d => d.trim()),
                          }))
                        }
                        placeholder="https://*.company.com&#10;https://trusted-site.com"
                        rows={2}
                        className="w-full px-2 py-1 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                      />
                      <div className="text-xs text-neutral-500 dark:text-neutral-500 mt-1">
                        If specified, only these origins will be allowed (plus any not blocked
                        above)
                      </div>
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
          <div className="bg-white dark:bg-neutral-800 rounded-lg p-6 w-full max-w-2xl mx-4 max-h-[80vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-medium text-neutral-900 dark:text-neutral-100">
                Settings - {editingProfile.name}
              </h2>
              <button
                onClick={() => {
                  setShowSettingsModal(false);
                  setEditingProfile(null);
                }}
                className="p-1 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300"
              >
                <X size={16} />
              </button>
            </div>

            <div className="space-y-6">
              {/* Basic Information */}
              <div>
                <h3 className="text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-3">
                  Profile Information
                </h3>
                <div className="space-y-3">
                  <div>
                    <label className="block text-sm text-neutral-600 dark:text-neutral-400 mb-1">
                      Name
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
                    <label className="block text-sm text-neutral-600 dark:text-neutral-400 mb-1">
                      Description
                    </label>
                    <textarea
                      value={editingProfile.description || ''}
                      onChange={e =>
                        setEditingProfile(prev =>
                          prev ? { ...prev, description: e.target.value } : null
                        )
                      }
                      rows={3}
                      className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                    />
                  </div>
                </div>
              </div>

              {/* Security Settings */}
              <div>
                <h3 className="text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-3">
                  Security Settings
                </h3>
                <div className="bg-neutral-50 dark:bg-neutral-700/50 p-4 rounded-lg space-y-4">
                  {editingProfile.settings?.securitySettings ? (
                    <>
                      {editingProfile.settings.securitySettings.blockedOrigins &&
                        editingProfile.settings.securitySettings.blockedOrigins.length > 0 && (
                          <div>
                            <label className="block text-sm font-medium text-neutral-600 dark:text-neutral-400 mb-2">
                              Blocked Origins
                            </label>
                            <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded p-3">
                              <div className="text-sm text-red-800 dark:text-red-300 space-y-1">
                                {editingProfile.settings.securitySettings.blockedOrigins.map(
                                  (origin, index) => (
                                    <div key={index} className="font-mono text-xs">
                                      🚫 {origin}
                                    </div>
                                  )
                                )}
                              </div>
                            </div>
                          </div>
                        )}

                      {editingProfile.settings.securitySettings.allowedOrigins &&
                        editingProfile.settings.securitySettings.allowedOrigins.length > 0 && (
                          <div>
                            <label className="block text-sm font-medium text-neutral-600 dark:text-neutral-400 mb-2">
                              Allowed Origins
                            </label>
                            <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded p-3">
                              <div className="text-sm text-green-800 dark:text-green-300 space-y-1">
                                {editingProfile.settings.securitySettings.allowedOrigins.map(
                                  (origin, index) => (
                                    <div key={index} className="font-mono text-xs">
                                      ✅ {origin}
                                    </div>
                                  )
                                )}
                              </div>
                            </div>
                          </div>
                        )}

                      {(!editingProfile.settings.securitySettings.blockedOrigins ||
                        editingProfile.settings.securitySettings.blockedOrigins.length === 0) &&
                        (!editingProfile.settings.securitySettings.allowedOrigins ||
                          editingProfile.settings.securitySettings.allowedOrigins.length === 0) && (
                          <div className="text-center py-4 text-neutral-500 dark:text-neutral-400">
                            <Shield className="w-8 h-8 mx-auto mb-2 opacity-50" />
                            <p className="text-sm">No security restrictions configured</p>
                            <p className="text-xs">All origins are allowed</p>
                          </div>
                        )}
                    </>
                  ) : (
                    <div className="text-center py-4 text-neutral-500 dark:text-neutral-400">
                      <Globe className="w-8 h-8 mx-auto mb-2 opacity-50" />
                      <p className="text-sm">No security settings configured</p>
                      <p className="text-xs">All origins are allowed</p>
                    </div>
                  )}
                </div>
              </div>

              {/* Profile Statistics */}
              <div>
                <h3 className="text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-3">
                  Profile Details
                </h3>
                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <span className="text-neutral-600 dark:text-neutral-400">Created:</span>
                    <div className="text-neutral-900 dark:text-neutral-100">
                      {formatRelativeTime(editingProfile.createdAt)}
                    </div>
                  </div>
                  <div>
                    <span className="text-neutral-600 dark:text-neutral-400">Last Used:</span>
                    <div className="text-neutral-900 dark:text-neutral-100">
                      {editingProfile.lastUsed
                        ? formatRelativeTime(editingProfile.lastUsed)
                        : 'Never'}
                    </div>
                  </div>
                  <div>
                    <span className="text-neutral-600 dark:text-neutral-400">Status:</span>
                    <div className="text-neutral-900 dark:text-neutral-100">
                      {editingProfile.isActive ? (
                        <span className="text-green-600 dark:text-green-400">Active</span>
                      ) : (
                        <span className="text-neutral-500">Inactive</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <span className="text-neutral-600 dark:text-neutral-400">Profile ID:</span>
                    <div className="text-neutral-900 dark:text-neutral-100 font-mono text-xs">
                      {editingProfile.id}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex gap-3 mt-6">
              <button
                onClick={() => {
                  setShowSettingsModal(false);
                  setEditingProfile(null);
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
