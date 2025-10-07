import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { TerminalSecuritySettings } from '@aglit-ai/types';
import { AlertCircle, CheckCircle, HelpCircle, RotateCcw } from 'lucide-react';

import { typography } from '../../../../components/layouts';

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

const DEFAULT_ALLOWED_READ_DIRECTORIES = ['${workspace}', '${session}', '/tmp'];
const DEFAULT_ALLOWED_WRITE_DIRECTORIES = ['${workspace}', '${session}', '/tmp'];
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
  'df',
  'claude',
  'codex',
  'aglit',
];

export function SecuritySettingsTab({
  item,
  onUpdateSecurity,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled = false,
}: SecuritySettingsTabProps) {
  const currentSecurity = useMemo(
    () => item.settings?.securitySettings || item.settings?.sandbox,
    [item.settings?.securitySettings, item.settings?.sandbox]
  );

  const [commandsInput, setCommandsInput] = useState('');
  const [readDirectoriesInput, setReadDirectoriesInput] = useState(
    DEFAULT_ALLOWED_READ_DIRECTORIES.join('\n')
  );
  const [writeDirectoriesInput, setWriteDirectoriesInput] = useState(
    DEFAULT_ALLOWED_WRITE_DIRECTORIES.join('\n')
  );
  const [saving, setSaving] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const initialCommandsRef = useRef('');
  const initialReadDirectoriesRef = useRef(DEFAULT_ALLOWED_READ_DIRECTORIES.join('\n'));
  const initialWriteDirectoriesRef = useRef(DEFAULT_ALLOWED_WRITE_DIRECTORIES.join('\n'));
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

    const readDirectories = currentSecurity?.allowedReadDirectories?.length
      ? currentSecurity.allowedReadDirectories
      : DEFAULT_ALLOWED_READ_DIRECTORIES;
    const writeDirectories = currentSecurity?.allowedWriteDirectories?.length
      ? currentSecurity.allowedWriteDirectories
      : DEFAULT_ALLOWED_WRITE_DIRECTORIES;
    const readDirectoriesString = readDirectories.join('\n');
    const writeDirectoriesString = writeDirectories.join('\n');

    setCommandsInput(commandsString);
    setReadDirectoriesInput(readDirectoriesString);
    setWriteDirectoriesInput(writeDirectoriesString);
    setSuccessMessage(null);
    setErrorMessage(null);
    initialCommandsRef.current = commandsString;
    initialReadDirectoriesRef.current = readDirectoriesString;
    initialWriteDirectoriesRef.current = writeDirectoriesString;
  }, [
    currentSecurity?.allowedCommands,
    currentSecurity?.allowedReadDirectories,
    currentSecurity?.allowedWriteDirectories,
    item.id,
  ]);

  const handleResetDefaults = useCallback(() => {
    if (disabled) {
      return;
    }
    setCommandsInput(DEFAULT_ALLOWED_COMMANDS.join('\n'));
    setReadDirectoriesInput(DEFAULT_ALLOWED_READ_DIRECTORIES.join('\n'));
    setWriteDirectoriesInput(DEFAULT_ALLOWED_WRITE_DIRECTORIES.join('\n'));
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

    const readDirectories = readDirectoriesInput
      .split('\n')
      .map(dir => dir.trim())
      .filter(Boolean);

    const writeDirectories = writeDirectoriesInput
      .split('\n')
      .map(dir => dir.trim())
      .filter(Boolean);

    const commands = commandsInput
      .split('\n')
      .map(cmd => cmd.trim())
      .filter(Boolean);

    const effectiveReadDirectories = readDirectories.length
      ? readDirectories
      : DEFAULT_ALLOWED_READ_DIRECTORIES;
    const effectiveWriteDirectories = writeDirectories.length
      ? writeDirectories
      : DEFAULT_ALLOWED_WRITE_DIRECTORIES;
    const mergedReadDirectories = Array.from(
      new Set([...effectiveReadDirectories, ...effectiveWriteDirectories])
    );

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
      ...(currentSecurity?.workingDirectory
        ? { workingDirectory: currentSecurity.workingDirectory }
        : {}),
      allowedReadDirectories: mergedReadDirectories,
      allowedWriteDirectories: effectiveWriteDirectories,
      allowedCommands: effectiveCommands,
    };

    try {
      await onUpdateSecurity(item.id, config);
      setSuccessMessage('Security settings updated.');
      initialCommandsRef.current = commandsInput;
      initialReadDirectoriesRef.current = readDirectoriesInput;
      initialWriteDirectoriesRef.current = writeDirectoriesInput;
    } catch (error) {
      setErrorMessage('Failed to update security settings. Please try again.');
    } finally {
      setSaving(false);
      onSavingChange?.(false);
    }
  }, [
    commandsInput,
    currentSecurity?.workingDirectory,
    disabled,
    item.id,
    onSavingChange,
    onUpdateSecurity,
    readDirectoriesInput,
    writeDirectoriesInput,
  ]);

  const securitySummary = useMemo(() => {
    const commandList = currentSecurity?.allowedCommands;
    let commandLabel = 'Default safe commands';
    if (commandList?.includes('*')) {
      commandLabel = 'All commands allowed';
    } else if (commandList && commandList.length) {
      commandLabel = `${commandList.length} whitelisted command${commandList.length === 1 ? '' : 's'}`;
    }

    const readList = currentSecurity?.allowedReadDirectories;
    const writeList = currentSecurity?.allowedWriteDirectories;

    const directoryLabel = [
      readList?.includes('*')
        ? 'Read: all'
        : readList && readList.length
          ? `Read: ${readList.length}`
          : 'Read: default',
      writeList?.includes('*')
        ? 'Write: all'
        : writeList && writeList.length
          ? `Write: ${writeList.length}`
          : 'Write: default',
    ].join(' • ');

    return { commandLabel, directoryLabel };
  }, [
    currentSecurity?.allowedCommands,
    currentSecurity?.allowedReadDirectories,
    currentSecurity?.allowedWriteDirectories,
  ]);

  const normalizeMultiline = useCallback((value: string) => {
    return value
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean);
  }, []);

  const hasPendingChanges = useMemo(() => {
    const currentCommands = normalizeMultiline(initialCommandsRef.current);
    const nextCommands = normalizeMultiline(commandsInput);
    const currentReadDirectories = normalizeMultiline(initialReadDirectoriesRef.current);
    const nextReadDirectories = normalizeMultiline(readDirectoriesInput);
    const currentWriteDirectories = normalizeMultiline(initialWriteDirectoriesRef.current);
    const nextWriteDirectories = normalizeMultiline(writeDirectoriesInput);

    return (
      JSON.stringify(nextCommands) !== JSON.stringify(currentCommands) ||
      JSON.stringify(nextReadDirectories) !== JSON.stringify(currentReadDirectories) ||
      JSON.stringify(nextWriteDirectories) !== JSON.stringify(currentWriteDirectories)
    );
  }, [commandsInput, normalizeMultiline, readDirectoriesInput, writeDirectoriesInput]);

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
      setReadDirectoriesInput(initialReadDirectoriesRef.current);
      setWriteDirectoriesInput(initialWriteDirectoriesRef.current);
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
                Leave blank to keep the default safe commands and list additional binaries to expand
                the allowlist.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  Allowed Read Directories (one per line)
                </label>
                <textarea
                  value={readDirectoriesInput}
                  onChange={event => {
                    setReadDirectoriesInput(event.target.value);
                    setSuccessMessage(null);
                    setErrorMessage(null);
                  }}
                  placeholder={'${workspace}\n${session}\n~\n/tmp'}
                  rows={4}
                  className="w-full px-3 py-2 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent disabled:bg-neutral-200 dark:disabled:bg-neutral-800 disabled:cursor-not-allowed"
                  disabled={disabled}
                />
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1 flex flex-wrap items-center gap-2">
                  <span className="flex items-center gap-1">
                    <code className="font-mono">{'${workspace}'}</code>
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
                  <span>placeholders to scope what the agent can inspect.</span>
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1">
                  Allowed Write Directories (one per line)
                </label>
                <textarea
                  value={writeDirectoriesInput}
                  onChange={event => {
                    setWriteDirectoriesInput(event.target.value);
                    setSuccessMessage(null);
                    setErrorMessage(null);
                  }}
                  placeholder={'${session}\n${session_tools}\n/tmp'}
                  rows={4}
                  className="w-full px-3 py-2 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent disabled:bg-neutral-200 dark:disabled:bg-neutral-800 disabled:cursor-not-allowed"
                  disabled={disabled}
                />
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1 flex flex-wrap items-center gap-2">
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
                  <span className="flex items-center gap-1">
                    <code className="font-mono">{'${session_tools}'}</code>
                    <span className="group relative inline-flex items-center">
                      <HelpCircle
                        className="h-3.5 w-3.5 text-neutral-400 dark:text-neutral-500 cursor-help"
                        aria-label="Tool directory placeholder information"
                      />
                      <span className="pointer-events-none absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900 px-2 py-1 text-[10px] opacity-0 group-hover:opacity-100 transition-opacity duration-150 shadow-lg z-10">
                        Points to ~/.aglit-ai/tools/&lt;session-id&gt; for the active session.
                      </span>
                    </span>
                  </span>
                  <span>to control where the agent can write output.</span>
                </p>
              </div>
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
