import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CheckCircle, Loader2, RotateCcw } from 'lucide-react';
import { typography } from '../../../../components/layouts';

interface BrowserProfile {
  id: string;
  name: string;
  description?: string;
}

interface ProfileInfoTabProps {
  item: BrowserProfile;
  onUpdateProfile?: (profileId: string, details: { name: string; description: string }) => Promise<void>;
}

export function ProfileInfoTab({ item, onUpdateProfile }: ProfileInfoTabProps) {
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

  const hasChanges = useMemo(() => {
    const trimmedName = profileName.trim();
    const trimmedDescription = profileDescription.trim();
    const initialName = item.name.trim();
    const initialDescription = (item.description ?? '').trim();
    return trimmedName !== initialName || trimmedDescription !== initialDescription;
  }, [profileName, profileDescription, item.name, item.description]);

  const handleReset = () => {
    setProfileName(item.name);
    setProfileDescription(item.description ?? '');
    setSuccessMessage(null);
    setErrorMessage(null);
  };

  const handleSave = async () => {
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
    setSuccessMessage(null);
    setErrorMessage(null);

    try {
      await onUpdateProfile(item.id, {
        name: trimmedName,
        description: trimmedDescription
      });
      setProfileName(trimmedName);
      setProfileDescription(trimmedDescription);
      setSuccessMessage('Profile details updated.');
    } catch (error) {
      console.error('Failed to update browser profile details:', error);
      setErrorMessage('Failed to update profile details. Please try again.');
    } finally {
      setSaving(false);
    }
  };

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
                setSuccessMessage(null);
                setErrorMessage(null);
              }}
              placeholder="Describe when to use this browser profile"
              rows={3}
              className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg bg-neutral-50 dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 focus:ring-2 focus:ring-primary-500 focus:border-transparent"
            />
          </div>

          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Use a clear name and description so teammates know which browsing rules and cookies apply when they launch this profile.
          </p>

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
              onClick={handleReset}
              disabled={saving || !hasChanges}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium border rounded-lg transition-colors ${
                saving || !hasChanges
                  ? 'border-neutral-200 text-neutral-400 cursor-not-allowed dark:border-neutral-700 dark:text-neutral-600'
                  : 'border-neutral-300 text-neutral-600 hover:bg-neutral-100 dark:border-neutral-600 dark:text-neutral-300 dark:hover:bg-neutral-700'
              }`}
            >
              <RotateCcw className="w-4 h-4" />
              Reset Changes
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || !onUpdateProfile || !profileName.trim() || !hasChanges}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg text-white transition-colors ${
                saving || !onUpdateProfile || !profileName.trim() || !hasChanges
                  ? 'bg-primary-400 cursor-not-allowed'
                  : 'bg-primary-600 hover:bg-primary-700'
              }`}
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
              {saving ? 'Saving...' : 'Save Details'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
