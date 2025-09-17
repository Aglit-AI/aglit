import React, { useEffect, useState } from 'react';
import api from '../services/api';

import {
  Calendar,
  Chrome,
  ExternalLink,
  Globe,
  Monitor,
  Plus,
  Settings,
  Shield,
  Trash2,
  X,
} from 'lucide-react';

// Network access controls interface
interface NetworkAccessControls {
  allowedDomains?: string[];
  blockedDomains?: string[];
  allowedURLPatterns?: string[];
  blockedURLPatterns?: string[];
  allowAllByDefault: boolean;
  blockExternalImages?: boolean;
  blockExternalScripts?: boolean;
  blockThirdPartyCookies?: boolean;
  customHeaders?: { [key: string]: string };
}

// Browser Profile interface
interface BrowserProfile {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  lastUsed?: string;
  isActive?: boolean;
  settings?: {
    networkAccessControls?: NetworkAccessControls;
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
  },
  {
    id: 'profile-2',
    name: 'Testing Profile',
    description: 'For testing websites and applications',
    createdAt: '2025-01-12T09:15:00Z',
    lastUsed: '2025-01-14T16:45:00Z',
  },
];

export function BrowserPage() {
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileDescription, setNewProfileDescription] = useState('');
  const [showNetworkControls, setShowNetworkControls] = useState(false);
  const [networkControls, setNetworkControls] = useState<NetworkAccessControls>({
    allowAllByDefault: true,
    allowedDomains: [],
    blockedDomains: [],
    allowedURLPatterns: [],
    blockedURLPatterns: [],
  });
  const [isClosingAll, setIsClosingAll] = useState(false);
  const [launchingProfiles, setLaunchingProfiles] = useState<Set<string>>(new Set());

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

  const handleCreateProfile = async () => {
    if (newProfileName.trim()) {
      try {
        const profileData = {
          name: newProfileName.trim(),
          description: newProfileDescription.trim(),
          settings: {
            networkAccessControls: showNetworkControls ? networkControls : undefined,
          },
        };

        const response = await api.createBrowserProfile(profileData);

        // Refresh the profile list
        await loadProfiles();

        // Reset form
        setNewProfileName('');
        setNewProfileDescription('');
        setShowNetworkControls(false);
        setNetworkControls({
          allowAllByDefault: true,
          allowedDomains: [],
          blockedDomains: [],
          allowedURLPatterns: [],
          blockedURLPatterns: [],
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
          profileMode: 'isolated' // Use isolated profile for faster launch and true separation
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

  return (
    <div className="h-full flex flex-col bg-neutral-50 dark:bg-neutral-900">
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
          // Profile grid
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {profiles.map(profile => (
              <div
                key={profile.id}
                className="bg-white dark:bg-neutral-800 rounded-lg border border-neutral-200 dark:border-neutral-700 p-6 hover:shadow-lg transition-shadow"
              >
                <div className="flex items-start justify-between mb-4">
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-10 h-10 rounded-full flex items-center justify-center ${profile.isActive
                          ? 'bg-green-100 dark:bg-green-900'
                          : 'bg-neutral-100 dark:bg-neutral-700'
                        }`}
                    >
                      <Chrome
                        className={`w-5 h-5 ${profile.isActive
                            ? 'text-green-600 dark:text-green-400'
                            : 'text-neutral-600 dark:text-neutral-400'
                          }`}
                      />
                    </div>
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <h3 className="font-medium text-neutral-900 dark:text-neutral-100">
                          {profile.name}
                        </h3>
                        {profile.settings?.networkAccessControls && (
                          <Shield
                            className="w-4 h-4 text-blue-500"
                            title="Network controls enabled"
                          />
                        )}
                      </div>
                      {profile.isActive && (
                        <span className="text-xs text-green-600 dark:text-green-400 font-medium">
                          Active
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => {
                        /* TODO: Settings modal */
                      }}
                      className="p-1 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-300"
                    >
                      <Settings size={14} />
                    </button>
                    <button
                      onClick={() => handleDeleteProfile(profile.id)}
                      className="p-1 hover:bg-red-50 dark:hover:bg-red-900/20 rounded text-neutral-400 hover:text-red-600 dark:hover:text-red-400"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-4">
                  {profile.description || 'No description'}
                </p>

                <div className="space-y-2 mb-4 text-xs text-neutral-500 dark:text-neutral-500">
                  <div className="flex items-center gap-2">
                    <Calendar size={12} />
                    Created {formatRelativeTime(profile.createdAt)}
                  </div>
                  {profile.lastUsed && (
                    <div className="flex items-center gap-2">
                      <ExternalLink size={12} />
                      Last used {formatRelativeTime(profile.lastUsed)}
                    </div>
                  )}
                </div>

                <button
                  onClick={() => handleLaunchProfile(profile.id)}
                  disabled={launchingProfiles.has(profile.id)}
                  className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-primary-600 hover:bg-primary-700 disabled:bg-primary-400 text-white rounded-lg transition-colors"
                >
                  {launchingProfiles.has(profile.id) ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                      Launching...
                    </>
                  ) : (
                    <>
                      <ExternalLink size={16} />
                      Launch Browser
                    </>
                  )}
                </button>
              </div>
            ))}
          </div>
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

              {/* Network Access Controls Toggle */}
              <div className="border-t border-neutral-200 dark:border-neutral-700 pt-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Shield size={16} className="text-blue-500" />
                    <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                      Network Access Controls
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowNetworkControls(!showNetworkControls)}
                    className="text-sm text-primary-600 hover:text-primary-700 dark:text-primary-400 dark:hover:text-primary-300"
                  >
                    {showNetworkControls ? 'Hide' : 'Configure'}
                  </button>
                </div>
                {showNetworkControls && (
                  <div className="mt-4 space-y-3 bg-neutral-50 dark:bg-neutral-700/50 p-3 rounded-lg">
                    <div>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={networkControls.allowAllByDefault}
                          onChange={e =>
                            setNetworkControls(prev => ({
                              ...prev,
                              allowAllByDefault: e.target.checked,
                            }))
                          }
                          className="rounded"
                        />
                        <span className="text-xs text-neutral-600 dark:text-neutral-400">
                          Allow all websites by default
                        </span>
                      </label>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                        Blocked Domains (one per line)
                      </label>
                      <textarea
                        value={networkControls.blockedDomains?.join('\n') || ''}
                        onChange={e =>
                          setNetworkControls(prev => ({
                            ...prev,
                            blockedDomains: e.target.value.split('\n').filter(d => d.trim()),
                          }))
                        }
                        placeholder="*.ads.com&#10;malicious-site.com"
                        rows={2}
                        className="w-full px-2 py-1 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                      />
                    </div>

                    {!networkControls.allowAllByDefault && (
                      <div>
                        <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                          Allowed Domains (one per line)
                        </label>
                        <textarea
                          value={networkControls.allowedDomains?.join('\n') || ''}
                          onChange={e =>
                            setNetworkControls(prev => ({
                              ...prev,
                              allowedDomains: e.target.value.split('\n').filter(d => d.trim()),
                            }))
                          }
                          placeholder="*.company.com&#10;google.com"
                          rows={2}
                          className="w-full px-2 py-1 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-800 text-neutral-900 dark:text-neutral-100"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={networkControls.blockExternalImages || false}
                          onChange={e =>
                            setNetworkControls(prev => ({
                              ...prev,
                              blockExternalImages: e.target.checked,
                            }))
                          }
                          className="rounded text-xs"
                        />
                        <span className="text-xs text-neutral-600 dark:text-neutral-400">
                          Block images
                        </span>
                      </label>
                      <label className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={networkControls.blockThirdPartyCookies || false}
                          onChange={e =>
                            setNetworkControls(prev => ({
                              ...prev,
                              blockThirdPartyCookies: e.target.checked,
                            }))
                          }
                          className="rounded text-xs"
                        />
                        <span className="text-xs text-neutral-600 dark:text-neutral-400">
                          Block cookies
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
