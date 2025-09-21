import React from 'react';
import { Shield } from 'lucide-react';
import { typography } from '../../../../components/layouts';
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
    <div className={typography.container}>
      <div className={typography.section}>
        <div>
          <h3 className={typography.sectionHeader}>
            <Shield size={20} className="text-orange-500" />
            Security Presets
          </h3>
          <p className={typography.body}>
            These security presets provide pre-configured access controls for different use cases.
            You can apply these when creating or editing terminal profiles.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4">
          {TERMINAL_SECURITY_PRESETS.map(preset => (
            <div
              key={preset.name}
              className={typography.cardBordered}
            >
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-lg bg-white dark:bg-neutral-700 border border-neutral-200 dark:border-neutral-600">
                  <Shield className="w-5 h-5 text-orange-500" />
                </div>
                <div className="flex-1">
                  <div className={typography.fieldValueEmphasized}>
                    {preset.name}
                  </div>
                  <div className={`${typography.small} mt-2 mb-3`}>
                    {preset.description}
                  </div>

                  <div className={typography.fieldGrid}>
                    <div>
                      <span className={typography.fieldLabel}>Shell:</span>
                      <span className={typography.fieldValue}>
                        {preset.accessControls.useRestrictedShell ? 'rbash (restricted)' : 'bash'}
                      </span>
                    </div>
                    <div>
                      <span className={typography.fieldLabel}>Root Access:</span>
                      <span className={typography.fieldValue}>
                        {preset.accessControls.restrictRootAccess ? (
                          <span className={typography.status.error}>Blocked</span>
                        ) : (
                          <span className={typography.status.success}>Allowed</span>
                        )}
                      </span>
                    </div>
                    <div>
                      <span className={typography.fieldLabel}>Commands:</span>
                      <span className={typography.fieldValue}>
                        {preset.accessControls.allowAllCommands ? (
                          <span className={typography.status.success}>All allowed</span>
                        ) : (
                          <span className={typography.status.warning}>Restricted</span>
                        )}
                      </span>
                    </div>
                    <div>
                      <span className={typography.fieldLabel}>Timeout:</span>
                      <span className={typography.fieldValue}>
                        {preset.accessControls.maxExecutionTime
                          ? `${preset.accessControls.maxExecutionTime / 1000}s`
                          : 'No limit'}
                      </span>
                    </div>
                  </div>

                  {preset.accessControls.allowedCommands && preset.accessControls.allowedCommands.length > 0 && (
                    <div className="mt-3">
                      <span className={typography.fieldLabel}>
                        Allowed Commands:
                      </span>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {preset.accessControls.allowedCommands.slice(0, 5).map((cmd, index) => (
                          <span
                            key={index}
                            className={typography.codeTag.green}
                          >
                            {cmd}
                          </span>
                        ))}
                        {preset.accessControls.allowedCommands.length > 5 && (
                          <span className={`${typography.small} px-2 py-1`}>
                            +{preset.accessControls.allowedCommands.length - 5} more
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {preset.accessControls.blockedCommands && preset.accessControls.blockedCommands.length > 0 && (
                    <div className="mt-3">
                      <span className={typography.fieldLabel}>
                        Blocked Commands:
                      </span>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {preset.accessControls.blockedCommands.slice(0, 3).map((cmd, index) => (
                          <span
                            key={index}
                            className={typography.codeTag.red}
                          >
                            {cmd}
                          </span>
                        ))}
                        {preset.accessControls.blockedCommands.length > 3 && (
                          <span className={`${typography.small} px-2 py-1`}>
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

        <div className={typography.infoBox.blue}>
          <div className={typography.infoText.blue}>
            <div className={typography.fieldValueEmphasized}>How to Use Security Presets</div>
            <ul className="space-y-1 text-xs mt-2">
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