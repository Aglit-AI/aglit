import React from 'react';

import { Copy, Pause, Play, Square, Trash2 } from 'lucide-react';

import { typography } from '../../../../components/layouts';

interface VMProfile {
  id: string;
  name: string;
  isProfile: boolean;
  isActive?: boolean;
  status?: string;
}

interface ActionsTabProps {
  item: VMProfile;
  onAction: (action: string, vmId: string) => void;
  isLoading: boolean;
}

export function ActionsTab({ item, onAction, isLoading }: ActionsTabProps) {
  const handleAction = (action: string) => {
    onAction(action, item.id);
  };

  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <div>
          <h3 className={typography.sectionHeader}>Available Actions</h3>
          <div className="space-y-3">
            {/* Profile Actions */}
            {item.isProfile && (
              <div className={typography.infoBox.blue}>
                <div className="flex items-center justify-between">
                  <div>
                    <div className={typography.fieldValueEmphasized}>Create VM Instance</div>
                    <div className={typography.small}>
                      Create a new virtual machine from this profile template
                    </div>
                  </div>
                  <button
                    onClick={() => handleAction('create')}
                    disabled={isLoading}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white rounded-lg transition-colors flex items-center gap-2"
                  >
                    <Copy size={16} />
                    {isLoading ? 'Creating...' : 'Create VM'}
                  </button>
                </div>
              </div>
            )}

            {/* Instance Actions */}
            {!item.isProfile && (
              <div className="space-y-3">
                {/* Start/Stop Actions */}
                <div className={typography.infoBox.neutral}>
                  <div className="flex items-center justify-between mb-3">
                    <div>
                      <div className={typography.fieldValueEmphasized}>Power Management</div>
                      <div className={typography.small}>Control VM power state</div>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    {item.status !== 'running' && (
                      <button
                        onClick={() => handleAction('start')}
                        disabled={isLoading}
                        className="px-4 py-2 bg-green-100 dark:bg-green-900/20 hover:bg-green-200 dark:hover:bg-green-900/30 text-green-600 dark:text-green-400 rounded-lg transition-colors flex items-center gap-2"
                      >
                        <Play size={16} />
                        {isLoading ? 'Starting...' : 'Start'}
                      </button>
                    )}

                    {item.status === 'running' && (
                      <>
                        <button
                          onClick={() => handleAction('pause')}
                          disabled={isLoading}
                          className="px-4 py-2 bg-yellow-100 dark:bg-yellow-900/20 hover:bg-yellow-200 dark:hover:bg-yellow-900/30 text-yellow-600 dark:text-yellow-400 rounded-lg transition-colors flex items-center gap-2"
                        >
                          <Pause size={16} />
                          {isLoading ? 'Pausing...' : 'Pause'}
                        </button>
                        <button
                          onClick={() => handleAction('stop')}
                          disabled={isLoading}
                          className="px-4 py-2 bg-red-100 dark:bg-red-900/20 hover:bg-red-200 dark:hover:bg-red-900/30 text-red-600 dark:text-red-400 rounded-lg transition-colors flex items-center gap-2"
                        >
                          <Square size={16} />
                          {isLoading ? 'Stopping...' : 'Stop'}
                        </button>
                      </>
                    )}

                    {item.status === 'paused' && (
                      <button
                        onClick={() => handleAction('resume')}
                        disabled={isLoading}
                        className="px-4 py-2 bg-green-100 dark:bg-green-900/20 hover:bg-green-200 dark:hover:bg-green-900/30 text-green-600 dark:text-green-400 rounded-lg transition-colors flex items-center gap-2"
                      >
                        <Play size={16} />
                        {isLoading ? 'Resuming...' : 'Resume'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Destructive Actions */}
            <div className={typography.infoBox.red}>
              <div className="flex items-center justify-between">
                <div>
                  <div className={typography.fieldValueEmphasized}>
                    Delete {item.isProfile ? 'Profile' : 'VM'}
                  </div>
                  <div className={typography.small}>
                    Permanently remove this{' '}
                    {item.isProfile ? 'profile template' : 'virtual machine'}. This action cannot be
                    undone.
                  </div>
                </div>
                <button
                  onClick={() => handleAction('delete')}
                  disabled={isLoading}
                  className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:bg-red-400 text-white rounded-lg transition-colors flex items-center gap-2"
                >
                  <Trash2 size={16} />
                  Delete
                </button>
              </div>
            </div>
          </div>
        </div>

        <div>
          <h3 className={typography.subsectionHeader}>Action Guidelines</h3>
          <div className={typography.infoBox.amber}>
            <div className={typography.infoText.amber}>
              <div className="space-y-2">
                {item.isProfile ? (
                  <>
                    <p>
                      <strong>Create VM:</strong> Creates a new virtual machine instance based on
                      this profile's configuration. The new instance will be independent and can be
                      started/stopped separately.
                    </p>
                    <p>
                      <strong>Delete Profile:</strong> Removes this profile template. Existing VMs
                      created from this profile will not be affected.
                    </p>
                  </>
                ) : (
                  <>
                    <p>
                      <strong>Start:</strong> Powers on the virtual machine and boots the operating
                      system.
                    </p>
                    <p>
                      <strong>Pause:</strong> Temporarily suspends the VM while preserving its
                      current state in memory.
                    </p>
                    <p>
                      <strong>Stop:</strong> Gracefully shuts down the VM and saves its state to
                      disk.
                    </p>
                    <p>
                      <strong>Delete:</strong> Permanently removes the VM and all its data. This
                      cannot be undone.
                    </p>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
