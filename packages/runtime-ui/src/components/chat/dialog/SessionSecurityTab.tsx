import { VmExecutionInfo } from '../../terminal/VmExecutionInfo';
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import {
  BrowserSecurityCard,
  DesktopAppSecurityCard,
} from '@aglit-ai/shared-ui';
import type {
  ManagedBrowserProfileDefinition,
  ManagedDesktopAppProfileDefinition,
} from '@aglit-ai/types';
import {
  MANAGED_BROWSER_PROFILES,
  MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS,
} from '@aglit-ai/types';
import { Shield } from 'lucide-react';

/** Full profile data for security display */
export interface ProfileSecurityData {
  id?: string;
  name?: string;
  description?: string;
  allowedOrigins?: string[];
  allowedCommands?: string[];
  allowedReadDirectories?: string[];
  allowedWriteDirectories?: string[];
  allowedAppIds?: string[];
}

export interface SessionProfilesSummary {
  browserProfileId?: string;
  desktopAppProfileId?: string;
  /** Full browser profile data (when available) */
  browserProfile?: ProfileSecurityData;
  /** Full desktop app profile data (when available) */
  desktopAppProfile?: ProfileSecurityData;
}

/**
 * Get browser profile settings by ID
 */
function getBrowserProfileSettings(
  profileId: string | undefined
): ManagedBrowserProfileDefinition | null {
  if (!profileId) return null;
  return (
    MANAGED_BROWSER_PROFILES.find((p: ManagedBrowserProfileDefinition) => p.id === profileId) ??
    null
  );
}

/**
 * Get desktop app profile settings by ID
 */
function getDesktopAppProfileSettings(
  profileId: string | undefined
): ManagedDesktopAppProfileDefinition | null {
  if (!profileId) return null;
  return (
    MANAGED_DESKTOP_APP_PROFILE_DEFINITIONS.find(
      (p: ManagedDesktopAppProfileDefinition) => p.id === profileId
    ) ?? null
  );
}

interface SessionSecurityTabProps {
  sessionProfiles: SessionProfilesSummary;
}

export const SessionSecurityTab = memo(function SessionSecurityTab({
  sessionProfiles,
}: SessionSecurityTabProps) {
  const { t } = useTypedTranslation();

  // Use full profile data if available, otherwise fall back to managed profile lookup
  const browserProfileDef = getBrowserProfileSettings(sessionProfiles.browserProfileId);
  const desktopAppProfileDef = getDesktopAppProfileSettings(sessionProfiles.desktopAppProfileId);

  // Merge field-by-field so partial snapshots still inherit managed restrictions by profile id.
  const browserData = {
    id: sessionProfiles.browserProfile?.id ?? browserProfileDef?.id,
    name: sessionProfiles.browserProfile?.name ?? browserProfileDef?.name,
    description: sessionProfiles.browserProfile?.description ?? browserProfileDef?.description,
    allowedOrigins:
      sessionProfiles.browserProfile?.allowedOrigins ??
      browserProfileDef?.settings.securitySettings?.allowedOrigins,
  };
  const desktopAppData = {
    id: sessionProfiles.desktopAppProfile?.id ?? desktopAppProfileDef?.id,
    name: sessionProfiles.desktopAppProfile?.name ?? desktopAppProfileDef?.name,
    description:
      sessionProfiles.desktopAppProfile?.description ?? desktopAppProfileDef?.description,
    allowedAppIds:
      sessionProfiles.desktopAppProfile?.allowedAppIds ??
      desktopAppProfileDef?.settings.securitySettings.allowedAppIds,
  };

  return (
    <div className="space-y-4 text-sm text-slate-200">
      {/* Header */}
      <div className="flex items-center gap-2 text-slate-400">
        <Shield className="h-4 w-4" />
        <span>{t('common.sessionSettings.securityDescription')}</span>
      </div>

      <div className="space-y-3">
        {/* Browser Profile */}
        <BrowserSecurityCard
          name={browserData.name}
          description={browserData.description}
          allowedOrigins={browserData.allowedOrigins}
          variant="preview"
        />

        <VmExecutionInfo />

        {/* Desktop App Profile */}
        <DesktopAppSecurityCard
          name={desktopAppData.name}
          description={desktopAppData.description}
          allowedAppIds={desktopAppData.allowedAppIds}
          variant="preview"
        />
      </div>
    </div>
  );
});
