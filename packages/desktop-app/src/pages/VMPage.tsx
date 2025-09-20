import React, { useEffect, useState } from 'react';
import { Server, Plus, Play, Pause, Power, Cpu, Monitor } from 'lucide-react';
import { ProfileCard, ProfileTag } from '../components/common/ProfileCard';
import { ProfileFilter } from '../components/common/ProfileFilter';
import { VirtualBoxInstaller } from '../components/vm/VirtualBoxInstaller';
import { VMProfile, VMInstance, VMStatus } from '@aglit-ai/types';
import { getApiUrl } from '../config/api';

interface VMCardData {
  id: string;
  name: string;
  description: string;
  isProfile: boolean;
  isActive?: boolean;
  status?: string;
  tags?: ProfileTag[];
  createdAt: string;
  lastUsed?: string;
  resources?: {
    cpu: number;
    memory: number;
    vram?: number;
  };
}

export function VMPage() {
  const [vmData, setVmData] = useState<VMCardData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [launchingVMs, setLaunchingVMs] = useState<Set<string>>(new Set());
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [selectedStatus, setSelectedStatus] = useState('all');
  const [virtualBoxInstalled, setVirtualBoxInstalled] = useState<boolean | null>(null);

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);

      // First check VirtualBox installation status
      const [profilesResponse, instancesResponse, vboxStatusResponse] = await Promise.all([
        fetch(getApiUrl('/vm-profiles')),
        fetch(getApiUrl('/vms')),
        fetch(getApiUrl('/vm-installation/status'))
      ]);

      // Check VirtualBox status
      const vboxStatusData = await vboxStatusResponse.json();
      if (vboxStatusData.success) {
        setVirtualBoxInstalled(vboxStatusData.data.isInstalled);
      }

      const profilesData = await profilesResponse.json();
      const instancesData = await instancesResponse.json();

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
              vram: profile.resources.vram
            },
            tags: [
              { id: 'profile', name: 'Profile', color: 'blue' },
              { id: profile.ostype.toLowerCase(), name: profile.ostype, color: 'gray' }
            ]
          });
        });
      }

      // Add instances as cards
      if (instancesData.success && instancesData.data) {
        instancesData.data.forEach((instance: VMInstance) => {
          const statusColor = instance.status === 'running' ? 'green' :
                             instance.status === 'paused' ? 'yellow' : 'gray';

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
              { id: instance.status, name: instance.status, color: statusColor }
            ]
          });
        });
      }

      // Handle errors
      if (!profilesData.success) {
        console.error('Failed to load profiles:', profilesData.error);
      }
      if (!instancesData.success) {
        console.error('Failed to load instances:', instancesData.error);
        // Don't set error if it's just VirtualBox not being installed
        // The installer component will handle that
        if (!instancesData.error?.includes('VirtualBox') && !instancesData.error?.includes('VBoxManage')) {
          setError(instancesData.error);
        }
      }

      setVmData(cards);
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

      const response = await fetch(getApiUrl('/vms'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId })
      });

      if (!response.ok) {
        throw new Error(`Failed to create VM: ${response.status}`);
      }

      // Refresh data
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

      const response = await fetch(getApiUrl(`/vms/${instanceId}/${action}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });

      if (!response.ok) {
        throw new Error(`Failed to ${action} VM: ${response.status}`);
      }

      // Refresh data after a delay to allow status to update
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
      const response = await fetch(getApiUrl(`/vms/${vmId}`), {
        method: 'DELETE'
      });

      if (!response.ok) {
        throw new Error(`Failed to delete VM: ${response.status}`);
      }

      await loadData();
    } catch (error: any) {
      console.error('Failed to delete VM:', error);
      setError(error.message);
    }
  };

  const handleVirtualBoxInstalled = () => {
    // Reload data after VirtualBox is installed
    setVirtualBoxInstalled(true);
    loadData();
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

  // Filter VMs based on selected filters
  const filteredVMs = vmData.filter(vm => {
    // Tag filter
    if (selectedTags.length > 0) {
      const vmTagIds = vm.tags?.map(tag => tag.id) || [];
      if (!selectedTags.some(tag => vmTagIds.includes(tag))) {
        return false;
      }
    }

    // Status filter
    if (selectedStatus !== 'all') {
      if (selectedStatus === 'profiles' && !vm.isProfile) return false;
      if (selectedStatus === 'instances' && vm.isProfile) return false;
      if (selectedStatus === 'running' && (!vm.isActive || vm.isProfile)) return false;
      if (selectedStatus === 'stopped' && (vm.isActive || vm.isProfile)) return false;
    }

    return true;
  });

  // Get all unique tags for filter
  const allTags: ProfileTag[] = [];
  const seenTags = new Set();
  vmData.forEach(vm => {
    vm.tags?.forEach(tag => {
      if (!seenTags.has(tag.id)) {
        seenTags.add(tag.id);
        allTags.push(tag);
      }
    });
  });

  return (
    <div className="h-full flex flex-col bg-neutral-50 dark:bg-dark-surface-100">
      {/* Header */}
      <div className="px-6 py-6 border-b border-neutral-200 dark:border-neutral-700">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Server className="w-8 h-8 text-blue-600" />
            <div>
              <h1 className="text-2xl font-bold text-neutral-900 dark:text-white">
                Virtual Machines
              </h1>
              <p className="text-neutral-600 dark:text-neutral-400">
                Manage VM profiles and instances for secure agent execution
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={loadData}
              disabled={loading}
              className="px-4 py-2 bg-neutral-200 hover:bg-neutral-300 dark:bg-neutral-700 dark:hover:bg-neutral-600 text-neutral-700 dark:text-neutral-200 rounded-lg transition-colors"
            >
              Refresh
            </button>
          </div>
        </div>
      </div>

      {/* Error Banner */}
      {error && (
        <div className="mx-6 mt-4 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
          <p className="text-red-800 dark:text-red-200 text-sm">{error}</p>
        </div>
      )}

      {/* VirtualBox Installation Check */}
      {virtualBoxInstalled === false && (
        <div className="px-6 py-4">
          <VirtualBoxInstaller onInstallationComplete={handleVirtualBoxInstalled} />
        </div>
      )}

      {/* Filters */}
      {virtualBoxInstalled !== false && (
        <div className="px-6 py-4">
          <ProfileFilter
            selectedTags={selectedTags}
            selectedStatus={selectedStatus}
            onTagToggle={(tagId) => {
              if (selectedTags.includes(tagId)) {
                setSelectedTags(selectedTags.filter(t => t !== tagId));
              } else {
                setSelectedTags([...selectedTags, tagId]);
              }
            }}
            onStatusChange={setSelectedStatus}
            onClearFilters={() => {
              setSelectedTags([]);
              setSelectedStatus('all');
            }}
            availableTags={allTags}
            statusFilters={[
              { id: 'all', name: 'All VMs' },
              { id: 'profiles', name: 'Profiles' },
              { id: 'instances', name: 'Instances' },
              { id: 'running', name: 'Running' },
              { id: 'stopped', name: 'Stopped' }
            ]}
          />
        </div>
      )}

      {/* VM Cards Grid */}
      <div className="flex-1 overflow-y-auto px-6 pb-6">
        {virtualBoxInstalled === false ? (
          <div className="flex items-center justify-center h-64">
            <div className="text-center">
              <Server className="w-12 h-12 text-neutral-400 mx-auto mb-4" />
              <div className="text-neutral-500">VirtualBox Required</div>
              <div className="text-sm text-neutral-400 mt-1">
                Install VirtualBox above to manage virtual machines
              </div>
            </div>
          </div>
        ) : loading ? (
          <div className="flex items-center justify-center h-64">
            <div className="text-neutral-500">Loading virtual machines...</div>
          </div>
        ) : filteredVMs.length === 0 ? (
          <div className="flex items-center justify-center h-64">
            <div className="text-center">
              <Server className="w-12 h-12 text-neutral-400 mx-auto mb-4" />
              <div className="text-neutral-500">No virtual machines found</div>
              <div className="text-sm text-neutral-400 mt-1">
                {vmData.length === 0 ? 'Create your first VM from a profile' : 'Try adjusting your filters'}
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
            {filteredVMs.map((vm) => (
              <ProfileCard
                key={vm.id}
                id={vm.id}
                name={vm.name}
                description={vm.description}
                icon={<Server className="w-6 h-6 text-blue-600" />}
                isActive={vm.isActive}
                metadata={{
                  createdAt: vm.createdAt,
                  lastUsed: vm.lastUsed,
                  additionalInfo: vm.resources ? {
                    icon: <div className="flex items-center gap-2">
                      <Cpu className="w-3 h-3" />
                      <Monitor className="w-3 h-3" />
                    </div>,
                    text: `${vm.resources.cpu} cores, ${formatMemory(vm.resources.memory)}`
                  } : undefined
                }}
                actions={{
                  launch: {
                    label: vm.isProfile ? 'Create VM' : (vm.status === 'running' ? 'Running' : 'Start'),
                    icon: vm.isProfile ? <Plus className="w-4 h-4" /> :
                          vm.status === 'running' ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />,
                    onClick: () => {
                      if (vm.isProfile) {
                        createVMFromProfile(vm.id);
                      } else if (vm.status === 'running') {
                        controlVM(vm.id, 'pause');
                      } else {
                        controlVM(vm.id, vm.status === 'paused' ? 'resume' : 'start');
                      }
                    },
                    isLoading: launchingVMs.has(vm.id),
                    loadingText: vm.isProfile ? 'Creating...' : 'Starting...'
                  },
                  settings: {
                    onClick: () => {
                      // TODO: Open VM settings modal
                      console.log('Open settings for', vm.id);
                    }
                  },
                  delete: {
                    onClick: () => deleteVM(vm.id)
                  }
                }}
                tags={vm.tags}
                onTagClick={(tag) => {
                  if (!selectedTags.includes(tag.id)) {
                    setSelectedTags([...selectedTags, tag.id]);
                  }
                }}
                securityIndicator={vm.isProfile ? {
                  show: true,
                  icon: <Server className="w-4 h-4" />,
                  title: 'VM Template'
                } : undefined}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}