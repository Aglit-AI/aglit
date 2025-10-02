import React, { useEffect, useMemo, useRef, useState } from 'react';
import { HelpCircle, CheckCircle, Loader2, AlertCircle, RotateCcw } from 'lucide-react';
import { typography } from '../../../../components/layouts';
import { TerminalSecuritySettings } from '../../../../../shared/types/terminal-types';

interface TerminalProfile {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  lastUsed?: string;
  isActive?: boolean;
  settings?: {
    securitySettings?: TerminalSecuritySettings;
    sandbox?: TerminalSecuritySettings;
    [key: string]: unknown;
  };
}

interface ProfileInfoTabProps {
  item: TerminalProfile;
  onUpdateSecurity?: (profileId: string, config: TerminalSecuritySettings) => Promise<void>;
  onUpdateProfile?: (profileId: string, details: { name: string; description: string }) => Promise<void>;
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

export function ProfileInfoTab({ item, onUpdateSecurity, onUpdateProfile }: ProfileInfoTabProps) {
  const currentSecurity = useMemo(
    () => item.settings?.securitySettings || item.settings?.sandbox,
    [item.settings?.securitySettings, item.settings?.sandbox]
  );
  const [profileName, setProfileName] = useState(item.name);
  const [profileDescription, setProfileDescription] = useState(item.description ?? '');
  const [commandsInput, setCommandsInput] = useState('');
  const [directoriesInput, setDirectoriesInput] = useState(DEFAULT_ALLOWED_DIRECTORIES.join('\n'));
  const [saving, setSaving] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [detailsSaving, setDetailsSaving] = useState(false);
  const [detailsSuccess, setDetailsSuccess] = useState<string | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);

  const previousProfileIdRef = useRef<string | null>(null);

  useEffect(() => {
    const previousId = previousProfileIdRef.current;
    const isDifferentProfile = previousId !== null && previousId !== item.id;

    setProfileName(item.name);
    setProfileDescription(item.description ?? '');

    if (isDifferentProfile) {
      setDetailsSuccess(null);
    }
    setDetailsError(null);

    previousProfileIdRef.current = item.id;
  }, [item.id, item.name, item.description]);

  useEffect(() => {
    if (currentSecurity?.allowedCommands?.length) {
      if (currentSecurity.allowedCommands.includes('*')) {
        setCommandsInput('*');
      } else {
        setCommandsInput(currentSecurity.allowedCommands.join('\n'));
      }
    } else {
      setCommandsInput(DEFAULT_ALLOWED_COMMANDS.join('\n'));
    }

    const directories = currentSecurity?.allowedDirectories?.length
      ? currentSecurity.allowedDirectories
      : DEFAULT_ALLOWED_DIRECTORIES;
    setDirectoriesInput(directories.join('\n'));
    setSuccessMessage(null);
    setErrorMessage(null);
  }, [currentSecurity?.allowedCommands, currentSecurity?.allowedDirectories, item.id]);

  const handleResetDefaults = () => {
    setCommandsInput(DEFAULT_ALLOWED_COMMANDS.join('\n'));
    setDirectoriesInput(DEFAULT_ALLOWED_DIRECTORIES.join('\n'));
    setSuccessMessage(null);
    setErrorMessage(null);
  };

  const hasDetailsChanges = useMemo(() => {
    const trimmedName = profileName.trim();
    const trimmedDescription = profileDescription.trim();
    const initialName = item.name.trim();
    const initialDescription = (item.description ?? '').trim();
    return trimmedName !== initialName || trimmedDescription !== initialDescription;
  }, [profileName, profileDescription, item.name, item.description]);

  const handleDetailsReset = () => {
    setProfileName(item.name);
    setProfileDescription(item.description ?? '');
    setDetailsSuccess(null);
    setDetailsError(null);
  };

