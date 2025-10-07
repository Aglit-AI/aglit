import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AlertCircle, CheckCircle } from 'lucide-react';

import { typography } from '../../../../components/layouts';

interface BrowserProfile {
  id: string;
  name: string;
  description?: string;
}

interface ProfileInfoTabProps {
  item: BrowserProfile;
  onUpdateProfile?: (
    profileId: string,
    details: { name: string; description: string }
  ) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
  resetSignal?: number;
  saveSignal?: number;
  disabled?: boolean;
}

export function ProfileInfoTab({
  item,
  onUpdateProfile,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled = false,
}: ProfileInfoTabProps) {
  const [profileName, setProfileName] = useState(item.name);
  const [profileDescription, setProfileDescription] = useState(item.description ?? '');
  const [saving, setSaving] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const previousProfileIdRef = useRef<string | null>(null);

  useEffect(() => {
    const previousId = previousProfileIdRef.current;
    const switchedProfiles = previousId !== null && previousId !== item.id;

    setProfileName(item.name);
    setProfileDescription(item.description ?? '');

    if (switchedProfiles) {
      setSuccessMessage(null);
    }
    setErrorMessage(null);

    previousProfileIdRef.current = item.id;
  }, [item.id, item.name, item.description]);

  const currentSnapshot = useMemo(() => {
    return JSON.stringify({
      name: profileName.trim(),
      description: profileDescription.trim(),
    });
  }, [profileName, profileDescription]);

  const initialSnapshot = useMemo(() => {
    return JSON.stringify({
      name: item.name.trim(),
      description: (item.description ?? '').trim(),
    });
  }, [item.name, item.description]);

  const hasChanges = currentSnapshot !== initialSnapshot;

  const handleReset = useCallback(() => {
    setProfileName(item.name);
    setProfileDescription(item.description ?? '');
    setSuccessMessage(null);
    setErrorMessage(null);
  }, [item.description, item.name]);

  const lastResetSignalRef = useRef<number | undefined>(resetSignal);
  const lastSaveSignalRef = useRef<number | undefined>(saveSignal);

  useEffect(() => {
    if (resetSignal === undefined) {
      return;
    }

    if (lastResetSignalRef.current === undefined) {
      lastResetSignalRef.current = resetSignal;
      return;
    }

    if (resetSignal !== lastResetSignalRef.current) {
      handleReset();
      lastResetSignalRef.current = resetSignal;
    }
  }, [resetSignal, handleReset]);

  useEffect(() => {
    onDirtyChange?.(hasChanges);
  }, [hasChanges, onDirtyChange]);

  const handleSave = async () => {
    if (disabled) {
      return;
    }

    if (!onUpdateProfile) {
      return;
    }

    const trimmedName = profileName.trim();
    const trimmedDescription = profileDescription.trim();

    if (!trimmedName) {
      setErrorMessage('Profile name is required.');
      setSuccessMessage(null);
      return;
    }

    if (!hasChanges) {
      setSuccessMessage('No changes to save.');
      setErrorMessage(null);
      return;
    }

    setSaving(true);
    onSavingChange?.(true);
    setSuccessMessage(null);
    setErrorMessage(null);

    try {
      await onUpdateProfile(item.id, {
        name: trimmedName,
        description: trimmedDescription,
      });
      setProfileName(trimmedName);
      setProfileDescription(trimmedDescription);
      setSuccessMessage('Profile details updated.');
    } catch (error) {
      console.error('Failed to update browser profile details:', error);
      setErrorMessage('Failed to update profile details. Please try again.');
    } finally {
      setSaving(false);
      onSavingChange?.(false);
    }
  };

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
        console.error('Failed to save browser profile details from footer:', error);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveSignal, disabled]);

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
                setSuccessMessage(null);
                setErrorMessage(null);
              }}
              placeholder="e.g., Secure Browser Session"
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent disabled:cursor-not-allowed disabled:bg-neutral-200 dark:disabled:bg-neutral-800"
              disabled={disabled}
              readOnly={disabled}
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
                setSuccessMessage(null);
                setErrorMessage(null);
              }}
              placeholder="Describe when to use this browser profile"
              rows={3}
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent disabled:cursor-not-allowed disabled:bg-neutral-200 dark:disabled:bg-neutral-800"
              disabled={disabled}
              readOnly={disabled}
            />
          </div>

          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Use a clear name and description so teammates know which browsing rules and cookies
            apply when they launch this profile.
          </p>

          {!disabled && successMessage && (
            <div className={`${typography.infoBox.green} flex items-center gap-2`}>
              <CheckCircle className="w-4 h-4" />
              <span className={typography.small}>{successMessage}</span>
            </div>
          )}

          {!disabled && errorMessage && (
            <div className={`${typography.infoBox.amber} flex items-center gap-2`}>
              <AlertCircle className="w-4 h-4" />
              <span className={typography.small}>{errorMessage}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
