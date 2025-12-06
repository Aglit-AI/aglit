import { useEffect, useMemo, useRef, useState } from 'react';

import { Plus, Shield, X } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import api from '../../../../hooks/api';

interface DesktopAppProfile {
  id: string;
  name: string;
  settings?: {
    securitySettings?: {
      allowedAppIds?: string[];
    };
    metadata?: {
      managed?: boolean;
    };
  };
}

interface AppAccessSettingsTabProps {
  item: DesktopAppProfile;
  onUpdate?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
  resetSignal?: number;
  saveSignal?: number;
  disabled?: boolean;
}

const WELL_KNOWN_APPS: Record<string, { label: string; emoji: string }> = {
  '*': { label: 'All Apps', emoji: '🌐' },
  browser: { label: 'Browser (Playwright)', emoji: '🌐' },
  desktop: { label: 'Raw Desktop', emoji: '🖥️' },
  'com.apple.Safari': { label: 'Safari', emoji: '🧭' },
  'com.google.Chrome': { label: 'Chrome', emoji: '🔵' },
  'com.apple.finder': { label: 'Finder', emoji: '📁' },
  'com.apple.Terminal': { label: 'Terminal', emoji: '⬛' },
  'com.microsoft.VSCode': { label: 'VS Code', emoji: '💻' },
};

const formatAppId = (appId: string): string => {
  const known = WELL_KNOWN_APPS[appId];
  if (known) {
    return `${known.emoji} ${known.label}`;
  }
  return appId;
};

export function AppAccessSettingsTab({
  item,
  onUpdate,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled = false,
}: AppAccessSettingsTabProps) {
  const allowedAppIds = useMemo(
    () => item.settings?.securitySettings?.allowedAppIds ?? [],
    [item.settings?.securitySettings?.allowedAppIds]
  );

  const [editingAppIds, setEditingAppIds] = useState<string[]>(allowedAppIds);
  const [pendingInput, setPendingInput] = useState('');
  const [_isSaving, setIsSaving] = useState(false);
  const pendingInputRef = useRef<HTMLInputElement | null>(null);

  const isFullAccess = editingAppIds.includes('*');

  const removeAppId = (index: number) => {
    setEditingAppIds(prev => prev.filter((_, i) => i !== index));
  };

  const updateAppId = (index: number, value: string) => {
    setEditingAppIds(prev => prev.map((appId, i) => (i === index ? value : appId)));
  };

  const addPendingAppIds = () => {
    const candidates = pendingInput
      .split(/[\n,]+/)
      .map(appId => appId.trim())
      .filter(Boolean);

    if (!candidates.length) return;

    setEditingAppIds(prev => {
      const existing = new Set(prev.map(appId => appId.trim().toLowerCase()));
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
      const sanitizedAppIds = editingAppIds
        .map(appId => appId.trim())
        .filter(appId => appId.length > 0);

      await api.call({
        method: 'PUT',
        path: '/desktop-app-profiles/:profileId',
        params: { profileId: item.id },
        body: {
          settings: {
            ...item.settings,
            securitySettings: {
              ...(item.settings?.securitySettings || {}),
              allowedAppIds: sanitizedAppIds,
            },
          },
        },
      });

      setPendingInput('');
      onUpdate?.();
    } catch (error) {
      console.error('Failed to update app access settings:', error);
    } finally {
      setIsSaving(false);
      onSavingChange?.(false);
    }
  };

  useEffect(() => {
    if (resetSignal === undefined) return;
    setEditingAppIds([...allowedAppIds]);
    setPendingInput('');
  }, [resetSignal, allowedAppIds]);

  useEffect(() => {
    if (saveSignal === undefined || disabled) return;
    saveChanges().catch(console.error);
  }, [disabled, saveSignal]);

  const isDirty = useMemo(() => {
    const current = editingAppIds
      .map(o => o.trim())
      .filter(Boolean)
      .sort();
    const original = allowedAppIds
      .map(o => o.trim())
      .filter(Boolean)
      .sort();
    return JSON.stringify(current) !== JSON.stringify(original);
  }, [editingAppIds, allowedAppIds]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    setEditingAppIds([...allowedAppIds]);
  }, [item.id, allowedAppIds]);

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="App Access Control"
        description="Control which macOS applications agents can interact with using this profile."
      >
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-sm text-neutral-600 dark:text-neutral-300">
            <Shield size={16} />
            <span>
              {isFullAccess
                ? 'Full access to all macOS applications and desktop'
                : editingAppIds.length
                  ? `Restricted to ${editingAppIds.length} app${editingAppIds.length === 1 ? '' : 's'}`
                  : 'No apps allowed (profile is restrictive)'}
            </span>
          </div>

          {isFullAccess && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
              <p className="text-sm text-emerald-700 dark:text-emerald-300">
                <strong>Full Access</strong> — This profile allows agents to interact with any macOS
                application and the raw desktop. Remove the "*" entry to restrict access.
              </p>
            </div>
          )}

          <div className="space-y-2">
            {editingAppIds.length === 0 && (
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                No apps defined. Add app bundle IDs or use "*" for full access.
              </p>
            )}

            <div className="space-y-2">
              {editingAppIds.map((appId, index) => (
                <div key={`${appId}-${index}`} className="flex items-center gap-2">
                  <input
                    value={appId}
                    onChange={event => updateAppId(index, event.target.value)}
                    className="flex-1 rounded-lg border border-neutral-300 dark:border-slate-700/60 bg-white dark:bg-slate-950/80 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
                    placeholder="com.apple.Safari"
                    disabled={disabled}
                  />
                  <span className="text-xs text-neutral-500 dark:text-neutral-400 min-w-[100px]">
                    {formatAppId(appId)}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeAppId(index)}
                    disabled={disabled}
                    className="inline-flex items-center justify-center rounded-lg border border-neutral-300 dark:border-slate-600 px-2 py-2 text-neutral-500 hover:text-red-500 disabled:opacity-50 disabled:cursor-not-allowed"
                    title="Remove app"
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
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
                    addPendingAppIds();
                  }
                }}
                className="flex-1 rounded-lg border border-neutral-300 dark:border-slate-700/60 bg-white dark:bg-slate-950/80 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
                placeholder="browser, com.apple.Safari, * (for all)"
                disabled={disabled}
              />
            </div>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Use "browser" for Playwright, "desktop" for raw desktop access, "*" for all apps, or
              bundle IDs like "com.apple.Safari".
            </p>
          </div>

          <div className="flex items-center justify-end">
            <button
              type="button"
              onClick={addPendingAppIds}
              disabled={!pendingInput.trim() || disabled}
              className="inline-flex items-center gap-2 rounded-xl border border-neutral-300 dark:border-slate-600 px-3 py-1.5 text-sm text-neutral-600 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Plus size={14} /> Add app
            </button>
          </div>
        </div>
      </DetailSectionCard>
    </div>
  );
}
