import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Plus, Shield, X } from 'lucide-react';

import { typography } from '../../../../components/layouts';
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

  // State for editing
  const [isEditing, setIsEditing] = useState(false);
  const [editingOrigins, setEditingOrigins] = useState<string[]>([]);
  const [pendingInput, setPendingInput] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const pendingInputRef = useRef<HTMLTextAreaElement | null>(null);

  const originErrors = useMemo(() => {
    const counts = new Map<string, number>();
    editingOrigins.forEach(origin => {
      const normalized = origin.trim().toLowerCase();
      counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
    });

    return editingOrigins.map(origin => {
      const value = origin.trim();

      if (!value) {
        return 'Origin cannot be empty.';
      }

      if (value.includes(' ')) {
        return 'Remove spaces from the origin value.';
      }

      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
        return 'Include a scheme such as https:// or chrome-extension://';
      }

      if ((counts.get(value.toLowerCase()) ?? 0) > 1) {
        return 'Duplicate origin. Remove one of the copies.';
      }

      return undefined;
    });
  }, [editingOrigins]);

  const hasValidationErrors = originErrors.some(error => Boolean(error));

  // Determine the effective allowed origins from either format
  let allowedOrigins: string[] = [];
  let hasRestrictions = false;

  if (securitySettings?.allowedOrigins) {
    allowedOrigins = securitySettings.allowedOrigins;
    hasRestrictions = allowedOrigins.length > 0;
  } else if (networkAccessControls) {
    // Convert legacy format to display format
    if (!networkAccessControls.allowAllByDefault && networkAccessControls.allowedDomains?.length) {
      allowedOrigins = [
        ...networkAccessControls.allowedDomains.map(domain => `http://${domain}:*`),
        ...networkAccessControls.allowedDomains.map(domain => `https://${domain}:*`),
      ];
      hasRestrictions = true;
    }
    // Also include explicit URL patterns if available
    if (networkAccessControls.allowedURLPatterns?.length) {
      allowedOrigins = [...allowedOrigins, ...networkAccessControls.allowedURLPatterns];
      hasRestrictions = true;
    }
  }

  allowedOrigins = allowedOrigins.map(origin => origin.trim()).filter(Boolean);
  if (!hasRestrictions && allowedOrigins.length > 0) {
    hasRestrictions = true;
  }

  // Helper functions for editing
  const startEditing = () => {
    if (disabled) {
      return;
    }
    setEditingOrigins([...allowedOrigins]);
    setIsEditing(true);
    setPendingInput('');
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

    if (!candidates.length) {
      return;
    }

    setEditingOrigins(prev => {
      const existing = new Set(prev.map(origin => origin.trim()));
      const next = [...prev];

      candidates.forEach(candidate => {
        if (!existing.has(candidate)) {
          next.push(candidate);
          existing.add(candidate);
        }
      });

      return next;
    });

    setPendingInput('');
    pendingInputRef.current?.focus();
  };

  const saveChanges = async () => {
    if (disabled) {
      return;
    }
    setIsSaving(true);
    onSavingChange?.(true);
    try {
      const sanitizedOrigins = editingOrigins
        .map(origin => origin.trim())
        .filter(origin => origin.length > 0);

      const updatedSettings = {
        ...item.settings,
        securitySettings: {
          ...securitySettings,
          allowedOrigins: sanitizedOrigins,
        },
      };

      await api.call({
        method: 'PUT',
        path: '/browser-profiles/:profileId',
        params: { profileId: item.id },
        body: {
          settings: updatedSettings,
        },
      });

      setIsEditing(false);
      setEditingOrigins([]);
      setPendingInput('');
      onUpdate?.();
    } catch (error) {
      console.error('Failed to update security settings:', error);
      // TODO: Show error notification
    } finally {
      setIsSaving(false);
      onSavingChange?.(false);
    }
  };

  const normalizedAllowedOrigins = useMemo(() => {
    return allowedOrigins
      .map(origin => origin.trim())
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
  }, [allowedOrigins]);

  const normalizedEditingOrigins = useMemo(() => {
    return editingOrigins
      .map(origin => origin.trim())
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
  }, [editingOrigins]);

  const hasPendingChanges = useMemo(() => {
    if (!isEditing) {
      return false;
    }

    if (pendingInput.trim().length > 0) {
      return true;
    }

    return JSON.stringify(normalizedEditingOrigins) !== JSON.stringify(normalizedAllowedOrigins);
  }, [isEditing, normalizedAllowedOrigins, normalizedEditingOrigins, pendingInput]);

  useEffect(() => {
    onDirtyChange?.(hasPendingChanges);
  }, [hasPendingChanges, onDirtyChange]);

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
      cancelEditing();
      lastResetSignalRef.current = resetSignal;
    }
  }, [resetSignal, cancelEditing]);

  useEffect(() => {
    cancelEditing();
  }, [item.id, cancelEditing]);

  useEffect(() => {
    if (disabled) {
      cancelEditing();
    }
  }, [disabled, cancelEditing]);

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
      saveChanges().catch(error => {
        console.error('Failed to save browser security settings from footer:', error);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveSignal, disabled]);

  if (!hasRestrictions && !isEditing) {
    return (
      <div className={typography.container}>
        <div className={typography.emptyState.container}>
          <Shield className={typography.emptyState.icon} />
          <h3 className={typography.emptyState.title}>No Security Restrictions</h3>
          <p className={typography.emptyState.description}>
            This browser profile allows access to all websites and origins. No specific restrictions
            are configured.
          </p>
          {!disabled && (
            <button
              onClick={startEditing}
              className="mt-4 px-4 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-lg transition-colors flex items-center gap-2"
            >
              <Shield size={16} />
              Add Security Settings
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={typography.container}>
      <div className={typography.section}>
        <div>
          <div className="flex items-center justify-between mb-4">
            <h3 className={typography.sectionHeader}>
              <Shield size={20} className="text-red-500" />
              Security Configuration
            </h3>
            {!disabled && !isEditing && (hasRestrictions || allowedOrigins.length > 0) && (
              <button
                onClick={startEditing}
                className="px-3 py-1 text-sm bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-700 dark:hover:bg-neutral-600 text-neutral-700 dark:text-neutral-300 rounded-lg transition-colors"
              >
                Edit
              </button>
            )}
          </div>

          <div className={typography.card}>
            <div className="space-y-4">
              <div>
                <h4 className={typography.fieldLabel}>Allowed Origins</h4>

                {isEditing ? (
                  <div className="space-y-4">
                    <div className="space-y-3">
                      {editingOrigins.length > 0 ? (
                        editingOrigins.map((origin, index) => (
                          <div key={index} className="space-y-1">
                            <div className="flex items-start gap-2">
                              <input
                                type="text"
                                value={origin}
                                onChange={event => updateOrigin(index, event.target.value)}
                                placeholder="https://example.com or https://*.example.com"
                                className={`flex-1 px-3 py-2 border rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 disabled:bg-neutral-200 dark:disabled:bg-neutral-800 disabled:cursor-not-allowed ${originErrors[index] ? 'border-red-400 focus:ring-red-500 focus:border-red-500 dark:border-red-500' : 'border-neutral-300 dark:border-neutral-600'}`}
                                disabled={disabled}
                                readOnly={disabled}
                              />
                              <button
                                onClick={() => removeOrigin(index)}
                                className="px-2 py-2 text-red-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                disabled={disabled}
                                title="Remove origin"
                              >
                                <X size={14} />
                              </button>
                            </div>
                            {originErrors[index] && (
                              <p className={`text-xs text-red-600 dark:text-red-400`}>
                                {originErrors[index]}
                              </p>
                            )}
                          </div>
                        ))
                      ) : (
                        <div className="rounded-lg border border-dashed border-neutral-300 dark:border-neutral-600 bg-neutral-50/80 dark:bg-neutral-800/40 p-3">
                          <p className={typography.small}>
                            No origins added yet. Use the field below to add one origin per line.
                          </p>
                        </div>
                      )}
                    </div>

                    <div className="space-y-2">
                      <label className={`${typography.fieldLabel} block`}>
                        Add origins in bulk
                      </label>
                      <textarea
                        ref={pendingInputRef}
                        value={pendingInput}
                        onChange={event => setPendingInput(event.target.value)}
                        onKeyDown={event => {
                          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                            event.preventDefault();
                            addPendingOrigins();
                          }
                        }}
                        placeholder="https://app.example.com\nhttps://*.example.com\nhttp://localhost:*"
                        rows={3}
                        className="w-full px-3 py-2 border border-neutral-300 dark:border-neutral-600 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 bg-white dark:bg-neutral-700 text-neutral-900 dark:text-neutral-100 disabled:bg-neutral-200 dark:disabled:bg-neutral-800 disabled:cursor-not-allowed"
                        disabled={disabled}
                      />
                      <div className="flex items-start justify-between gap-2">
                        <p className={`${typography.small} flex-1`}>
                          Enter one origin per line or separate them with commas. Existing entries
                          and duplicates are ignored automatically.
                        </p>
                        {!disabled && (
                          <button
                            onClick={addPendingOrigins}
                            disabled={!pendingInput.trim()}
                            className="shrink-0 px-3 py-2 bg-sky-600 hover:bg-sky-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-lg transition-colors flex items-center gap-1"
                          >
                            <Plus size={16} />
                            Add Origins
                          </button>
                        )}
                      </div>
                    </div>

                    {hasValidationErrors && (
                      <div className={typography.infoBox.red}>
                        <div className={typography.infoText.red}>
                          Resolve the highlighted issues before saving.
                        </div>
                      </div>
                    )}

                    {!disabled && (
                      <div className="flex justify-end gap-2 pt-2 border-t border-neutral-200 dark:border-neutral-700">
                        <button
                          onClick={cancelEditing}
                          disabled={isSaving}
                          className="px-4 py-2 text-sm font-medium text-neutral-700 dark:text-neutral-300 bg-neutral-100 dark:bg-neutral-700 hover:bg-neutral-200 dark:hover:bg-neutral-600 disabled:opacity-50 rounded-lg transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className={typography.cardBordered}>
                    {allowedOrigins.length > 0 ? (
                      <div className="space-y-2">
                        <p className={typography.body}>
                          Access is limited to the following origins:
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {allowedOrigins.map((origin, index) => (
                            <span
                              key={index}
                              className={`inline-flex items-center gap-1 ${typography.tag.gray}`}
                            >
                              <span className="font-mono text-xs">{origin}</span>
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <p className={typography.body}>
                          All websites and origins are currently permitted for this profile.
                        </p>
                        <p className={typography.small}>
                          Configure allowed origins to restrict access.
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        <div>
          <h3 className={typography.subsectionHeader}>Security Notes</h3>
          <div className={typography.infoBox.blue}>
            <div className={typography.infoText.blue}>
              <div className="space-y-2">
                <p>
                  <strong>Allowed Origins:</strong> Only these origins will be permitted. All other
                  origins will be blocked automatically.
                </p>
                <p>
                  <strong>Wildcards:</strong> Use patterns like{' '}
                  <code className={typography.codeInline}>https://*.example.com</code> to match
                  subdomains, or <code className={typography.codeInline}>http://localhost:*</code>{' '}
                  to match any localhost port.
                </p>
                <p>
                  <strong>Empty List:</strong> If no allowed origins are specified, all websites are
                  accessible.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
