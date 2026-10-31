import { useTypedTranslation } from '@/i18n';

import { useEffect, useMemo, useState } from 'react';

import { BrowserSecurityCard } from '@aglit-ai/shared-ui';

import { p1_profileTools } from '../../../../generated/tool-client';
import { SYSTEM_DEFAULT_TOOLTIP } from '../../../../utils/buildAction';
import { requireTouchId, shouldRequireTouchId } from '../../../../utils/touchId';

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
  const { t } = useTypedTranslation();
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
  const [_isSaving, setIsSaving] = useState(false);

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

  const saveChanges = async () => {
    if (disabled) return;
    setIsSaving(true);
    onSavingChange?.(true);

    try {
      if (shouldRequireTouchId()) {
        const auth = await requireTouchId('Save browser profile security');
        if (!auth.success) {
          throw new Error(t('common.error.touchIdRequired'));
        }
      }
      const sanitizedOrigins = editingOrigins
        .map(origin => origin.trim())
        .filter(origin => origin.length > 0);

      await p1_profileTools.profile(
        {
          profile: 'browser',
          action: 'update',
          args: {
            profileId: item.id,
            securitySettings: {
              ...(item.settings?.securitySettings || {}),
              allowedOrigins: sanitizedOrigins,
            },
            settings: {
              ...(item.settings || {}),
              sessionOptions: {
                ...(item.settings?.sessionOptions || {}),
              },
            },
          },
        },
        'UI: Update browser profile security settings'
      );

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
      <BrowserSecurityCard
        name="Security"
        description="Control the origins this browser profile can access."
        allowedOrigins={editingOrigins}
        onOriginsChange={setEditingOrigins}
        disabled={disabled}
        disabledTooltip={SYSTEM_DEFAULT_TOOLTIP}
        errors={originErrors}
        placeholder="https://example.com/*"
        addPlaceholder="https://app.company.com/*"
        addButtonLabel="Add another origin"
        variant="settings"
      />
    </div>
  );
}
