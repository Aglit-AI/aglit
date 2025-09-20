import React from 'react';
import { Shield, Lock } from 'lucide-react';

interface TerminalAccessControls {
  allowAllCommands?: boolean;
  allowedDirectories?: string[];
  blockedDirectories?: string[];
  allowedCommands?: string[];
  blockedCommands?: string[];
  restrictRootAccess?: boolean;
  useRestrictedShell?: boolean;
  maxExecutionTime?: number;
}

interface TerminalProfile {
  id: string;
  name: string;
  settings?: {
    accessControls?: TerminalAccessControls;
  };
}

interface AccessControlsTabProps {
  item: TerminalProfile;
}

export function AccessControlsTab({ item }: AccessControlsTabProps) {
  const accessControls = item.settings?.accessControls;

  if (!accessControls) {
    return (
      <div className="p-6">
        <div className="text-center py-12">
          <Lock className="w-12 h-12 text-neutral-400 mx-auto mb-4" />
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2">
            No Access Controls
          </h3>
          <p className="text-neutral-600 dark:text-neutral-400 max-w-md mx-auto">
            This terminal profile does not have any access restrictions configured.
            All commands and directories are allowed.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6">
      <div className="space-y-6">
        <div>
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4 flex items-center gap-2">
            <Shield size={20} className="text-red-500" />
            Access Controls Configuration
          </h3>
          <div className="bg-neutral-50 dark:bg-neutral-700/50 p-4 rounded-lg space-y-4">

            {/* Basic Settings Grid */}
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <span className="font-medium text-neutral-600 dark:text-neutral-400">Shell Type:</span>
                <span className="ml-2 text-neutral-800 dark:text-neutral-200">
                  {accessControls.useRestrictedShell ? 'rbash (restricted)' : 'bash (standard)'}
                </span>
              </div>
              <div>
                <span className="font-medium text-neutral-600 dark:text-neutral-400">Root Access:</span>
                <span className="ml-2 text-neutral-800 dark:text-neutral-200">
                  {accessControls.restrictRootAccess ? (
                    <span className="text-red-600 dark:text-red-400">Blocked</span>
                  ) : (
                    <span className="text-green-600 dark:text-green-400">Allowed</span>
                  )}
                </span>
              </div>
              <div>
                <span className="font-medium text-neutral-600 dark:text-neutral-400">Command Policy:</span>
                <span className="ml-2 text-neutral-800 dark:text-neutral-200">
                  {accessControls.allowAllCommands ? (
                    <span className="text-green-600 dark:text-green-400">All allowed</span>
                  ) : (
                    <span className="text-orange-600 dark:text-orange-400">Restricted</span>
                  )}
                </span>
              </div>
              <div>
                <span className="font-medium text-neutral-600 dark:text-neutral-400">Execution Timeout:</span>
                <span className="ml-2 text-neutral-800 dark:text-neutral-200">
                  {accessControls.maxExecutionTime
                    ? `${accessControls.maxExecutionTime / 1000}s`
                    : 'No limit'}
                </span>
              </div>
            </div>

            {/* Allowed Commands */}
            {accessControls.allowedCommands && accessControls.allowedCommands.length > 0 && (
              <div>
                <h4 className="text-sm font-medium text-neutral-600 dark:text-neutral-400 mb-2">
                  Allowed Commands
                </h4>
                <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded p-3">
                  <div className="flex flex-wrap gap-1">
                    {accessControls.allowedCommands.map((cmd, index) => (
                      <span
                        key={index}
                        className="text-xs bg-green-100 dark:bg-green-900/40 text-green-800 dark:text-green-200 px-2 py-1 rounded font-mono"
                      >
                        {cmd}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Blocked Commands */}
            {accessControls.blockedCommands && accessControls.blockedCommands.length > 0 && (
              <div>
                <h4 className="text-sm font-medium text-neutral-600 dark:text-neutral-400 mb-2">
                  Blocked Commands
                </h4>
                <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded p-3">
                  <div className="flex flex-wrap gap-1">
                    {accessControls.blockedCommands.map((cmd, index) => (
                      <span
                        key={index}
                        className="text-xs bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-200 px-2 py-1 rounded font-mono"
                      >
                        🚫 {cmd}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Allowed Directories */}
            {accessControls.allowedDirectories && accessControls.allowedDirectories.length > 0 && (
              <div>
                <h4 className="text-sm font-medium text-neutral-600 dark:text-neutral-400 mb-2">
                  Allowed Directories
                </h4>
                <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded p-3">
                  <div className="space-y-1">
                    {accessControls.allowedDirectories.map((dir, index) => (
                      <div
                        key={index}
                        className="text-xs bg-blue-100 dark:bg-blue-900/40 text-blue-800 dark:text-blue-200 px-2 py-1 rounded font-mono flex items-center gap-2"
                      >
                        <span>📁</span>
                        {dir}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Blocked Directories */}
            {accessControls.blockedDirectories && accessControls.blockedDirectories.length > 0 && (
              <div>
                <h4 className="text-sm font-medium text-neutral-600 dark:text-neutral-400 mb-2">
                  Blocked Directories
                </h4>
                <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded p-3">
                  <div className="space-y-1">
                    {accessControls.blockedDirectories.map((dir, index) => (
                      <div
                        key={index}
                        className="text-xs bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-200 px-2 py-1 rounded font-mono flex items-center gap-2"
                      >
                        <span>🚫</span>
                        {dir}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Empty State */}
            {(!accessControls.allowedCommands || accessControls.allowedCommands.length === 0) &&
             (!accessControls.blockedCommands || accessControls.blockedCommands.length === 0) &&
             (!accessControls.allowedDirectories || accessControls.allowedDirectories.length === 0) &&
             (!accessControls.blockedDirectories || accessControls.blockedDirectories.length === 0) && (
              <div className="text-center py-4">
                <p className="text-sm text-neutral-600 dark:text-neutral-400">
                  No specific command or directory restrictions configured.
                </p>
              </div>
            )}

          </div>
        </div>

        <div>
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4">
            Security Notes
          </h3>
          <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-4">
            <div className="text-sm text-amber-800 dark:text-amber-300 space-y-2">
              <p>
                <strong>Restricted Shell (rbash):</strong> Limits the capabilities available to the user,
                preventing many potentially dangerous operations.
              </p>
              <p>
                <strong>Command Restrictions:</strong> When not allowing all commands, only explicitly
                listed commands can be executed.
              </p>
              <p>
                <strong>Directory Access:</strong> Restricts file system access to specific directories
                when configured.
              </p>
              <p>
                <strong>Execution Timeout:</strong> Prevents runaway processes by limiting maximum
                execution time.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}