  const handleDetailsSave = async () => {
    if (!onUpdateProfile) {
      return;
    }

    const trimmedName = profileName.trim();
    const trimmedDescription = profileDescription.trim();

    if (!trimmedName) {
      setDetailsError('Profile name is required.');
      setDetailsSuccess(null);
      return;
    }

    if (!hasDetailsChanges) {
      setDetailsSuccess('No changes to save.');
      setDetailsError(null);
      return;
    }

    setDetailsSaving(true);
    setDetailsSuccess(null);
    setDetailsError(null);

    try {
      await onUpdateProfile(item.id, {
        name: trimmedName,
        description: trimmedDescription
      });
      setProfileName(trimmedName);
      setProfileDescription(trimmedDescription);
      setDetailsSuccess('Profile details updated.');
    } catch (error) {
      console.error('Failed to update profile details:', error);
      setDetailsError('Failed to update profile details. Please try again.');
    } finally {
      setDetailsSaving(false);
    }
  };

  const handleSave = async () => {
    if (!onUpdateSecurity) {
      return;
    }

    setSaving(true);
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
    } catch (error) {
      setErrorMessage('Failed to update security settings. Please try again.');
    } finally {
      setSaving(false);
    }
  };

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

  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">
              Profile Name
            </label>
            <input
              type="text"
              value={profileName}
              onChange={event => {
                setProfileName(event.target.value);
                setDetailsSuccess(null);
                setDetailsError(null);
              }}
              placeholder="e.g., Secure Terminal"
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300 mb-2">
              Description
            </label>
            <textarea
              value={profileDescription}
              onChange={event => {
                setProfileDescription(event.target.value);
                setDetailsSuccess(null);
                setDetailsError(null);
              }}
              placeholder="Describe how this profile should be used"
              rows={3}
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
            />
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
              This description helps teammates understand when to choose this profile.
            </p>
          </div>

          {detailsError && (
            <div className={`${typography.infoBox.amber} flex items-center gap-2`}>
              <AlertCircle className="w-4 h-4" />
              <span className={typography.small}>{detailsError}</span>
            </div>
          )}

          {detailsSuccess && (
            <div className={`${typography.infoBox.green} flex items-center gap-2`}>
              <CheckCircle className="w-4 h-4" />
              <span className={typography.small}>{detailsSuccess}</span>
            </div>
          )}

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={handleDetailsReset}
              disabled={detailsSaving || !hasDetailsChanges}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium border rounded-lg transition-colors ${
                detailsSaving || !hasDetailsChanges
                  ? 'border-neutral-200 text-neutral-400 cursor-not-allowed dark:border-neutral-700 dark:text-neutral-600'
                  : 'border-neutral-300 text-neutral-600 hover:bg-neutral-100 dark:border-neutral-600 dark:text-neutral-300 dark:hover:bg-neutral-700'
              }`}
            >
              <RotateCcw className="w-4 h-4" />
              Reset Changes
            </button>
            <button
              type="button"
              onClick={handleDetailsSave}
              disabled={detailsSaving || !onUpdateProfile || !profileName.trim() || !hasDetailsChanges}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg text-white transition-colors ${
                detailsSaving || !onUpdateProfile || !profileName.trim() || !hasDetailsChanges
                  ? 'bg-primary-400 cursor-not-allowed'
                  : 'bg-primary-600 hover:bg-primary-700'
              }`}
            >
              {detailsSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
              {detailsSaving ? 'Saving...' : 'Save Details'}
            </button>
          </div>
        </div>

        <div className="mt-8 space-y-4">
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
                className="w-full px-3 py-2 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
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
                className="w-full px-3 py-2 text-xs border border-neutral-300 dark:border-neutral-600 rounded bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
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

            {errorMessage && (
              <div className={`${typography.infoBox.amber} flex items-center gap-2`}>
                <AlertCircle className="w-4 h-4" />
                <span className={typography.small}>{errorMessage}</span>
              </div>
            )}

            {successMessage && (
              <div className={`${typography.infoBox.green} flex items-center gap-2`}>
                <CheckCircle className="w-4 h-4" />
                <span className={typography.small}>{successMessage}</span>
              </div>
            )}

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleResetDefaults}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium border border-neutral-300 dark:border-neutral-600 rounded-lg text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-700 transition-colors"
              >
                <RotateCcw className="w-4 h-4" />
                Reset to Defaults
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={saving || !onUpdateSecurity}
                className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg text-white transition-colors ${
                  saving || !onUpdateSecurity
                    ? 'bg-primary-400 cursor-not-allowed'
                    : 'bg-primary-600 hover:bg-primary-700'
                }`}
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
