/**
 * Terminal/Container security settings card component.
 * Displays and optionally allows editing of allowed commands and directories.
 */
import { useEffect, useState } from 'react';

import { HelpCircle, Terminal } from 'lucide-react';

import { sanitizeDisplayText } from '../../utils/sanitize';
import { getDirectoryTooltip } from '../../utils/tool-utils';
import { SecuritySectionCard } from './SecuritySectionCard';
import { StringListEditor } from './StringListEditor';

export interface TerminalSecurityCardProps {
  /** Profile name (optional, for display) */
  name?: string;
  /** Profile description */
  description?: string;
  /** List of allowed commands */
  allowedCommands?: string[];
  /** List of allowed read directories */
  allowedReadDirectories?: string[];
  /** List of allowed write directories */
  allowedWriteDirectories?: string[];
  /** Container runtime (podman or docker) */
  containerRuntime?: 'podman' | 'docker';
  /** Network access mode */
  networkAccess?: 'proxy' | 'host' | 'none';
  /** Port mappings */
  portMappings?: Array<{ hostPort: number; containerPort: number; protocol?: string }>;
  /** Callback when commands change (enables edit mode) */
  onCommandsChange?: (commands: string[]) => void;
  /** Callback when read directories change */
  onReadDirectoriesChange?: (dirs: string[]) => void;
  /** Callback when write directories change */
  onWriteDirectoriesChange?: (dirs: string[]) => void;
  /** Callback when runtime changes */
  onRuntimeChange?: (runtime: 'podman' | 'docker') => void;
  /** Callback when network access changes */
  onNetworkAccessChange?: (access: 'proxy' | 'host' | 'none') => void;
  /** Callback when port mappings change */
  onPortMappingsChange?: (mappings: string) => void;
  /** Whether editing is disabled */
  disabled?: boolean;
  /** Tooltip shown when disabled */
  disabledTooltip?: string;
  /** Theme variant */
  variant?: 'preview' | 'settings';
  /** Whether to show "Terminal Profile:" prefix in title (default: true) */
  showProfileTypePrefix?: boolean;
  /** Additional CSS class names */
  className?: string;
}

