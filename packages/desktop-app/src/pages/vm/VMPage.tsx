import { useEffect, useState } from 'react';

import { VMInstance, VMProfile } from '@aglit-ai/types';
import { Cpu, Info, Plus, Server, Settings } from 'lucide-react';

import {
  ActionConfig,
  BaseListItem,
  DetailView,
  FilterPill,
  SearchList,
  SearchListLayout,
  TabConfig,
} from '../../components/layouts';
import api from '../../hooks/api';
import { ActionsTab } from './components/tabs/ActionsTab';
import { ResourcesTab } from './components/tabs/ResourcesTab';
import { VMInfoTab } from './components/tabs/VMInfoTab';

// VM Data interface extending BaseListItem
interface VMCardData extends BaseListItem {
  isProfile: boolean;
  status?: string;
  resources?: {
    cpu: number;
    memory: number;
    vram?: number;
    disk?: number;
  };
}

export function VMPage() {
  const [vmData, setVmData] = useState<VMCardData[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedVMId, setSelectedVMId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'profiles' | 'instances' | 'running' | 'stopped'>(
    'all'
  );
  const [error, setError] = useState<string | null>(null);
  const [launchingVMs, setLaunchingVMs] = useState<Set<string>>(new Set());

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);

      // Load VM profiles and instances
      const [profilesData, instancesData] = await Promise.all([
        api.call({ method: 'GET', path: '/vm-profiles/' }),
        api.call({ method: 'GET', path: '/vms/' }),
      ]);

      // Combine profiles and instances into card data
      const cards: VMCardData[] = [];

      // Add profiles as cards
      if (profilesData.success && profilesData.data) {
        profilesData.data.forEach((profile: VMProfile) => {
          cards.push({
            id: profile.id,
            name: profile.name,
            description: profile.description || `${profile.ostype} VM template`,
            isProfile: true,
            createdAt: profile.createdAt,
            resources: {
              cpu: profile.resources.cpu,
              memory: profile.resources.memory,
              vram: profile.resources.vram,
              disk: profile.resources.disk,
            },
            tags: [
              { id: 'profile', name: 'Profile', color: 'blue' },
              { id: profile.ostype.toLowerCase(), name: profile.ostype, color: 'gray' },
            ],
          });
        });
      }

      // Add instances as cards
      if (instancesData.success && instancesData.data) {
        instancesData.data.forEach((instance: VMInstance) => {
          const statusColor =
            instance.status === 'running'
              ? 'green'
              : instance.status === 'paused'
                ? 'yellow'
                : 'gray';

          cards.push({
            id: instance.id,
            name: instance.name,
            description: `VM Instance - ${instance.status}`,
            isProfile: false,
            isActive: instance.status === 'running',
            status: instance.status,
            createdAt: instance.createdAt,
            lastUsed: instance.lastStarted,
            tags: [
              { id: 'instance', name: 'Instance', color: 'purple' },
              { id: instance.status, name: instance.status, color: statusColor },
            ],
          });
        });
      }

      // Handle errors
      if (!profilesData.success) {
        console.error('Failed to load profiles:', profilesData.error);
      }
      if (!instancesData.success) {
        console.error('Failed to load instances:', instancesData.error);
        if (!instancesData.needsInstallation) {
          setError(instancesData.error);
        }
      }

      setVmData(cards);

      // Set initial selection
      setSelectedVMId(prev => {
        if (prev && cards.some((vm: VMCardData) => vm.id === prev)) {
          return prev;
        }
        return cards.length > 0 ? cards[0].id : null;
      });

      setLoading(false);
    } catch (error: any) {
      console.error('Failed to load VM data:', error);
      setError(error.message || 'Failed to load VM data');
      setLoading(false);
    }
  };

  const createVMFromProfile = async (profileId: string) => {
    try {
      setLaunchingVMs(prev => new Set(prev).add(profileId));

      await api.call({
        method: 'POST',
        path: '/vms',
        body: { profileId },
      });

      await loadData();
    } catch (error: any) {
      console.error('Failed to create VM:', error);
      setError(error.message);
    } finally {
      setLaunchingVMs(prev => {
        const newSet = new Set(prev);
        newSet.delete(profileId);
        return newSet;
      });
    }
  };

  const controlVM = async (instanceId: string, action: 'start' | 'stop' | 'pause' | 'resume') => {
    try {
      setLaunchingVMs(prev => new Set(prev).add(instanceId));

      await api.call({
        method: 'POST',
        path: `/vms/${instanceId}/${action}`,
        body: {},
      });

      setTimeout(() => loadData(), 1000);
    } catch (error: any) {
      console.error(`Failed to ${action} VM:`, error);
      setError(error.message);
    } finally {
      setTimeout(() => {
        setLaunchingVMs(prev => {
          const newSet = new Set(prev);
          newSet.delete(instanceId);
          return newSet;
        });
      }, 1000);
    }
  };

  const deleteVM = async (vmId: string) => {
    if (!confirm('Are you sure you want to delete this VM? This action cannot be undone.')) {
      return;
    }

    try {
      await api.call({
        method: 'DELETE',
        path: `/vms/${vmId}`,
      });

      setVmData(prev => prev.filter(vm => vm.id !== vmId));
      if (selectedVMId === vmId) {
        setSelectedVMId(null);
      }
    } catch (error: any) {
      console.error('Failed to delete VM:', error);
      setError(error.message);
    }
  };

  const handleVMAction = async (action: string, vmId: string) => {
    const vm = vmData.find(v => v.id === vmId);
    if (!vm) return;

    switch (action) {
      case 'create':
        if (vm.isProfile) {
          await createVMFromProfile(vmId);
        }
        break;
      case 'start':
        if (!vm.isProfile) {
          await controlVM(vmId, 'start');
        }
        break;
      case 'stop':
        if (!vm.isProfile) {
          await controlVM(vmId, 'stop');
        }
        break;
      case 'pause':
        if (!vm.isProfile) {
          await controlVM(vmId, 'pause');
        }
        break;
      case 'resume':
        if (!vm.isProfile) {
          await controlVM(vmId, 'resume');
        }
        break;
      case 'delete':
        await deleteVM(vmId);
        break;
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const formatMemory = (mb: number) => {
    if (mb >= 1024) {
      return `${(mb / 1024).toFixed(1)}GB`;
    }
    return `${mb}MB`;
  };

  // Get selected VM
  const selectedVM = vmData.find(vm => vm.id === selectedVMId) || null;

  // Filter VMs based on selected filters
  const filteredVMs = vmData.filter(vm => {
    // Status filter
    if (filter === 'profiles' && !vm.isProfile) return false;
    if (filter === 'instances' && vm.isProfile) return false;
    if (filter === 'running' && (!vm.isActive || vm.isProfile)) return false;
    if (filter === 'stopped' && (vm.isActive || vm.isProfile)) return false;

    // Search filter
    const query = searchQuery.trim().toLowerCase();
    if (query) {
      const searchableText = [vm.name, vm.description, ...(vm.tags?.map(tag => tag.name) || [])]
        .join(' ')
        .toLowerCase();

      if (!searchableText.includes(query)) return false;
    }

    return true;
  });

  // Count for filter pills
  const counts = {
    all: vmData.length,
    profiles: vmData.filter(vm => vm.isProfile).length,
    instances: vmData.filter(vm => !vm.isProfile).length,
    running: vmData.filter(vm => vm.isActive && !vm.isProfile).length,
    stopped: vmData.filter(vm => !vm.isActive && !vm.isProfile).length,
  };

  // Filter pills configuration
  const filters: FilterPill[] = [
    { id: 'all', label: 'All VMs', count: counts.all },
    { id: 'profiles', label: 'Profiles', count: counts.profiles },
    { id: 'instances', label: 'Instances', count: counts.instances },
    { id: 'running', label: 'Running', count: counts.running },
    { id: 'stopped', label: 'Stopped', count: counts.stopped },
  ];

  // Tab configuration for detail panel
  const tabs: TabConfig[] = [
    {
      id: 'info',
      label: 'VM Info',
      icon: <Info size={16} />,
      component: VMInfoTab,
    },
    {
      id: 'resources',
      label: 'Resources',
      icon: <Cpu size={16} />,
      component: ResourcesTab,
      badge: selectedVM?.resources ? '⚡' : undefined,
    },
    {
      id: 'actions',
      label: 'Actions',
      icon: <Settings size={16} />,
      component: (props: any) => (
        <ActionsTab
          {...props}
          onAction={handleVMAction}
          isLoading={selectedVM ? launchingVMs.has(selectedVM.id) : false}
        />
      ),
    },
  ];

  // Actions for detail panel (quick actions in header)
  const actions: ActionConfig[] = selectedVM
    ? [
        {
          id: 'refresh',
          label: 'Refresh',
          variant: 'secondary',
          loading: loading,
          onClick: loadData,
        },
        ...(selectedVM.isProfile
          ? [
              {
                id: 'create-vm',
                label: launchingVMs.has(selectedVM.id) ? 'Creating...' : 'Create VM',
                variant: 'primary' as const,
                icon: <Plus size={16} />,
                loading: launchingVMs.has(selectedVM.id),
                onClick: () => handleVMAction('create', selectedVM.id),
              },
            ]
          : [
              {
                id: 'control-vm',
                label: selectedVM.status === 'running' ? 'Pause' : 'Start',
                variant: 'primary' as const,
                icon: <Server size={16} />,
                loading: launchingVMs.has(selectedVM.id),
                onClick: () =>
                  handleVMAction(
                    selectedVM.status === 'running' ? 'pause' : 'start',
                    selectedVM.id
                  ),
              },
            ]),
      ]
    : [];

  // Custom list item renderer to include VM-specific details
  const renderListItem = (item: VMCardData, isSelected: boolean, onClick: () => void) => (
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
          <Server className="w-5 h-5" />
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
          {item.resources && (
            <div className={`text-xs mt-1 ${isSelected ? 'text-blue-300' : 'text-blue-600'}`}>
              {item.resources.cpu} cores, {formatMemory(item.resources.memory)}
            </div>
          )}
          {item.isActive && (
            <div className={`text-xs mt-1 ${isSelected ? 'text-green-300' : 'text-green-600'}`}>
              {item.isProfile ? 'Template' : item.status === 'running' ? 'Running' : 'Active'}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="h-full">
      <SearchListLayout selectedId={selectedVMId} onBack={() => setSelectedVMId(null)}>
        <SearchList
          items={filteredVMs}
          selectedId={selectedVMId}
          onSelect={setSelectedVMId}
          loading={loading}
          error={error}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchPlaceholder="Search VMs..."
          filters={filters}
          activeFilter={filter}
          onFilterChange={filterId => setFilter(filterId as typeof filter)}
          onCreateAction={loadData}
          createButtonText="Refresh"
          emptyStateTitle="No virtual machines yet"
          emptyStateDescription="Create your first VM from a profile"
        />

        <DetailView
          item={selectedVM}
          tabs={tabs}
          actions={actions}
          title={selectedVM?.name}
          subtitle={
            selectedVM?.description || (selectedVM?.isProfile ? 'VM template' : 'VM instance')
          }
          emptyStateTitle="Select a virtual machine to view details"
          emptyStateDescription="Choose a VM or template from the list"
          onBack={() => setSelectedVMId(null)}
        />
      </SearchListLayout>
    </div>
  );
}
