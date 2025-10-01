import { Edit3, Globe, History, Info, Plus, Search, Shield, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { OnlineStatusIndicator } from '../../components/agents/OnlineStatusIndicator';
import { ActionConfig, BaseListItem, DetailPanel, FilterPill, FilterPills, ListSidebar, TabConfig, TwoPaneLayout } from '../../components/layouts';
import { GradientButton } from '../../components/universal/GradientButton';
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
  settings?: {
    securitySettings?: BrowserSecuritySettings;
    [key: string]: any;
  };
}


const ProfileInfoTabContent = ({ item }: { item: BrowserProfile }) => (
  <ProfileInfoTab item={item} />
);

const SecuritySettingsTabContent = ({ item, onUpdate }: { item: BrowserProfile; onUpdate?: () => void }) => (
  <SecuritySettingsTab item={item} onUpdate={onUpdate} />
);

const SessionHistoryTabContent = ({ item }: { item: BrowserProfile }) => (
  <SessionHistoryTab item={item} />
);


export function BrowserPage() {
  const toast = useToast();
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<'all'>('all');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileDescription, setNewProfileDescription] = useState('');
  const [launchingProfiles, setLaunchingProfiles] = useState<Set<string>>(new Set());
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [editingProfile, setEditingProfile] = useState<BrowserProfile | null>(null);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editProfileName, setEditProfileName] = useState('');
  const [editProfileDescription, setEditProfileDescription] = useState('');
  const [editProfileCategory, setEditProfileCategory] = useState('');
  const [newProfileCategory, setNewProfileCategory] = useState('');

  const loadProfiles = useCallback(async () => {
    try {
      setLoading(true);
      const response = await api.call<{ profiles: BrowserProfile[] }>({
        method: 'GET',
        path: '/browser-profiles'
      });

      const profileList = response.profiles || [];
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

  // Filtering logic
  const filteredProfiles = profiles.filter(profile => {
    // Search filter
    const query = searchQuery.trim().toLowerCase();
    if (query) {
      const searchableText = [
        profile.name,
        profile.description,
        ...(profile.tags?.map(tag => tag.name) || [])
      ].join(' ').toLowerCase();

      if (!searchableText.includes(query)) return false;
    }

    return true;
  });

  // Group filtered profiles by category (simple grouping for consistency)
  const groupedProfiles = useMemo(() => {
    const groups: Record<string, BrowserProfile[]> = {
      'Browser Profiles': filteredProfiles
    };

    return { groups, sortedCategories: ['Browser Profiles'] };
  }, [filteredProfiles]);

  // Filter pills configuration
  const filters: FilterPill[] = [
    { id: 'all', label: 'All Profiles', count: profiles.length }
  ];

  const tabs: TabConfig[] = useMemo(() => [
    {
      id: 'info',
      label: 'Profile Info',
      icon: <Info size={16} />,
      component: ProfileInfoTabContent,
    },
    {
      id: 'security',
      label: 'Security',
      icon: <Shield size={16} />,
      component: SecuritySettingsTabContent,
      additionalProps: {
        onUpdate: loadProfiles,
      },
    },
    {
      id: 'history',
      label: 'Sessions',
      icon: <History size={16} />,
      component: SessionHistoryTabContent,
    },
  ], [loadProfiles]);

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
          url: 'https://google.com' // Navigate to Google automatically
        }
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
      setEditProfileCategory(selectedProfile.tags?.[0]?.name || '');
      setShowEditModal(true);
    }
  };

  const handleSaveProfile = async () => {
    if (!editingProfile || !editProfileName.trim()) return;

    try {
      const tags = editProfileCategory.trim() ? [{
        id: editProfileCategory.trim().toLowerCase().replace(/\s+/g, '-'),
        name: editProfileCategory.trim()
      }] : [];

      const response = await api.call<{ profile: BrowserProfile }>({
        method: 'PUT',
        path: '/browser-profiles/:profileId',
        params: { profileId: editingProfile.id },
        body: {
          name: editProfileName.trim(),
          description: editProfileDescription.trim(),
          tags
        }
      });

      if (response.profile) {
        // Update profile in local state
        setProfiles(prev => prev.map(p =>
          p.id === editingProfile.id ? response.profile : p
        ).sort((a, b) => a.name.localeCompare(b.name)));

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
      const tags = newProfileCategory.trim() ? [{
        id: newProfileCategory.trim().toLowerCase().replace(/\s+/g, '-'),
        name: newProfileCategory.trim()
      }] : [];

      const response = await api.call<{ profile: BrowserProfile }>({
        method: 'POST',
        path: '/browser-profiles',
        body: {
          name: newProfileName.trim(),
          description: newProfileDescription.trim(),
          tags,
          settings: {}
        }
      });

      if (response.profile) {
        // Add new profile to local state and sort by name
        setProfiles(prev => {
          const newProfiles = [response.profile, ...prev];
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

    if (confirm('Are you sure you want to delete this browser profile? This action cannot be undone.')) {
      try {
        await api.call({
          method: 'DELETE',
          path: '/browser-profiles/:profileId',
          params: { profileId: selectedProfile.id }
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

  // Check if a profile is a default profile (cannot be edited or deleted)
  const isDefaultProfile = (profile: BrowserProfile) => {
    return profile.isDefault === true;
  };

  // Actions for detail panel
  const actions: ActionConfig[] = selectedProfile ? [
    {
      id: 'delete',
      label: 'Delete Profile',
      variant: 'destructive',
      icon: <Trash2 size={16} />,
      onClick: () => {
        if (confirm(`Are you sure you want to delete "${selectedProfile.name}"? This action cannot be undone.`)) {
          // TODO: Implement delete browser profile functionality
          console.log('Delete browser profile:', selectedProfile.id);
        }
      },
      disabled: isDefaultProfile(selectedProfile)
    },
    {
      id: 'launch',
      label: launchingProfiles.has(selectedProfile.id) ? 'Launching...' : 'Launch',
      variant: 'primary',
      icon: <Globe size={16} />,
      loading: launchingProfiles.has(selectedProfile.id),
      onClick: () => handleLaunchProfile(selectedProfile.id)
    }
  ] : [];

  // Custom list item renderer to include browser-specific icon
  const renderListItem = (item: BrowserProfile, isSelected: boolean, onClick: () => void) => (
    <div
      key={item.id}
      className={`px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
        isSelected
          ? 'sidebar-selected text-white shadow-lg'
          : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
      }`}
      onClick={onClick}
    >
      <div className="flex items-start gap-3 relative">
        {/* Online Status Indicator - Fixed top-right */}
        {item.isActive && (
          <div className="absolute top-0 right-0">
            <OnlineStatusIndicator isOnline={true} size="sm" />
          </div>
        )}

        <div
          className={`p-2 rounded-lg ${
            isSelected
              ? 'bg-white/15 text-white'
              : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300'
          }`}
        >
          <Globe className="w-5 h-5" />
        </div>
        <div className="flex-1 min-w-0 pr-6">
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
        </div>
      </div>
    </div>
  );

  return (
    <div className="h-full">
      <TwoPaneLayout>
        {/* Custom Grouped Browser Sidebar */}
        <div className="flex flex-col h-full flex-shrink-0 border-r border-primary-200/30 dark:border-primary-700/20 overflow-hidden">
          {/* Header */}
          <div className="px-4 pt-6 pb-3 border-b border-primary-200/30 dark:border-primary-700/20">
            <div className="flex items-center justify-between mb-3">
              <div className="text-sm font-medium bg-gradient-to-r from-primary-500 via-cyan-500 to-blue-500 bg-clip-text text-transparent">
                Browsers
              </div>
              <GradientButton onClick={() => setShowCreateModal(true)} variant="primary-light">
                <Plus size={16} /> Create
              </GradientButton>
            </div>
            <div className="text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
              Manage browser profiles and security settings for automated browser tasks
            </div>
          </div>

          {/* Search */}
          <div className="px-4 pt-3 pb-2">
            <div className="relative">
              <Search
                size={16}
                className="absolute left-3 top-1/2 transform -translate-y-1/2 text-neutral-400 dark:text-neutral-500"
              />
              <input
                type="text"
                placeholder="Search profiles..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full pl-10 pr-4 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
              />
            </div>
          </div>

          {/* Filters */}
          {filters.length > 0 && (
            <div className="px-4 pb-4">
              <FilterPills
                filters={filters}
                activeFilter={filter}
                onFilterChange={(filterId) => setFilter(filterId as typeof filter)}
              />
            </div>
          )}

          {/* Grouped Profile List */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-6">
            {loading ? (
              <div className="flex items-center justify-center h-full text-sm text-neutral-500 dark:text-neutral-400">
                <div className="w-4 h-4 mr-2 border-2 border-current border-t-transparent rounded-full animate-spin" />
                Loading...
              </div>
            ) : filteredProfiles.length === 0 ? (
              <div className="flex items-center justify-center text-center h-full">
                <div>
                  <div className="text-neutral-500 dark:text-neutral-400 text-sm mb-2">
                    No browser profiles yet
                  </div>
                  <div className="text-xs text-neutral-400 dark:text-neutral-500 mb-4">
                    Create your first browser profile
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {groupedProfiles.sortedCategories.map(category => (
                  <div key={category}>
                    {/* Category Header */}
                    <div className="text-xs font-semibold text-neutral-600 dark:text-neutral-400 uppercase tracking-wider mb-2 px-1">
                      {category}
                    </div>
                    {/* Profiles in Category */}
                    <div className="space-y-2">
                      {groupedProfiles.groups[category].map(profile => (
                        <div key={profile.id}>
                          {renderListItem(profile, selectedProfileId === profile.id, () => setSelectedProfileId(profile.id))}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <DetailPanel
          item={selectedProfile}
          tabs={tabs}
          actions={actions}
          title={selectedProfile ? (
            <div className="flex items-center gap-2">
              <span>{selectedProfile.name}</span>
              {!isDefaultProfile(selectedProfile) && (
                <div className="flex items-center">
                  <button
                    onClick={handleEditProfile}
                    className="p-1 text-neutral-400 hover:text-neutral-600 dark:text-neutral-500 dark:hover:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded transition-colors"
                    title="Edit profile"
                  >
                    <Edit3 size={14} />
                  </button>
                  <button
                    onClick={handleDeleteProfile}
                    className="p-1 text-neutral-400 hover:text-red-600 dark:text-neutral-500 dark:hover:text-red-400 hover:bg-neutral-100 dark:hover:bg-neutral-700 rounded transition-colors"
                    title="Delete profile"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              )}
            </div>
          ) : undefined}
          subtitle={selectedProfile?.description || 'Browser automation profile'}
          emptyStateTitle="Select a browser profile to view details"
          emptyStateDescription="Create a new profile or choose one from the list"
          headerPaddingClassName="px-6 sm:px-8 lg:px-12"
          tabPaddingClassName="px-6 sm:px-8 lg:px-12"
          contentPaddingClassName="px-6 sm:px-8 lg:px-12"
        />
      </TwoPaneLayout>

      {/* Create Profile Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white dark:bg-neutral-800 rounded-lg p-6 w-96 max-w-md mx-4">
            <h3 className="text-lg font-semibold mb-4 text-neutral-900 dark:text-neutral-100">Create Browser Profile</h3>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1 text-neutral-900 dark:text-neutral-100">Profile Name</label>
                <input
                  type="text"
                  value={newProfileName}
                  onChange={(e) => setNewProfileName(e.target.value)}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100"
                  placeholder="Enter profile name"
                  autoFocus
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1 text-neutral-900 dark:text-neutral-100">Description (Optional)</label>
                <textarea
                  value={newProfileDescription}
                  onChange={(e) => setNewProfileDescription(e.target.value)}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100"
                  placeholder="Brief description of this profile"
                  rows={3}
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1 text-neutral-900 dark:text-neutral-100">Category (Optional)</label>
                <input
                  type="text"
                  value={newProfileCategory}
                  onChange={(e) => setNewProfileCategory(e.target.value)}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100"
                  placeholder="e.g., Web Dev"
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
            <h3 className="text-lg font-semibold mb-4 text-neutral-900 dark:text-neutral-100">Edit Browser Profile</h3>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1 text-neutral-900 dark:text-neutral-100">Profile Name</label>
                <input
                  type="text"
                  value={editProfileName}
                  onChange={(e) => setEditProfileName(e.target.value)}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100"
                  placeholder="Enter profile name"
                  autoFocus
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1 text-neutral-900 dark:text-neutral-100">Description (Optional)</label>
                <textarea
                  value={editProfileDescription}
                  onChange={(e) => setEditProfileDescription(e.target.value)}
                  className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100"
                  placeholder="Brief description of this profile"
                  rows={3}
                />
              </div>

              <div>
                <label className="block text-sm font-medium mb-1 text-neutral-900 dark:text-neutral-100">Category (Optional)</label>
                <input
                  type="text"
                  value={editProfileCategory}
                  onChange={(e) => setEditProfileCategory(e.target.value)}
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
    </div>
  );
}
