import React from 'react';
import { Shield, Lock } from 'lucide-react';
import { typography } from '../../../../components/layouts';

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
      <div className={typography.container}>
        <div className={typography.emptyState.container}>
          <Lock className={typography.emptyState.icon} />
          <h3 className={typography.emptyState.title}>
            No Access Controls
          </h3>
          <p className={typography.emptyState.description}>
            This terminal profile does not have any access restrictions configured.
            All commands and directories are allowed.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <div>
          <h3 className={typography.sectionHeader}>
            <Shield size={20} className="text-red-500" />
            Access Controls Configuration
          </h3>
          <div className={typography.card}>

            {/* Basic Settings Grid */}
            <div className={typography.fieldGrid}>
              <div>
                <span className={typography.fieldLabel}>Shell Type:</span>
                <span className={typography.fieldValue}>
                  {accessControls.useRestrictedShell ? 'rbash (restricted)' : 'bash (standard)'}
                </span>
              </div>
              <div>
                <span className={typography.fieldLabel}>Root Access:</span>
                <span className={typography.fieldValue}>
                  {accessControls.restrictRootAccess ? (
                    <span className={typography.status.error}>Blocked</span>
                  ) : (
                    <span className={typography.status.success}>Allowed</span>
                  )}
                </span>
              </div>
              <div>
                <span className={typography.fieldLabel}>Command Policy:</span>
                <span className={typography.fieldValue}>
                  {accessControls.allowAllCommands ? (
                    <span className={typography.status.success}>All allowed</span>
                  ) : (
                    <span className={typography.status.warning}>Restricted</span>
                  )}
                </span>
              </div>
              <div>
                <span className={typography.fieldLabel}>Execution Timeout:</span>
                <span className={typography.fieldValue}>
                  {accessControls.maxExecutionTime
                    ? `${accessControls.maxExecutionTime / 1000}s`
                    : 'No limit'}
                </span>
              </div>
            </div>

          </div>

          {/* Allowed Commands */}
          {accessControls.allowedCommands && accessControls.allowedCommands.length > 0 && (
            <div className="mt-6">
              <h4 className={typography.subsectionHeader}>
                Allowed Commands
              </h4>
              <div className={typography.infoBox.green}>
                <div className="flex flex-wrap gap-1">
                  {accessControls.allowedCommands.map((cmd, index) => (
                    <span
                      key={index}
                      className={typography.codeTag.green}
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
            <div className="mt-6">
              <h4 className={typography.subsectionHeader}>
                Blocked Commands
              </h4>
              <div className={typography.infoBox.red}>
                <div className="flex flex-wrap gap-1">
                  {accessControls.blockedCommands.map((cmd, index) => (
                    <span
                      key={index}
                      className={typography.codeTag.red}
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
            <div className="mt-6">
              <h4 className={typography.subsectionHeader}>
                Allowed Directories
              </h4>
              <div className={typography.infoBox.blue}>
                <div className="space-y-1">
                  {accessControls.allowedDirectories.map((dir, index) => (
                    <div
                      key={index}
                      className="flex items-center gap-2"
                    >
                      <span>📁</span>
                      <code className={typography.codeInline}>{dir}</code>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Blocked Directories */}
          {accessControls.blockedDirectories && accessControls.blockedDirectories.length > 0 && (
            <div className="mt-6">
              <h4 className={typography.subsectionHeader}>
                Blocked Directories
              </h4>
              <div className={typography.infoBox.red}>
                <div className="space-y-1">
                  {accessControls.blockedDirectories.map((dir, index) => (
                    <div
                      key={index}
                      className="flex items-center gap-2"
                    >
                      <span>🚫</span>
                      <code className={typography.codeInline}>{dir}</code>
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
            <div className="text-center py-4 mt-6">
              <p className={typography.small}>
                No specific command or directory restrictions configured.
              </p>
            </div>
          )}
        </div>

        <div>
          <h3 className={typography.subsectionHeader}>
            Security Notes
          </h3>
          <div className={typography.infoBox.amber}>
            <div className={typography.infoText.amber}>
              <div className="space-y-2">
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
    </div>
  );
}