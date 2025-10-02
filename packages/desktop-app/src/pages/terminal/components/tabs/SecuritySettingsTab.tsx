import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle, HelpCircle, RotateCcw } from 'lucide-react';

import { typography } from '../../../../components/layouts';
import { TerminalSecuritySettings } from '@aglit-ai/types';

interface TerminalProfile {
  id: string;
  settings?: {
    securitySettings?: TerminalSecuritySettings;
    sandbox?: TerminalSecuritySettings;
    [key: string]: unknown;
  };
}

interface SecuritySettingsTabProps {
  item: TerminalProfile;
  onUpdateSecurity?: (profileId: string, config: TerminalSecuritySettings) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
  resetSignal?: number;
  saveSignal?: number;
  disabled?: boolean;
}

const DEFAULT_ALLOWED_DIRECTORIES = ['${workspace}', '${session}', '/tmp'];
const DEFAULT_ALLOWED_COMMANDS = [
  'ls',
  'cat',
  'grep',
  'find',
  'mkdir',
  'cp',
  'mv',
  'echo',
  'pwd',
  'head',
  'tail',
  'wc',
  'sort',
  'uniq',
  'touch',
  'file',
  'du',
  'df'
];

export function SecuritySettingsTab({
  item,
  onUpdateSecurity,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled = false
}: SecuritySettingsTabProps) {
  const currentSecurity = useMemo(
    () => item.settings?.securitySettings || item.settings?.sandbox,
    [item.settings?.securitySettings, item.settings?.sandbox]
  );

  const [commandsInput, setCommandsInput] = useState('');
  const [directoriesInput, setDirectoriesInput] = useState(DEFAULT_ALLOWED_DIRECTORIES.join('\n'));
  const [saving, setSaving] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const initialCommandsRef = useRef('');
  const initialDirectoriesRef = useRef(DEFAULT_ALLOWED_DIRECTORIES.join('\n'));
  const lastSaveSignalRef = useRef<number | undefined>(saveSignal);

  useEffect(() => {
    const commandsString = (() => {
      if (currentSecurity?.allowedCommands?.length) {
        if (currentSecurity.allowedCommands.includes('*')) {
          return '*';
        }
        return currentSecurity.allowedCommands.join('\n');
      }
      return DEFAULT_ALLOWED_COMMANDS.join('\n');
    })();

    const directories = currentSecurity?.allowedDirectories?.length
      ? currentSecurity.allowedDirectories
      : DEFAULT_ALLOWED_DIRECTORIES;
    const directoriesString = directories.join('\n');

    setCommandsInput(commandsString);
    setDirectoriesInput(directoriesString);
    setSuccessMessage(null);
    setErrorMessage(null);
    initialCommandsRef.current = commandsString;
    initialDirectoriesRef.current = directoriesString;
  }, [currentSecurity?.allowedCommands, currentSecurity?.allowedDirectories, item.id]);

  const handleResetDefaults = useCallback(() => {
    if (disabled) {
      return;
    }
    setCommandsInput(DEFAULT_ALLOWED_COMMANDS.join('\n'));
    setDirectoriesInput(DEFAULT_ALLOWED_DIRECTORIES.join('\n'));
    setSuccessMessage(null);
    setErrorMessage(null);
  }, [disabled]);

  const handleSave = useCallback(async () => {
    if (disabled || !onUpdateSecurity) {
      return;
    }

    setSaving(true);
    onSavingChange?.(true);
    setSuccessMessage(null);
    setErrorMessage(null);

    const directories = directoriesInput
      .split('\n')
      .map(dir => dir.trim())
      .filter(Boolean);

    const commands = commandsInput
      .split('\n')
      .map(cmd => cmd.trim())
      .filter(Boolean);

    const effectiveDirectories = directories.length ? directories : DEFAULT_ALLOWED_DIRECTORIES;

    const effectiveCommands = (() => {
      if (!commands.length) {
        return [...DEFAULT_ALLOWED_COMMANDS];
      }

      if (commands.includes('*')) {
        return ['*'];
      }

      return commands;
    })();

    const config: TerminalSecuritySettings = {
      ...(currentSecurity?.workingDirectory ? { workingDirectory: currentSecurity.workingDirectory } : {}),
      allowedDirectories: effectiveDirectories,
      allowedCommands: effectiveCommands
    };

    try {
      await onUpdateSecurity(item.id, config);
      setSuccessMessage('Security settings updated.');
      initialCommandsRef.current = commandsInput;
      initialDirectoriesRef.current = directoriesInput;
    } catch (error) {
      setErrorMessage('Failed to update security settings. Please try again.');
    } finally {
      setSaving(false);
      onSavingChange?.(false);
    }
  }, [commandsInput, currentSecurity?.workingDirectory, directoriesInput, disabled, item.id, onSavingChange, onUpdateSecurity]);

  const securitySummary = useMemo(() => {
    const commandList = currentSecurity?.allowedCommands;
    const directoryList = currentSecurity?.allowedDirectories;

    let commandLabel = 'Default safe commands';
    if (commandList?.includes('*')) {
      commandLabel = 'All commands allowed';
    } else if (commandList && commandList.length) {
      commandLabel = `${commandList.length} whitelisted command${commandList.length === 1 ? '' : 's'}`;
    }

    const directoryLabel = directoryList && directoryList.length
      ? `${directoryList.length} allowed directories`
      : 'Default directories only';

    return { commandLabel, directoryLabel };
  }, [currentSecurity?.allowedCommands, currentSecurity?.allowedDirectories]);

  const normalizeMultiline = useCallback((value: string) => {
    return value
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);
  }, []);

  const hasPendingChanges = useMemo(() => {
    const currentCommands = normalizeMultiline(initialCommandsRef.current);
    const nextCommands = normalizeMultiline(commandsInput);
    const currentDirectories = normalizeMultiline(initialDirectoriesRef.current);
    const nextDirectories = normalizeMultiline(directoriesInput);

    return (
      JSON.stringify(nextCommands) !== JSON.stringify(currentCommands) ||
      JSON.stringify(nextDirectories) !== JSON.stringify(currentDirectories)
    );
  }, [commandsInput, directoriesInput, normalizeMultiline]);

  useEffect(() => {
    onDirtyChange?.(hasPendingChanges);
  }, [hasPendingChanges, onDirtyChange]);

  const lastResetSignalRef = useRef<number | undefined>(resetSignal);

  useEffect(() => {
    if (resetSignal === undefined) {
      return;
    }

    if (lastResetSignalRef.current === undefined) {
      lastResetSignalRef.current = resetSignal;
      return;
    }

    if (resetSignal !== lastResetSignalRef.current) {
      setCommandsInput(initialCommandsRef.current);
      setDirectoriesInput(initialDirectoriesRef.current);
      setSuccessMessage(null);
      setErrorMessage(null);
      lastResetSignalRef.current = resetSignal;
    }
  }, [resetSignal]);

  useEffect(() => {
    if (saveSignal === undefined || disabled) {
      return;
    }

    if (lastSaveSignalRef.current === undefined) {
      lastSaveSignalRef.current = saveSignal;
      return;
    }

    if (saveSignal !== lastSaveSignalRef.current) {
      lastSaveSignalRef.current = saveSignal;
      handleSave().catch(error => {
        console.error('Failed to save terminal security settings from footer:', error);
      });
    }
  }, [saveSignal, disabled, handleSave]);

  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <div className="space-y-4">
          <div>
            <div className={typography.fieldValueEmphasized}>Security Configuration</div>
            <p className={`${typography.small} mt-1`}>
              Define the sandbox rules that apply whenever this profile launches a terminal session.
            </p>
            <div className="text-xs text-neutral-500 dark:text-neutral-400 mt-2">
              {securitySummary.commandLabel} • {securitySummary.directoryLabel}
            </div>
          </div>

          <div className="bg-neutral-50 dark:bg-neutral-800/60 border border-neutral-200 dark:border-neutral-700 rounded-xl p-4 space-y-4">
            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                Allowed Commands (one per line)
              </label>
              <textarea
                value={commandsInput}
                onChange={event => {
                  setCommandsInput(event.target.value);
                  setSuccessMessage(null);
                  setErrorMessage(null);
                }}
                placeholder="ls\nnpm\ngit"
                rows={4}
                className="w-full px-3 py-2 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent disabled:bg-neutral-200 dark:disabled:bg-neutral-800 disabled:cursor-not-allowed"
                disabled={disabled}
              />
              <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1">
                Leave blank to keep the default safe commands and list additional binaries to expand the allowlist.
              </p>
            </div>

            <div>
              <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                Allowed Directories (one per line)
              </label>
              <textarea
                value={directoriesInput}
                onChange={event => {
                  setDirectoriesInput(event.target.value);
                  setSuccessMessage(null);
                  setErrorMessage(null);
                }}
                placeholder={'${workspace}\n${session}\n/tmp'}
                rows={4}
                className="w-full px-3 py-2 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent disabled:bg-neutral-200 dark:disabled:bg-neutral-800 disabled:cursor-not-allowed"
                disabled={disabled}
              />
              <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1 flex flex-wrap items-center gap-2">
                <span className="flex items-center gap-1">
                  Use <code className="font-mono">{'${workspace}'}</code>
                  <span className="group relative inline-flex items-center">
                    <HelpCircle
                      className="h-3.5 w-3.5 text-neutral-400 dark:text-neutral-500 cursor-help"
                      aria-label="Workspace placeholder information"
                    />
                    <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900 px-2 py-1 text-[10px] opacity-0 group-hover:opacity-100 transition-opacity duration-150 shadow-lg z-10">
                      Expands to the root of your current project workspace.
                    </span>
                  </span>
                </span>
                <span>and</span>
                <span className="flex items-center gap-1">
                  <code className="font-mono">{'${session}'}</code>
                  <span className="group relative inline-flex items-center">
                    <HelpCircle
                      className="h-3.5 w-3.5 text-neutral-400 dark:text-neutral-500 cursor-help"
                      aria-label="Session placeholder information"
                    />
                    <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900 px-2 py-1 text-[10px] opacity-0 group-hover:opacity-100 transition-opacity duration-150 shadow-lg z-10">
                      Resolves to the isolated storage directory for this agent session.
                    </span>
                  </span>
                </span>
                <span>placeholders to scope filesystem access.</span>
              </p>
            </div>

            {!disabled && errorMessage && (
              <div className={`${typography.infoBox.amber} flex items-center gap-2`}>
                <AlertCircle className="w-4 h-4" />
                <span className={typography.small}>{errorMessage}</span>
              </div>
            )}

            {!disabled && successMessage && (
              <div className={`${typography.infoBox.green} flex items-center gap-2`}>
                <CheckCircle className="w-4 h-4" />
                <span className={typography.small}>{successMessage}</span>
              </div>
            )}

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleResetDefaults}
                disabled={saving || disabled}
                className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium border rounded-lg transition-colors ${
                  saving || disabled
                    ? 'border-neutral-200 text-neutral-400 cursor-not-allowed dark:border-neutral-700 dark:text-neutral-600'
                    : 'border-neutral-300 text-neutral-600 hover:bg-neutral-100 dark:border-neutral-600 dark:text-neutral-300 dark:hover:bg-neutral-700'
                }`}
              >
                <RotateCcw className="w-4 h-4" />
                Restore Defaults
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
