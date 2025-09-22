import { Globe, History, Info, Shield } from 'lucide-react';
import { useEffect, useState } from 'react';

import { ActionConfig, BaseListItem, DetailPanel, FilterPill, ListSidebar, TabConfig, TwoPaneLayout } from '../../components/layouts';
import api from '../../hooks/api';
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
  settings?: {
    securitySettings?: BrowserSecuritySettings;
    [key: string]: any;
  };
}


export function BrowserPage() {
  const [profiles, setProfiles] = useState<BrowserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newProfileName, setNewProfileName] = useState('');
  const [newProfileDescription, setNewProfileDescription] = useState('');
  const [isClosingAll, setIsClosingAll] = useState(false);
  const [launchingProfiles, setLaunchingProfiles] = useState<Set<string>>(new Set());
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [editingProfile, setEditingProfile] = useState<BrowserProfile | null>(null);

  // Load profiles on component mount
  useEffect(() => {
    loadProfiles();
  }, []);

  const loadProfiles = async () => {
    try {
      setLoading(true);
      const response = await api.call<{ profiles: BrowserProfile[] }>({
        method: 'GET',
        path: '/browser-profiles'
      });

      const profileList = response.profiles || [];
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
      id: 'security',
      label: 'Security',
      icon: <Shield size={16} />,
      component: SecuritySettingsTab,
      badge: selectedProfile?.settings?.securitySettings ? '⚡' : undefined
    },
    {
      id: 'history',
      label: 'Sessions',
      icon: <History size={16} />,
      component: SessionHistoryTab
    }
  ];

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

  const handleCloseAllBrowsers = async () => {
    setIsClosingAll(true);
    try {
      await api.call({
        method: 'POST',
        path: '/agents/root-agent/tools/execute',
        body: {
          params: {
            name: 'close_browser',
            arguments: {
              closeAll: true
            }
          }
        }
      });
      console.log('✅ All browser sessions closed successfully');
    } catch (error) {
      console.error('Failed to close browsers:', error);
    } finally {
      setIsClosingAll(false);
    }
  };

  const handleDeleteProfile = async (profileId: string) => {
    if (window.confirm('Are you sure you want to delete this browser profile?')) {
      try {
        await api.call({
          method: 'DELETE',
          path: '/browser-profiles/:profileId',
          params: { profileId }
        });

        // Update local state after successful deletion
        setProfiles(prev => prev.filter(p => p.id !== profileId));
        if (selectedProfileId === profileId) {
          setSelectedProfileId(null);
        }
        console.log('✅ Browser profile deleted successfully');
      } catch (error) {
        console.error('Failed to delete profile:', error);
      }
    }
  };

  const handleEditProfile = () => {
    if (selectedProfile) {
      setEditingProfile(selectedProfile);
      setShowSettingsModal(true);
    }
  };

  // Actions for detail panel
  const actions: ActionConfig[] = selectedProfile ? [
    {
      id: 'close-all',
      label: isClosingAll ? 'Closing...' : 'Close All',
      variant: 'secondary',
      loading: isClosingAll,
      onClick: handleCloseAllBrowsers
    },
    {
      id: 'launch',
      label: launchingProfiles.has(selectedProfile.id) ? 'Launching...' : 'Launch Browser',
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
      <div className="flex items-start gap-3">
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
          {item.isActive && (
            <div className={`text-xs mt-1 ${isSelected ? 'text-green-300' : 'text-green-600'}`}>
              Active session
            </div>
          )}
          {item.settings?.securitySettings && (
            <div className={`text-xs mt-1 ${isSelected ? 'text-blue-300' : 'text-blue-600'}`}>
              <Shield size={12} className="inline mr-1" />
              Security enabled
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
          title="Browser Profiles"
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
          emptyStateTitle="No browser profiles yet"
          emptyStateDescription="Create your first browser profile"
        />

        <DetailPanel
          item={selectedProfile}
          tabs={tabs}
          actions={actions}
          title={selectedProfile?.name}
          subtitle={selectedProfile?.description || 'Browser automation profile'}
          emptyStateTitle="Select a browser profile to view details"
          emptyStateDescription="Create a new profile or choose one from the list"
        />
      </TwoPaneLayout>

      {/* Keep existing modals for now */}
      {/* Create Profile Modal and other modals would go here */}
    </div>
  );
}
