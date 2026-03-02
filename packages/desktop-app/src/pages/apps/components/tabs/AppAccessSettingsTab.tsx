import { useTypedTranslation } from '@/i18n';

import { useEffect, useMemo, useState } from 'react';

import { DesktopAppSecurityCard } from '@aglit-ai/shared-ui';

import { p1_profileTools } from '../../../../generated/tool-client';
import { requireTouchId, shouldRequireTouchId } from '../../../../utils/touchId';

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

export function AppAccessSettingsTab({
  item,
  onUpdate,
  onDirtyChange,
  onSavingChange,
  resetSignal,
  saveSignal,
  disabled = false,
}: AppAccessSettingsTabProps) {
  const { t } = useTypedTranslation();
  const allowedAppIds = useMemo(
    () => item.settings?.securitySettings?.allowedAppIds ?? [],
    [item.settings?.securitySettings?.allowedAppIds]
  );

  const [editingAppIds, setEditingAppIds] = useState<string[]>(allowedAppIds);
  const [_isSaving, setIsSaving] = useState(false);

  const saveChanges = async () => {
    if (disabled) return;
    setIsSaving(true);
    onSavingChange?.(true);

    try {
      if (shouldRequireTouchId()) {
        const auth = await requireTouchId('Save app profile access');
        if (!auth.success) {
          throw new Error(t('common.error.touchIdRequired'));
        }
      }
      const sanitizedAppIds = editingAppIds
        .map(appId => appId.trim())
        .filter(appId => appId.length > 0);

      const result = await p1_profileTools.profile(
        {
          profile: 'desktop',
          action: 'update',
          args: {
            profileId: item.id,
            settings: {
              ...item.settings,
              securitySettings: {
                ...(item.settings?.securitySettings || {}),
                allowedAppIds: sanitizedAppIds,
              },
            },
          },
        },
        'Updating desktop app access settings'
      );

      if (!result.success) {
        throw new Error(result.error || 'Failed to update settings');
      }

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
      <DesktopAppSecurityCard
        name="App Access Control"
        description="Control which macOS applications agents can interact with using this profile."
        allowedAppIds={editingAppIds}
        onAppIdsChange={setEditingAppIds}
        disabled={disabled}
        placeholder="com.apple.Safari"
        addPlaceholder="com.apple.Safari, * (for all)"
        helpText='Use "desktop" for raw desktop access, "*" for all apps, or bundle IDs like "com.apple.Safari".'
        addButtonLabel="Add app"
        variant="settings"
      />
    </div>
  );
}
