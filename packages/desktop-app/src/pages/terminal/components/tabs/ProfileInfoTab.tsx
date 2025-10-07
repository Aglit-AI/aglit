import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AlertCircle, CheckCircle } from 'lucide-react';

import { typography } from '../../../../components/layouts';

interface TerminalProfile {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  lastUsed?: string;
  isActive?: boolean;
}

interface ProfileInfoTabProps {
  item: TerminalProfile;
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
  const [detailsSaving, setDetailsSaving] = useState(false);
  const [detailsSuccess, setDetailsSuccess] = useState<string | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);

  const previousProfileIdRef = useRef<string | null>(null);
  const lastSaveSignalRef = useRef<number | undefined>(saveSignal);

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

  const hasDetailsChanges = currentSnapshot !== initialSnapshot;

  const handleDetailsReset = useCallback(() => {
    setProfileName(item.name);
    setProfileDescription(item.description ?? '');
    setDetailsSuccess(null);
    setDetailsError(null);
  }, [item.description, item.name]);

  const handleDetailsSave = useCallback(async () => {
    if (disabled) {
      return;
    }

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
    onSavingChange?.(true);
    setDetailsSuccess(null);
    setDetailsError(null);

    try {
      await onUpdateProfile(item.id, {
        name: trimmedName,
        description: trimmedDescription,
      });
      setProfileName(trimmedName);
      setProfileDescription(trimmedDescription);
      setDetailsSuccess('Profile details updated.');
    } catch (error) {
      console.error('Failed to update profile details:', error);
      setDetailsError('Failed to update profile details. Please try again.');
    } finally {
      setDetailsSaving(false);
      onSavingChange?.(false);
    }
  }, [
    disabled,
    hasDetailsChanges,
    item.description,
    item.id,
    onSavingChange,
    onUpdateProfile,
    profileDescription,
    profileName,
  ]);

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
      handleDetailsReset();
      lastResetSignalRef.current = resetSignal;
    }
  }, [resetSignal, handleDetailsReset]);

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
      handleDetailsSave().catch(error => {
        console.error('Failed to save terminal profile details from footer:', error);
      });
    }
  }, [saveSignal, disabled, handleDetailsSave]);

  useEffect(() => {
    onDirtyChange?.(hasDetailsChanges);
  }, [hasDetailsChanges, onDirtyChange]);

  useEffect(() => {
    return () => {
      onSavingChange?.(false);
    };
  }, [onSavingChange]);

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
                setDetailsSuccess(null);
                setDetailsError(null);
              }}
              placeholder="Describe how this profile should be used"
              rows={3}
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent disabled:cursor-not-allowed disabled:bg-neutral-200 dark:disabled:bg-neutral-800"
              disabled={disabled}
              readOnly={disabled}
            />
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-1">
              This description helps teammates understand when to choose this profile.
            </p>
          </div>

          {!disabled && detailsError && (
            <div className={`${typography.infoBox.amber} flex items-center gap-2`}>
              <AlertCircle className="w-4 h-4" />
              <span className={typography.small}>{detailsError}</span>
            </div>
          )}

          {!disabled && detailsSuccess && (
            <div className={`${typography.infoBox.green} flex items-center gap-2`}>
              <CheckCircle className="w-4 h-4" />
              <span className={typography.small}>{detailsSuccess}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
