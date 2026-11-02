import { useTypedTranslation } from '@/i18n';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { AlertCircle, CheckCircle, Shield } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';

interface DesktopAppProfile {
  id: string;
  name: string;
  description?: string;
  categories?: string[];
  settings?: {
    metadata?: {
      managed?: boolean;
      categories?: string[];
    };
  };
}

interface ProfileInfoTabProps {
  item: DesktopAppProfile;
  onUpdateProfile?: (
    profileId: string,
    details: { name: string; description: string; categories: string[] }
  ) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
  resetSignal?: number;
  saveSignal?: number;
  disabled?: boolean;
}

const toDistinctCategories = (value: string): string[] =>
  Array.from(
    new Set(
      value
        .split(',')
        .map(token => token.trim())
        .filter(Boolean)
    )
  );

export function ProfileInfoTab({
  item,
  onUpdateProfile,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled = false,
}: ProfileInfoTabProps) {
  const { t } = useTypedTranslation();
  const [profileName, setProfileName] = useState(item.name);
  const [profileDescription, setProfileDescription] = useState(item.description ?? '');
  const [categoriesInput, setCategoriesInput] = useState(
    (item.categories || item.settings?.metadata?.categories || []).join(', ')
  );
  const [_saving, setSaving] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const previousProfileIdRef = useRef<string | null>(null);
  const lastResetSignalRef = useRef<number | undefined>(resetSignal);
  const lastSaveSignalRef = useRef<number | undefined>(saveSignal);

  useEffect(() => {
    const previousId = previousProfileIdRef.current;
    const switchedProfiles = previousId !== null && previousId !== item.id;

    setProfileName(item.name);
    setProfileDescription(item.description ?? '');
    setCategoriesInput((item.categories || item.settings?.metadata?.categories || []).join(', '));

    if (switchedProfiles) {
      setSuccessMessage(null);
    }
    setErrorMessage(null);

    previousProfileIdRef.current = item.id;
  }, [item.categories, item.description, item.id, item.name, item.settings?.metadata?.categories]);

  const parsedCategories = useMemo(() => toDistinctCategories(categoriesInput), [categoriesInput]);

  const currentSnapshot = useMemo(
    () =>
      JSON.stringify({
        name: profileName.trim(),
        description: profileDescription.trim(),
        categories: parsedCategories.join(','),
      }),
    [profileDescription, profileName, parsedCategories]
  );

  const initialSnapshot = useMemo(
    () =>
      JSON.stringify({
        name: item.name.trim(),
        description: (item.description ?? '').trim(),
        categories: (item.categories || item.settings?.metadata?.categories || []).join(','),
      }),
    [item.categories, item.description, item.name, item.settings?.metadata?.categories]
  );

  const hasChanges = currentSnapshot !== initialSnapshot;

  const handleReset = useCallback(() => {
    setProfileName(item.name);
    setProfileDescription(item.description ?? '');
    setCategoriesInput((item.categories || item.settings?.metadata?.categories || []).join(', '));
    setSuccessMessage(null);
    setErrorMessage(null);
  }, [item.categories, item.description, item.name, item.settings?.metadata?.categories]);

  useEffect(() => {
    if (resetSignal === undefined) return;
    if (lastResetSignalRef.current === undefined) {
      lastResetSignalRef.current = resetSignal;
      return;
    }
    if (resetSignal !== lastResetSignalRef.current) {
      handleReset();
      lastResetSignalRef.current = resetSignal;
    }
  }, [handleReset, resetSignal]);

  useEffect(() => {
    onDirtyChange?.(hasChanges);
  }, [hasChanges, onDirtyChange]);

  const handleSave = useCallback(async () => {
    if (disabled || !onUpdateProfile) return;

    const trimmedName = profileName.trim();
    const trimmedDescription = profileDescription.trim();

    if (!trimmedName) {
      setErrorMessage(t('profiles.status.nameRequired'));
      setSuccessMessage(null);
      return;
    }

    if (!hasChanges) {
      setSuccessMessage(null);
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
        categories: parsedCategories,
      });
      setProfileName(trimmedName);
      setProfileDescription(trimmedDescription);
      setCategoriesInput(parsedCategories.join(', '));
      setSuccessMessage(t('common.status.updated'));
    } catch (error) {
      console.error('Failed to update desktop app profile details:', error);
      setErrorMessage(t('profiles.status.createFailed'));
    } finally {
      setSaving(false);
      onSavingChange?.(false);
    }
  }, [
    disabled,
    hasChanges,
    item.id,
    onSavingChange,
    onUpdateProfile,
    parsedCategories,
    profileDescription,
    profileName,
    t,
  ]);

  useEffect(() => {
    if (saveSignal === undefined || disabled) return;
    if (lastSaveSignalRef.current === undefined) {
      lastSaveSignalRef.current = saveSignal;
      return;
    }
    if (saveSignal !== lastSaveSignalRef.current) {
      lastSaveSignalRef.current = saveSignal;
      void handleSave();
    }
  }, [disabled, handleSave, saveSignal]);

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title={t('profiles.apps.tabs.details')}
        description={t('profiles.apps.pageDescription')}
      >
        {disabled && (
          <div className="flex items-center gap-2 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-neutral-300">
            <Shield size={14} />
            <span>
              System default profiles cannot be edited. Clone this profile to customize it.
            </span>
          </div>
        )}

        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
            {t('profiles.common.fields.name')}
          </label>
          <input
            value={profileName}
            onChange={event => {
              setProfileName(event.target.value);
              setSuccessMessage(null);
              setErrorMessage(null);
            }}
            placeholder={t('profiles.apps.profileNamePlaceholder')}
            className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
            disabled={disabled}
          />
        </div>

        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
            {t('profiles.common.fields.description')}
          </label>
          <textarea
            value={profileDescription}
            onChange={event => {
              setProfileDescription(event.target.value);
              setSuccessMessage(null);
              setErrorMessage(null);
            }}
            placeholder={t('profiles.apps.descriptionPlaceholder')}
            rows={4}
            className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
            disabled={disabled}
          />
        </div>

        <div>
          <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
            {t('profiles.common.fields.categories')}
          </label>
          <input
            value={categoriesInput}
            onChange={event => {
              setCategoriesInput(event.target.value);
              setSuccessMessage(null);
              setErrorMessage(null);
            }}
            placeholder={t('profiles.browser.categoriesPlaceholder')}
            className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm shadow-inner focus:border-sky-400 focus:outline-none dark:border-slate-700/60 dark:bg-slate-950/80 dark:text-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
            disabled={disabled}
          />
          <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
            {t('profiles.containers.form.categoriesHint')}
          </p>
        </div>

        <div className="text-xs text-neutral-500 dark:text-neutral-400">
          {successMessage && (
            <span className="inline-flex items-center gap-1 text-green-600 dark:text-green-400">
              <CheckCircle size={14} /> {successMessage}
            </span>
          )}
          {errorMessage && (
            <span className="inline-flex items-center gap-1 text-red-500">
              <AlertCircle size={14} /> {errorMessage}
            </span>
          )}
        </div>
      </DetailSectionCard>
    </div>
  );
}