export function TerminalSecurityCard({
  name,
  description,
  allowedCommands,
  allowedReadDirectories,
  allowedWriteDirectories,
  // These props are reserved for future editable mode support
  containerRuntime: _containerRuntime,
  networkAccess: _networkAccess,
  portMappings: _portMappings,
  onCommandsChange,
  onReadDirectoriesChange,
  onWriteDirectoriesChange,
  onRuntimeChange: _onRuntimeChange,
  onNetworkAccessChange: _onNetworkAccessChange,
  onPortMappingsChange: _onPortMappingsChange,
  disabled = false,
  disabledTooltip,
  variant = 'preview',
  showProfileTypePrefix = true,
  className = '',
}: TerminalSecurityCardProps) {
  const hasCommandsData = Array.isArray(allowedCommands);
  const hasReadDirsData = Array.isArray(allowedReadDirectories);
  const hasWriteDirsData = Array.isArray(allowedWriteDirectories);
  const hasAnyRestrictionsData = hasCommandsData || hasReadDirsData || hasWriteDirsData;
  const normalizedCommands = hasCommandsData ? allowedCommands : [];
  const normalizedReadDirs = hasReadDirsData ? allowedReadDirectories : [];
  const normalizedWriteDirs = hasWriteDirsData ? allowedWriteDirectories : [];

  // Sanitize user-controlled content for XSS prevention
  const safeName = sanitizeDisplayText(name, 128);
  const safeDescription = sanitizeDisplayText(description, 500);
  const safeCommands = normalizedCommands.map(c => sanitizeDisplayText(c, 256));
  const safeReadDirs = normalizedReadDirs.map(d => sanitizeDisplayText(d, 512));
  const safeWriteDirs = normalizedWriteDirs.map(d => sanitizeDisplayText(d, 512));

  const COMMANDS_PAGE_SIZE = 5;
  const [commandPage, setCommandPage] = useState(0);
  const totalCommandPages = Math.max(1, Math.ceil(safeCommands.length / COMMANDS_PAGE_SIZE));

  useEffect(() => {
    setCommandPage(prev => Math.min(prev, Math.max(0, totalCommandPages - 1)));
  }, [totalCommandPages]);

  const commandStartIndex = commandPage * COMMANDS_PAGE_SIZE;
  const commandEndIndex = Math.min(commandStartIndex + COMMANDS_PAGE_SIZE, safeCommands.length);
  const paginatedCommands = safeCommands.slice(commandStartIndex, commandEndIndex);
  const showCommandPagination = safeCommands.length > COMMANDS_PAGE_SIZE;

  const icon = (
    <Terminal
      className={`h-5 w-5 ${variant === 'preview' ? 'text-green-400' : 'text-green-500'}`}
    />
  );

  // Build title based on whether to show profile type prefix
  const title = (() => {
    if (showProfileTypePrefix) {
      return safeName ? `Terminal Profile: ${safeName}` : 'Terminal Profile';
    }
    return safeName || 'Terminal Settings';
  })();

  // Preview variant - read-only display
  if (variant === 'preview') {
    return (
      <SecuritySectionCard
        title={title}
        description={safeDescription}
        icon={icon}
        variant="preview"
        className={className}
      >
        <div className="space-y-2">
          {/* Allowed Commands */}
          {safeCommands.length > 0 && (
            <div>
              <span className="text-xs text-blue-300/60 block mb-1">Allowed Commands</span>
              <div className="flex flex-wrap gap-1.5">
                {paginatedCommands.map((cmd, idx) => (
                  <span
                    key={`${cmd}-${idx}`}
                    className="px-2 py-0.5 rounded bg-slate-700/50 text-xs text-green-200/70 font-mono"
                  >
                    {cmd}
                  </span>
                ))}
              </div>
              {showCommandPagination && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-3 text-[11px] text-slate-400">
                  <span>
                    Showing {commandStartIndex + 1}-{commandEndIndex} of {safeCommands.length}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="rounded border border-slate-700/70 px-2 py-0.5 text-[11px] text-slate-200 hover:border-slate-500 disabled:opacity-40 disabled:hover:border-slate-700"
                      onClick={() => setCommandPage(prev => Math.max(0, prev - 1))}
                      disabled={commandPage === 0}
                    >
                      Previous
                    </button>
                    <span className="text-slate-500">
                      Page {commandPage + 1} / {totalCommandPages}
                    </span>
                    <button
                      type="button"
                      className="rounded border border-slate-700/70 px-2 py-0.5 text-[11px] text-slate-200 hover:border-slate-500 disabled:opacity-40 disabled:hover:border-slate-700"
                      onClick={() =>
                        setCommandPage(prev => Math.min(prev + 1, totalCommandPages - 1))
                      }
                      disabled={commandPage >= totalCommandPages - 1}
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Read Directories */}
          {safeReadDirs.length > 0 && (
            <div>
              <span className="text-xs text-blue-300/60 block mb-1">Read Access</span>
              <div className="flex flex-wrap gap-1.5">
                {safeReadDirs.map((dir, idx) => {
                  const tooltip = getDirectoryTooltip(dir);
                  return (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-700/50 text-xs text-blue-200/70 font-mono group"
                    >
                      {dir}
                      {tooltip && (
                        <span className="relative">
                          <HelpCircle className="h-3 w-3 text-blue-400/60 hover:text-blue-300 cursor-help" />
                          <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-3 py-2 rounded bg-slate-900 border border-slate-700 text-[11px] text-blue-200/80 opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity z-50 w-[280px] leading-relaxed shadow-lg">
                            {tooltip}
                          </span>
                        </span>
                      )}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {/* Write Directories */}
          {safeWriteDirs.length > 0 && (
            <div>
              <span className="text-xs text-blue-300/60 block mb-1">Write Access</span>
              <div className="flex flex-wrap gap-1.5">
                {safeWriteDirs.map((dir, idx) => {
                  const tooltip = getDirectoryTooltip(dir);
                  return (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-700/50 text-xs text-yellow-200/70 font-mono group"
                    >
                      {dir}
                      {tooltip && (
                        <span className="relative">
                          <HelpCircle className="h-3 w-3 text-yellow-400/60 hover:text-yellow-300 cursor-help" />
                          <span className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-3 py-2 rounded bg-slate-900 border border-slate-700 text-[11px] text-blue-200/80 opacity-0 pointer-events-none group-hover:opacity-100 transition-opacity z-50 w-[280px] leading-relaxed shadow-lg">
                            {tooltip}
                          </span>
                        </span>
                      )}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {/* Show empty state if no settings */}
          {safeCommands.length === 0 &&
            safeReadDirs.length === 0 &&
            safeWriteDirs.length === 0 &&
            hasAnyRestrictionsData && (
              <span className="px-2 py-1 rounded bg-yellow-500/20 border border-yellow-400/30 text-xs text-yellow-200/80">
                No terminal restrictions configured
              </span>
            )}
          {safeCommands.length === 0 &&
            safeReadDirs.length === 0 &&
            safeWriteDirs.length === 0 &&
            !hasAnyRestrictionsData && (
              <span className="px-2 py-1 rounded bg-slate-700/40 border border-slate-600/60 text-xs text-slate-300">
                Terminal restrictions unavailable for this session
              </span>
            )}
        </div>
      </SecuritySectionCard>
    );
  }

  // Settings variant - editable using StringListEditor
  const isCommandsReadOnly = !onCommandsChange;
  const isReadDirsReadOnly = !onReadDirectoriesChange;
  const isWriteDirsReadOnly = !onWriteDirectoriesChange;

  return (
    <div className={`space-y-6 ${className}`}>
      {/* Commands */}
      <StringListEditor
        label="Allowed Commands"
        values={normalizedCommands}
        onChange={onCommandsChange}
        placeholder="ls"
        addPlaceholder="git, npm, python"
        addButtonLabel="Add command"
        helpText="Commands the agent can execute in this profile."
        readOnly={isCommandsReadOnly}
        disabled={disabled}
        disabledTooltip={disabledTooltip}
        tagColor="green"
        variant="settings"
      />

      {/* Read Directories */}
      <StringListEditor
        label="Read Access"
        values={normalizedReadDirs}
        onChange={onReadDirectoriesChange}
        placeholder="${session}"
        addPlaceholder="/path/to/directory"
        addButtonLabel="Add directory"
        helpText="Directories the agent can read from. Use ${session} to refer to the agent's isolated workspace."
        getValueTooltip={getDirectoryTooltip}
        readOnly={isReadDirsReadOnly}
        disabled={disabled}
        disabledTooltip={disabledTooltip}
        variant="settings"
      />

      {/* Write Directories */}
      <StringListEditor
        label="Write Access"
        values={normalizedWriteDirs}
        onChange={onWriteDirectoriesChange}
        placeholder="${session}"
        addPlaceholder="/path/to/directory"
        addButtonLabel="Add directory"
        helpText="Directories the agent can write to. Use ${session} for temporary session files."
        getValueTooltip={getDirectoryTooltip}
        readOnly={isWriteDirsReadOnly}
        disabled={disabled}
        disabledTooltip={disabledTooltip}
        tagColor="yellow"
        variant="settings"
      />
    </div>
  );
}

export default TerminalSecurityCard;
