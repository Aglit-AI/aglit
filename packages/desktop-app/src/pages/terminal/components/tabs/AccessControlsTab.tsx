import React from 'react';
import { Shield, Lock } from 'lucide-react';
import { typography } from '../../../../components/layouts';

interface TerminalAccessControls {
  allowAllCommands?: boolean;
  allowedDirectories?: string[]; // Use ["*"] for all directories
  allowedCommands?: string[]; // Use ["*"] for all commands
  restrictRootAccess?: boolean;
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
                <span className={typography.fieldLabel}>Security Method:</span>
                <span className={typography.fieldValue}>
                  {accessControls.allowedDirectories && !accessControls.allowedDirectories.includes('*')
                    ? 'Firejail (sandboxed)'
                    : 'Standard (unsandboxed)'}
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

          {/* Command Access Policy */}
          <div className="mt-6">
            <h4 className={typography.subsectionHeader}>
              Command Access Policy
            </h4>
            {accessControls.allowedCommands && accessControls.allowedCommands.length > 0 ? (
              <div>
                {accessControls.allowedCommands.includes('*') ? (
                  <div className={typography.infoBox.green}>
                    <div className="flex items-center gap-2">
                      <span>🌐</span>
                      <span className="font-medium">All commands allowed</span>
                    </div>
                    <p className="text-sm mt-1 opacity-75">
                      This profile has unrestricted command access.
                    </p>
                  </div>
                ) : (
                  <div className={typography.infoBox.blue}>
                    <div className="mb-2">
                      <span className="font-medium">🔒 Restricted Commands</span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {accessControls.allowedCommands.map((cmd, index) => (
                        <span
                          key={index}
                          className={typography.codeTag.blue}
                        >
                          {cmd}
                        </span>
                      ))}
                    </div>
                    <p className="text-sm mt-2 opacity-75">
                      Only these commands are executable. All others are blocked by Firejail.
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <div className={typography.infoBox.amber}>
                <div className="flex items-center gap-2">
                  <span>⚠️</span>
                  <span className="font-medium">No command restrictions configured</span>
                </div>
                <p className="text-sm mt-1 opacity-75">
                  All commands are executable by default. Consider adding restrictions for security.
                </p>
              </div>
            )}
          </div>

          {/* Directory Access Policy */}
          <div className="mt-6">
            <h4 className={typography.subsectionHeader}>
              Directory Access Policy
            </h4>
            {accessControls.allowedDirectories && accessControls.allowedDirectories.length > 0 ? (
              <div>
                {accessControls.allowedDirectories.includes('*') ? (
                  <div className={typography.infoBox.green}>
                    <div className="flex items-center gap-2">
                      <span>🌐</span>
                      <span className="font-medium">All directories allowed</span>
                    </div>
                    <p className="text-sm mt-1 opacity-75">
                      This profile has unrestricted filesystem access. Firejail sandboxing is disabled.
                    </p>
                  </div>
                ) : (
                  <div className={typography.infoBox.blue}>
                    <div className="mb-2">
                      <span className="font-medium">🔒 Restricted Access (Firejail enabled)</span>
                    </div>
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
                    <p className="text-sm mt-2 opacity-75">
                      Only these directories are accessible. All other locations are blocked by Firejail.
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <div className={typography.infoBox.amber}>
                <div className="flex items-center gap-2">
                  <span>⚠️</span>
                  <span className="font-medium">No directory restrictions configured</span>
                </div>
                <p className="text-sm mt-1 opacity-75">
                  All directories are accessible by default. Consider adding restrictions for security.
                </p>
              </div>
            )}
          </div>

          {/* Empty State */}
          {(!accessControls.allowedCommands || accessControls.allowedCommands.length === 0) &&
           (!accessControls.allowedDirectories || accessControls.allowedDirectories.length === 0) && (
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
                  <strong>Firejail Sandboxing:</strong> When directory restrictions are configured,
                  Firejail creates an isolated environment with --private filesystem and only
                  whitelisted directories accessible.
                </p>
                <p>
                  <strong>Directory Allowlist:</strong> Only explicitly listed directories are accessible.
                  Use ["*"] to allow all directories (disables Firejail sandboxing).
                </p>
                <p>
                  <strong>Command Restrictions:</strong> When not allowing all commands, only explicitly
                  listed commands can be executed within the sandbox.
                </p>
                <p>
                  <strong>Network Isolation:</strong> Firejail automatically blocks network access
                  (--net=none) for enhanced security.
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