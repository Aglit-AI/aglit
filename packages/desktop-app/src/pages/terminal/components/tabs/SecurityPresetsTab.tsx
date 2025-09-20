import React from 'react';
import { Shield } from 'lucide-react';
import { TERMINAL_SECURITY_PRESETS } from '../../../../../shared/types/terminal-types';

interface TerminalProfile {
  id: string;
  name: string;
}

interface SecurityPresetsTabProps {
  item: TerminalProfile;
}

export function SecurityPresetsTab({ item }: SecurityPresetsTabProps) {
  return (
    <div className="p-6">
      <div className="space-y-6">
        <div>
          <h3 className="text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-4 flex items-center gap-2">
            <Shield size={20} className="text-orange-500" />
            Security Presets
          </h3>
          <p className="text-sm text-neutral-600 dark:text-neutral-400 mb-6">
            These security presets provide pre-configured access controls for different use cases.
            You can apply these when creating or editing terminal profiles.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4">
          {TERMINAL_SECURITY_PRESETS.map(preset => (
            <div
              key={preset.name}
              className="p-4 border border-neutral-200 dark:border-neutral-700 rounded-lg bg-neutral-50 dark:bg-neutral-800/50"
            >
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-lg bg-white dark:bg-neutral-700 border border-neutral-200 dark:border-neutral-600">
                  <Shield className="w-5 h-5 text-orange-500" />
                </div>
                <div className="flex-1">
                  <div className="font-medium text-sm text-neutral-900 dark:text-neutral-100 mb-2">
                    {preset.name}
                  </div>
                  <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                    {preset.description}
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <span className="font-medium text-neutral-600 dark:text-neutral-400">Shell:</span>
                      <span className="ml-2 text-neutral-800 dark:text-neutral-200">
                        {preset.accessControls.useRestrictedShell ? 'rbash (restricted)' : 'bash'}
                      </span>
                    </div>
                    <div>
                      <span className="font-medium text-neutral-600 dark:text-neutral-400">Root Access:</span>
                      <span className="ml-2 text-neutral-800 dark:text-neutral-200">
                        {preset.accessControls.restrictRootAccess ? 'Blocked' : 'Allowed'}
                      </span>
                    </div>
                    <div>
                      <span className="font-medium text-neutral-600 dark:text-neutral-400">Commands:</span>
                      <span className="ml-2 text-neutral-800 dark:text-neutral-200">
                        {preset.accessControls.allowAllCommands ? 'All allowed' : 'Restricted'}
                      </span>
                    </div>
                    <div>
                      <span className="font-medium text-neutral-600 dark:text-neutral-400">Timeout:</span>
                      <span className="ml-2 text-neutral-800 dark:text-neutral-200">
                        {preset.accessControls.maxExecutionTime
                          ? `${preset.accessControls.maxExecutionTime / 1000}s`
                          : 'No limit'}
                      </span>
                    </div>
                  </div>

                  {preset.accessControls.allowedCommands && preset.accessControls.allowedCommands.length > 0 && (
                    <div className="mt-3">
                      <span className="font-medium text-neutral-600 dark:text-neutral-400 text-xs">
                        Allowed Commands:
                      </span>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {preset.accessControls.allowedCommands.slice(0, 5).map((cmd, index) => (
                          <span
                            key={index}
                            className="text-xs bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-200 px-2 py-1 rounded"
                          >
                            {cmd}
                          </span>
                        ))}
                        {preset.accessControls.allowedCommands.length > 5 && (
                          <span className="text-xs text-neutral-500 dark:text-neutral-400 px-2 py-1">
                            +{preset.accessControls.allowedCommands.length - 5} more
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {preset.accessControls.blockedCommands && preset.accessControls.blockedCommands.length > 0 && (
                    <div className="mt-3">
                      <span className="font-medium text-neutral-600 dark:text-neutral-400 text-xs">
                        Blocked Commands:
                      </span>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {preset.accessControls.blockedCommands.slice(0, 3).map((cmd, index) => (
                          <span
                            key={index}
                            className="text-xs bg-red-100 dark:bg-red-900/30 text-red-800 dark:text-red-200 px-2 py-1 rounded"
                          >
                            {cmd}
                          </span>
                        ))}
                        {preset.accessControls.blockedCommands.length > 3 && (
                          <span className="text-xs text-neutral-500 dark:text-neutral-400 px-2 py-1">
                            +{preset.accessControls.blockedCommands.length - 3} more
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
          <div className="text-sm text-blue-800 dark:text-blue-300">
            <div className="font-medium mb-2">How to Use Security Presets</div>
            <ul className="space-y-1 text-xs">
              <li>• Select a preset when creating a new terminal profile</li>
              <li>• Presets provide starting configurations that you can customize</li>
              <li>• Each preset is designed for specific security requirements</li>
              <li>• You can modify any setting after applying a preset</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}