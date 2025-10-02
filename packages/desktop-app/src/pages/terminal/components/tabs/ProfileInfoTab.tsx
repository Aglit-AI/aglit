import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle, Loader2, AlertCircle, RotateCcw } from 'lucide-react';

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
  onUpdateProfile?: (profileId: string, details: { name: string; description: string }) => Promise<void>;
}

export function ProfileInfoTab({ item, onUpdateProfile }: ProfileInfoTabProps) {
  const [profileName, setProfileName] = useState(item.name);
  const [profileDescription, setProfileDescription] = useState(item.description ?? '');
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
      </div>
    </div>
  );
}
