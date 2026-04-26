import { inject, singleton } from 'tsyringe';

import { DEFAULT_DESKTOP_APP_PROFILE_IDS } from '@aglit-ai/types';

import { DesktopAppProfileService } from '../../profile/desktop-app-profile-service';

@singleton()
export class DesktopAppSecurityService {
  constructor(
    @inject('AgentManagementService') private agentManagementService: unknown,
    @inject('DesktopAppProfileService')
    private desktopAppProfileService: DesktopAppProfileService
  ) {}

  async ensureBundleAccess(
    agentId: string | undefined,
    appId: string | null | undefined,
    actionLabel: string
  ): Promise<void> {
    if (!agentId || !appId || typeof appId !== 'string' || !appId.trim()) {
      return;
    }

    const normalizedBundle = appId.trim();
    const normalizedKey = normalizedBundle.toLowerCase();

    try {
      const agentManagementService = this.agentManagementService as {
        getAgent(agentId: string): Promise<{
          securityConfig?: {
            desktopAppProfileId?: string | null;
          } | null;
        } | null>;
      };
      const agent = await agentManagementService.getAgent(agentId);
      const profileId =
        agent?.securityConfig?.desktopAppProfileId ||
        DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP;
      const profile = await this.desktopAppProfileService.getProfile(profileId);
      const allowedAppIds =
        profile?.settings.securitySettings.allowedAppIds ||
        (await this.desktopAppProfileService.getAllowedAppIds(profileId));

      if (this.isBundleAllowed(allowedAppIds, normalizedKey)) {
        return;
      }

      const profileName = profile?.name || 'Desktop & App profile';
      throw new Error(
        `App access blocked: ${normalizedBundle} is not allowed by ${profileName} for ${actionLabel}. Update the agent's Desktop & Apps profile to include this bundle ID, "*" wildcard, or "desktop".`
      );
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('App access blocked')) {
        throw error;
      }
      console.warn(
        `⚠️ [DesktopAppSecurity] Failed to validate bundle access for ${normalizedBundle}:`,
        error
      );
    }
  }

  private isBundleAllowed(allowedAppIds: string[], appId: string): boolean {
    if (!Array.isArray(allowedAppIds) || allowedAppIds.length === 0) {
      return false;
    }

    for (const entry of allowedAppIds) {
      if (typeof entry !== 'string') {
        continue;
      }
      const normalizedEntry = entry.trim().toLowerCase();
      if (!normalizedEntry) {
        continue;
      }
      if (normalizedEntry === '*' || normalizedEntry === appId) {
        return true;
      }
    }

    return false;
  }
}
