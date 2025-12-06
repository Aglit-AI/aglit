import { useEffect, useMemo, useRef, useState } from 'react';

import { Plus, Shield, X } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import api from '../../../../hooks/api';
import { SYSTEM_DEFAULT_TOOLTIP } from '../../../../utils/buildAction';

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
    sessionOptions?: {};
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

  const allowedOrigins = useMemo(() => {
    let origins: string[] = [];

    if (securitySettings?.allowedOrigins?.length) {
      origins = securitySettings.allowedOrigins;
    } else if (networkAccessControls) {
      const {
        allowAllByDefault,
        allowedDomains = [],
        allowedURLPatterns = [],
      } = networkAccessControls;
      if (!allowAllByDefault && allowedDomains.length) {
        origins = allowedDomains.flatMap(domain => [`http://${domain}:*`, `https://${domain}:*`]);
      }
      if (allowedURLPatterns.length) {
        origins = [...origins, ...allowedURLPatterns];
      }
    }

    return origins.map(origin => origin.trim()).filter(Boolean);
  }, [networkAccessControls, securitySettings?.allowedOrigins]);

  const [editingOrigins, setEditingOrigins] = useState<string[]>(allowedOrigins);
  const [pendingInput, setPendingInput] = useState('');
  const [_isSaving, setIsSaving] = useState(false);
  const pendingInputRef = useRef<HTMLInputElement | null>(null);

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
          sessionOptions: {
            ...(item.settings?.sessionOptions || {}),
          },
        },
      };

      await api.call({
        method: 'PUT',
        path: '/browser-profiles/:profileId',
        params: { profileId: item.id },
        body: payload,
      });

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
    setEditingOrigins([...allowedOrigins]);
    setPendingInput('');
  }, [resetSignal, allowedOrigins]);

  useEffect(() => {
    if (saveSignal === undefined || disabled) return;
    saveChanges().catch(console.error);
  }, [disabled, saveSignal]);

  const isDirty = useMemo(() => {
    const current = editingOrigins
      .map(o => o.trim())
      .filter(Boolean)
      .sort();
    const original = allowedOrigins
      .map(o => o.trim())
      .filter(Boolean)
      .sort();
    const originsChanged = JSON.stringify(current) !== JSON.stringify(original);
    return originsChanged;
  }, [editingOrigins, allowedOrigins]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    setEditingOrigins([...allowedOrigins]);
  }, [item.id, allowedOrigins]);

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Security"
        description="Control the origins this browser profile can access."
      >
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-sm text-neutral-600 dark:text-neutral-300">
            <Shield size={16} />
            <span>
              {editingOrigins.length
                ? `Restricted to ${editingOrigins.length} origin${editingOrigins.length === 1 ? '' : 's'}`
                : 'No restrictions (full internet access)'}
            </span>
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
                    className="flex-1 rounded-lg border border-neutral-300 dark:border-slate-700/60 bg-white dark:bg-slate-950/80 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
                    placeholder="https://example.com/*"
                    disabled={disabled}
                    title={disabled ? SYSTEM_DEFAULT_TOOLTIP : undefined}
                  />
                  <button
                    type="button"
                    onClick={() => removeOrigin(index)}
                    disabled={disabled}
                    className="inline-flex items-center justify-center rounded-lg border border-neutral-300 dark:border-slate-600 px-2 py-2 text-neutral-500 hover:text-red-500 disabled:opacity-50 disabled:cursor-not-allowed"
                    title={disabled ? SYSTEM_DEFAULT_TOOLTIP : 'Remove origin'}
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>

            {originErrors.some(Boolean) && (
              <ul className="space-y-1 text-xs text-red-500">
                {originErrors.map((error, index) => (error ? <li key={index}>{error}</li> : null))}
              </ul>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <input
                ref={pendingInputRef}
                value={pendingInput}
                onChange={event => setPendingInput(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    addPendingOrigins();
                  }
                }}
                className="flex-1 rounded-lg border border-neutral-300 dark:border-slate-700/60 bg-white dark:bg-slate-950/80 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
                placeholder="https://app.company.com/*"
                disabled={disabled}
                title={disabled ? SYSTEM_DEFAULT_TOOLTIP : undefined}
              />
            </div>
          </div>

          <div className="flex items-center justify-end">
            <button
              type="button"
              onClick={addPendingOrigins}
              disabled={!pendingInput.trim() || disabled}
              className="inline-flex items-center gap-2 rounded-xl border border-neutral-300 dark:border-slate-600 px-3 py-1.5 text-sm text-neutral-600 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed"
              title={disabled ? SYSTEM_DEFAULT_TOOLTIP : undefined}
            >
              <Plus size={14} /> Add another origin
            </button>
          </div>
        </div>
      </DetailSectionCard>
    </div>
  );
}
