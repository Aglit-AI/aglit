import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Plus, Shield, X } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import api from '../../../../hooks/api';

interface BrowserSecuritySettings {
  allowedOrigins?: string[];
}

interface NetworkAccessControls {
  allowAllByDefault?: boolean;
  allowedDomains?: string[];
  allowedURLPatterns?: string[];
}

interface BrowserProfile {
  id: string;
  name: string;
  settings?: {
    securitySettings?: BrowserSecuritySettings;
    networkAccessControls?: NetworkAccessControls;
  };
}

interface SecuritySettingsTabProps {
  item: BrowserProfile;
  onUpdate?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
  resetSignal?: number;
  saveSignal?: number;
  disabled?: boolean;
}

export function SecuritySettingsTab({
  item,
  onUpdate,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled = false,
}: SecuritySettingsTabProps) {
  const securitySettings = item.settings?.securitySettings;
  const networkAccessControls = item.settings?.networkAccessControls;

  const [isEditing, setIsEditing] = useState(false);
  const [editingOrigins, setEditingOrigins] = useState<string[]>([]);
  const [pendingInput, setPendingInput] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const pendingInputRef = useRef<HTMLTextAreaElement | null>(null);

  const allowedOrigins = useMemo(() => {
    let origins: string[] = [];

    if (securitySettings?.allowedOrigins?.length) {
      origins = securitySettings.allowedOrigins;
    } else if (networkAccessControls) {
      const { allowAllByDefault, allowedDomains = [], allowedURLPatterns = [] } =
        networkAccessControls;
      if (!allowAllByDefault && allowedDomains.length) {
        origins = allowedDomains.flatMap(domain => [
          `http://${domain}:*`,
          `https://${domain}:*`,
        ]);
      }
      if (allowedURLPatterns.length) {
        origins = [...origins, ...allowedURLPatterns];
      }
    }

    return origins.map(origin => origin.trim()).filter(Boolean);
  }, [networkAccessControls, securitySettings?.allowedOrigins]);

  const originErrors = useMemo(() => {
    const counts = new Map<string, number>();
    editingOrigins.forEach(origin => {
      const normalized = origin.trim().toLowerCase();
      counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
    });

    return editingOrigins.map(origin => {
      const value = origin.trim();
      if (!value) return 'Origin cannot be empty.';
      if (value.includes(' ')) return 'Remove spaces from the origin value.';
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
        return 'Include a scheme such as https:// or chrome-extension://';
      }
      if ((counts.get(value.toLowerCase()) ?? 0) > 1) {
        return 'Duplicate origin. Remove one of the copies.';
      }
      return undefined;
    });
  }, [editingOrigins]);

  const hasValidationErrors = originErrors.some(Boolean);

  const startEditing = () => {
    if (disabled) return;
    setEditingOrigins([...allowedOrigins]);
    setPendingInput('');
    setIsEditing(true);
  };

  const cancelEditing = useCallback(() => {
    setIsEditing(false);
    setEditingOrigins([]);
    setPendingInput('');
  }, []);

  const removeOrigin = (index: number) => {
    setEditingOrigins(prev => prev.filter((_, i) => i !== index));
  };

  const updateOrigin = (index: number, value: string) => {
    setEditingOrigins(prev => prev.map((origin, i) => (i === index ? value : origin)));
  };

  const addPendingOrigins = () => {
    const candidates = pendingInput
      .split(/[\n,]+/)
      .map(origin => origin.trim())
      .filter(Boolean);

    if (!candidates.length) return;

    setEditingOrigins(prev => {
      const existing = new Set(prev.map(origin => origin.trim().toLowerCase()));
      const next = [...prev];

      candidates.forEach(candidate => {
        const normalized = candidate.toLowerCase();
        if (!existing.has(normalized)) {
          next.push(candidate);
          existing.add(normalized);
        }
      });

      return next;
    });

    setPendingInput('');
    pendingInputRef.current?.focus();
  };

  const saveChanges = async () => {
    if (disabled) return;
    setIsSaving(true);
    onSavingChange?.(true);

    try {
      const sanitizedOrigins = editingOrigins
        .map(origin => origin.trim())
        .filter(origin => origin.length > 0);

      const payload = {
        settings: {
          ...item.settings,
          securitySettings: {
            ...(item.settings?.securitySettings || {}),
            allowedOrigins: sanitizedOrigins,
          },
        },
      };

      await api.call({
        method: 'PUT',
        path: '/browser-profiles/:profileId',
        params: { profileId: item.id },
        body: payload,
      });

      setIsEditing(false);
      setEditingOrigins([]);
      setPendingInput('');
      onUpdate?.();
    } catch (error) {
      console.error('Failed to update browser security settings:', error);
    } finally {
      setIsSaving(false);
      onSavingChange?.(false);
    }
  };

  useEffect(() => {
    if (resetSignal === undefined) return;
    setIsEditing(false);
    setEditingOrigins([]);
    setPendingInput('');
  }, [resetSignal]);

  useEffect(() => {
    if (saveSignal === undefined || disabled) return;
    saveChanges().catch(console.error);
  }, [disabled, saveSignal]);

  useEffect(() => {
    onDirtyChange?.(isEditing);
  }, [isEditing, onDirtyChange]);

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Security"
        description="Control the origins this browser profile can access."
      >
        {!isEditing ? (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm text-neutral-600 dark:text-neutral-300">
                <Shield size={16} />
                <span>
                  {allowedOrigins.length
                    ? `Restricted to ${allowedOrigins.length} origins`
                    : 'No restrictions (full internet access)'}
                </span>
              </div>
              {!disabled && (
                <button
                  onClick={startEditing}
                  className="inline-flex items-center gap-2 rounded-xl border border-neutral-300 dark:border-neutral-600 px-3 py-1.5 text-sm font-medium text-neutral-700 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700"
                >
                  Edit Restrictions
                </button>
              )}
            </div>

            {allowedOrigins.length > 0 ? (
              <ul className="space-y-2 text-sm text-neutral-600 dark:text-neutral-300">
                {allowedOrigins.map(origin => (
                  <li
                    key={origin}
                    className="rounded-lg border border-neutral-200/60 dark:border-neutral-700/60 bg-white/80 dark:bg-neutral-900/80 px-3 py-2"
                  >
                    {origin}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="rounded-lg border border-dashed border-neutral-300 dark:border-neutral-600 bg-neutral-50 dark:bg-neutral-800/60 px-4 py-5 text-sm text-neutral-500 dark:text-neutral-400">
                All origins are currently allowed. Add restrictions to limit browser access.
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-sm text-neutral-600 dark:text-neutral-300">
              <Shield size={16} />
              <span>Edit allowed origins</span>
            </div>

            <div className="space-y-2">
              {editingOrigins.length === 0 && (
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  No origins defined. Add one or more origins to restrict access.
                </p>
              )}

              <div className="space-y-2">
                {editingOrigins.map((origin, index) => (
                  <div key={`${origin}-${index}`} className="flex items-center gap-2">
                    <input
                      value={origin}
                      onChange={event => updateOrigin(index, event.target.value)}
                      className="flex-1 rounded-lg border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 px-3 py-2 text-sm"
                      placeholder="https://example.com/*"
                    />
                    <button
                      type="button"
                      onClick={() => removeOrigin(index)}
                      className="inline-flex items-center justify-center rounded-lg border border-neutral-300 dark:border-neutral-600 px-2 py-2 text-neutral-500 hover:text-red-500"
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>

              {originErrors.some(Boolean) && (
                <ul className="space-y-1 text-xs text-red-500">
                  {originErrors.map((error, index) =>
                    error ? <li key={index}>{error}</li> : null
                  )}
                </ul>
              )}
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                Add origins (comma or newline separated)
              </label>
              <textarea
                ref={pendingInputRef}
                value={pendingInput}
                onChange={event => setPendingInput(event.target.value)}
                rows={3}
                className="w-full rounded-lg border border-neutral-300 dark:border-neutral-600 bg-white dark:bg-neutral-800 px-3 py-2 text-sm"
                placeholder="https://app.company.com/*\nhttps://*.trusted.com/*"
              />
              <button
                type="button"
                onClick={addPendingOrigins}
                className="inline-flex items-center gap-2 rounded-xl border border-neutral-300 dark:border-neutral-600 px-3 py-1.5 text-sm text-neutral-600 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700"
              >
                <Plus size={14} /> Add Origins
              </button>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={cancelEditing}
                className="inline-flex items-center gap-2 rounded-xl border border-neutral-300 dark:border-neutral-600 px-3 py-1.5 text-sm text-neutral-600 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={saveChanges}
                disabled={isSaving || hasValidationErrors}
                className="inline-flex items-center gap-2 rounded-xl bg-sky-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-sky-700 disabled:cursor-not-allowed disabled:bg-sky-400"
              >
                {isSaving ? 'Saving…' : 'Save Changes'}
              </button>
            </div>
          </div>
        )}
      </DetailSectionCard>
    </div>
  );
}
