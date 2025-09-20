import React, { useEffect, useState } from 'react';
import { Server, Plus, Play, Pause, Power, Cpu, Monitor, Search } from 'lucide-react';
import { ProfileCard, ProfileTag } from '../components/common/ProfileCard';
import { ProfileFilter } from '../components/common/ProfileFilter';
import { GradientButton } from '../components/universal/GradientButton';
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
  const [selectedVMId, setSelectedVMId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'profiles' | 'instances' | 'running' | 'stopped'>('all');
  const [error, setError] = useState<string | null>(null);
  const [launchingVMs, setLaunchingVMs] = useState<Set<string>>(new Set());

  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);

      // Load VM profiles and instances
      const [profilesResponse, instancesResponse] = await Promise.all([
        fetch(getApiUrl('/vm-profiles')),
        fetch(getApiUrl('/vms'))
      ]);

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
        // Ignore VM runtime installation issues - we'll handle that during operations
        if (!instancesData.needsInstallation) {
          setError(instancesData.error);
        }
      }

      setVmData(cards);

      // Set initial selection
      setSelectedVMId(prev => {
        if (prev && cards.some(vm => vm.id === prev)) {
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
      const searchableText = [
        vm.name,
        vm.description,
        ...(vm.tags?.map(tag => tag.name) || [])
      ].join(' ').toLowerCase();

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

  return (
    <div className="h-full flex min-h-0">
      {/* Left sidebar - VM list */}
      <div className="w-80 border-r border-primary-200/30 dark:border-primary-700/30 glass-light transition-all duration-300 h-full flex flex-col min-h-0">
        <div className="px-4 pt-6 pb-3 border-b border-primary-200/30 dark:border-primary-700/20">
          <div className="flex items-center justify-between mb-3">
            <div className="text-sm font-medium bg-gradient-to-r from-primary-500 via-cyan-500 to-blue-500 bg-clip-text text-transparent">
              Virtual Machines
            </div>
            <GradientButton onClick={loadData} variant="subtle" disabled={loading}>
              <Power size={16} /> Refresh
            </GradientButton>
          </div>
        </div>


        {/* Error Banner */}
        {error && (
          <div className="mx-4 my-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
            <p className="text-red-800 dark:text-red-200 text-xs">{error}</p>
          </div>
        )}

        <div className="px-4 pt-3 pb-2">
          <div className="relative">
            <Search
              size={16}
              className="absolute left-3 top-1/2 transform -translate-y-1/2 text-neutral-400 dark:text-neutral-500"
            />
            <input
              type="text"
              placeholder="Search VMs..."
              value={searchQuery}
              onChange={event => setSearchQuery(event.target.value)}
              className="w-full pl-10 pr-4 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 transition-colors text-sm text-neutral-900 dark:text-neutral-100 placeholder-neutral-400 dark:placeholder-neutral-500 bg-white dark:bg-neutral-800"
            />
          </div>
        </div>

            <div className="px-4 pb-4">
              <div className="overflow-x-auto">
                <div className="flex items-center gap-2 min-w-max">
                  {[
                    { id: 'all', label: 'All VMs', count: counts.all },
                    { id: 'profiles', label: 'Profiles', count: counts.profiles },
                    { id: 'instances', label: 'Instances', count: counts.instances },
                    { id: 'running', label: 'Running', count: counts.running },
                    { id: 'stopped', label: 'Stopped', count: counts.stopped },
                  ].map(pill => {
                    const isActive = filter === pill.id;
                    return (
                      <button
                        key={pill.id}
                        onClick={() => setFilter(pill.id as typeof filter)}
                        className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-medium transition-all duration-200 ${
                          isActive
                            ? 'sidebar-selected text-white shadow-sm'
                            : 'bg-neutral-100 dark:bg-neutral-700 text-neutral-700 dark:text-neutral-300 hover:bg-emerald-100 dark:hover:bg-emerald-800'
                        }`}
                      >
                        <span>{pill.label}</span>
                        <span className="ml-2 text-[10px] uppercase tracking-wide opacity-80">{pill.count}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="flex-1 min-h-0 flex flex-col">
              {loading ? (
                <div className="flex-1 flex items-center justify-center text-sm text-neutral-500 dark:text-neutral-400">
                  <div className="w-4 h-4 mr-2 border-2 border-current border-t-transparent rounded-full animate-spin" />
                  Loading VMs...
                </div>
              ) : filteredVMs.length === 0 ? (
                <div className="flex-1 flex items-center justify-center text-center px-6">
                  <div>
                    <div className="text-neutral-500 dark:text-neutral-400 text-sm mb-2">
                      {vmData.length === 0 ? 'No virtual machines yet' : 'No VMs match your search'}
                    </div>
                    <div className="text-xs text-neutral-400 dark:text-neutral-500 mb-4">
                      {vmData.length === 0 ? 'Create your first VM from a profile' : 'Try adjusting your search or filters'}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-2 overflow-y-auto flex-1 min-h-0 px-4 pb-6">
                  {filteredVMs.map(vm => {
                    const isSelected = selectedVMId === vm.id;
                    return (
                      <div
                        key={vm.id}
                        className={`px-4 py-3 rounded-xl text-sm transition-all duration-300 cursor-pointer ${
                          isSelected
                            ? 'sidebar-selected text-white shadow-lg'
                            : 'glass-light border border-primary-200/30 hover:bg-primary-50/80 dark:hover:bg-primary-900/20 text-neutral-700 dark:text-neutral-300'
                        }`}
                        onClick={() => setSelectedVMId(vm.id)}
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
                              {vm.name}
                            </div>
                            <div
                              className={`text-xs leading-relaxed line-clamp-2 ${
                                isSelected ? 'text-white/80' : 'text-neutral-500 dark:text-neutral-400'
                              }`}
                            >
                              {vm.description || 'No description available'}
                            </div>
                            {vm.resources && (
                              <div className={`text-xs mt-1 ${isSelected ? 'text-blue-300' : 'text-blue-600'}`}>
                                {vm.resources.cpu} cores, {formatMemory(vm.resources.memory)}
                              </div>
                            )}
                            {vm.isActive && (
                              <div className={`text-xs mt-1 ${isSelected ? 'text-green-300' : 'text-green-600'}`}>
                                {vm.isProfile ? 'Template' : vm.status === 'running' ? 'Running' : 'Active'}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
      </div>

      {/* Right side - VM details */}
      <div className="flex-1 flex flex-col min-h-0">
        {selectedVM ? (
          <div className="flex-1 flex flex-col min-h-0 bg-white dark:bg-dark-surface-100">
            <div className="px-6 pt-6 pb-4 border-b border-neutral-200/60 dark:border-neutral-800/60">
              <div className="flex items-center justify-between">
                <div>
                  <h1 className="text-2xl font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                    {selectedVM.name}
                  </h1>
                  <p className="text-neutral-600 dark:text-neutral-400">
                    {selectedVM.description || (selectedVM.isProfile ? 'VM template' : 'VM instance')}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <GradientButton
                    onClick={() => {
                      if (selectedVM.isProfile) {
                        createVMFromProfile(selectedVM.id);
                      } else if (selectedVM.status === 'running') {
                        controlVM(selectedVM.id, 'pause');
                      } else {
                        controlVM(selectedVM.id, selectedVM.status === 'paused' ? 'resume' : 'start');
                      }
                    }}
                    disabled={launchingVMs.has(selectedVM.id)}
                    variant="light"
                  >
                    {launchingVMs.has(selectedVM.id)
                      ? (selectedVM.isProfile ? 'Creating...' : 'Starting...')
                      : selectedVM.isProfile
                      ? 'Create VM'
                      : selectedVM.status === 'running'
                      ? 'Pause'
                      : 'Start'
                    }
                  </GradientButton>
                </div>
              </div>
            </div>

            <div className="flex-1 p-6 overflow-y-auto">
              <div className="space-y-6">
                {/* VM Info */}
                <div>
                  <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4">
                    {selectedVM.isProfile ? 'Profile' : 'Instance'} Information
                  </h3>
                  <div className="grid grid-cols-2 gap-4 text-sm">
                    <div>
                      <span className="text-neutral-600 dark:text-neutral-400">Created:</span>
                      <div className="text-neutral-900 dark:text-neutral-100 mt-1">
                        {new Date(selectedVM.createdAt).toLocaleDateString()}
                      </div>
                    </div>
                    <div>
                      <span className="text-neutral-600 dark:text-neutral-400">Last Used:</span>
                      <div className="text-neutral-900 dark:text-neutral-100 mt-1">
                        {selectedVM.lastUsed ? new Date(selectedVM.lastUsed).toLocaleDateString() : 'Never'}
                      </div>
                    </div>
                    <div>
                      <span className="text-neutral-600 dark:text-neutral-400">Type:</span>
                      <div className="text-neutral-900 dark:text-neutral-100 mt-1">
                        {selectedVM.isProfile ? 'Profile Template' : 'VM Instance'}
                      </div>
                    </div>
                    <div>
                      <span className="text-neutral-600 dark:text-neutral-400">Status:</span>
                      <div className="text-neutral-900 dark:text-neutral-100 mt-1">
                        {selectedVM.isProfile ? (
                          <span className="text-blue-600 dark:text-blue-400">Template</span>
                        ) : selectedVM.status === 'running' ? (
                          <span className="text-green-600 dark:text-green-400">Running</span>
                        ) : selectedVM.status === 'paused' ? (
                          <span className="text-yellow-600 dark:text-yellow-400">Paused</span>
                        ) : (
                          <span className="text-neutral-500">Stopped</span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Resources */}
                {selectedVM.resources && (
                  <div>
                    <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4 flex items-center gap-2">
                      <Cpu size={20} className="text-purple-500" />
                      Resource Configuration
                    </h3>
                    <div className="bg-neutral-50 dark:bg-neutral-700/50 p-4 rounded-lg">
                      <div className="grid grid-cols-2 gap-4 text-sm">
                        <div>
                          <span className="font-medium text-neutral-600 dark:text-neutral-400">CPU Cores:</span>
                          <span className="ml-2 text-neutral-800 dark:text-neutral-200">
                            {selectedVM.resources.cpu}
                          </span>
                        </div>
                        <div>
                          <span className="font-medium text-neutral-600 dark:text-neutral-400">Memory:</span>
                          <span className="ml-2 text-neutral-800 dark:text-neutral-200">
                            {formatMemory(selectedVM.resources.memory)}
                          </span>
                        </div>
                        {selectedVM.resources.vram && (
                          <div>
                            <span className="font-medium text-neutral-600 dark:text-neutral-400">Video Memory:</span>
                            <span className="ml-2 text-neutral-800 dark:text-neutral-200">
                              {formatMemory(selectedVM.resources.vram)}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Tags */}
                {selectedVM.tags && selectedVM.tags.length > 0 && (
                  <div>
                    <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4">Tags</h3>
                    <div className="flex flex-wrap gap-2">
                      {selectedVM.tags.map(tag => (
                        <span
                          key={tag.id}
                          className={`px-3 py-1 rounded-full text-xs font-medium ${
                            tag.color === 'blue' ? 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200' :
                            tag.color === 'green' ? 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200' :
                            tag.color === 'yellow' ? 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200' :
                            tag.color === 'purple' ? 'bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200' :
                            'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200'
                          }`}
                        >
                          {tag.name}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Actions */}
                <div>
                  <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4">Actions</h3>
                  <div className="flex gap-3">
                    {!selectedVM.isProfile && (
                      <>
                        <button
                          onClick={() => controlVM(selectedVM.id, selectedVM.status === 'running' ? 'stop' : 'start')}
                          disabled={launchingVMs.has(selectedVM.id)}
                          className={`px-4 py-2 rounded-lg transition-colors ${
                            selectedVM.status === 'running'
                              ? 'bg-red-100 dark:bg-red-900/20 hover:bg-red-200 dark:hover:bg-red-900/30 text-red-600 dark:text-red-400'
                              : 'bg-green-100 dark:bg-green-900/20 hover:bg-green-200 dark:hover:bg-green-900/30 text-green-600 dark:text-green-400'
                          }`}
                        >
                          {selectedVM.status === 'running' ? 'Stop' : 'Start'}
                        </button>
                        <button
                          onClick={() => controlVM(selectedVM.id, selectedVM.status === 'paused' ? 'resume' : 'pause')}
                          disabled={launchingVMs.has(selectedVM.id) || selectedVM.status === 'stopped'}
                          className="px-4 py-2 bg-yellow-100 dark:bg-yellow-900/20 hover:bg-yellow-200 dark:hover:bg-yellow-900/30 text-yellow-600 dark:text-yellow-400 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {selectedVM.status === 'paused' ? 'Resume' : 'Pause'}
                        </button>
                      </>
                    )}
                    <button
                      onClick={() => deleteVM(selectedVM.id)}
                      className="px-4 py-2 bg-red-100 dark:bg-red-900/20 hover:bg-red-200 dark:hover:bg-red-900/30 text-red-600 dark:text-red-400 rounded-lg transition-colors"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <div className="text-neutral-500 dark:text-neutral-400 mb-2">
                Select a virtual machine to view details
              </div>
              <div className="text-sm text-neutral-400 dark:text-neutral-500">
                Choose a VM or template from the list
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}