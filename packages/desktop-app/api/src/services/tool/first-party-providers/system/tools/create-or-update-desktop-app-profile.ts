import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseDesktopAppProfileBuilderTool } from '../base-desktop-app-profile-builder-tool';

/**
 * Unified tool for creating or updating desktop app profiles.
 *
 * - If `profileId` is provided and the profile exists, updates it
 * - If `profileId` is not provided, creates a new profile
 * - If `cloneFrom` is provided, clones from that profile and applies overrides
 */
export class CreateOrUpdateDesktopAppProfileTool extends BaseDesktopAppProfileBuilderTool {
  get id(): string {
    return 'p1_system_create_or_update_desktop_app_profile';
  }

  get name(): string {
    return 'p1_system_create_or_update_desktop_app_profile';
  }

  get description(): string {
    return 'Create a new desktop app profile or update an existing one. If profileId is provided and exists, updates that profile. If cloneFrom is provided, creates a new profile based on the source profile.';
  }

  get shortDescription(): string {
    return 'Create or update desktop app profile';
  }

  get categories(): string[] {
    return ['Profiles', 'Apps'];
  }

  get providerId(): string {
    return 'desktop-app-profile-builder';
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        profileId: {
          type: 'string',
          description: 'ID of profile to update (omit to create new)',
        },
        name: {
          type: 'string',
          description: 'Profile name',
        },
        description: {
          type: 'string',
          description: 'Profile description',
        },
        allowedAppIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of allowed application bundle IDs (e.g., com.apple.finder)',
        },
        cloneFrom: {
          type: 'string',
          description: 'ID of a desktop app profile to clone from',
        },
      },
      required: [],
    };
    return schema;
  }

  get outputSchema() {
    const schema: ExtendedJSONSchema = {
      type: 'object',
      properties: {
        success: { type: 'boolean', description: 'Operation success status' },
        operation: { type: 'string', description: 'Operation performed: "created", "updated", or "cloned"' },
        profile: {
          type: 'object',
          description: 'Desktop app profile serialized with ISO timestamps',
        },
      },
      required: ['success', 'operation', 'profile'],
    };
    return schema;
  }

  async execute(
    rawArgs: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const { profileId, cloneFrom, ...configFields } = rawArgs;

      if (profileId) {
        return await this.updateProfile(profileId, configFields);
      } else if (cloneFrom) {
        return await this.cloneProfile(cloneFrom, configFields);
      } else {
        return await this.createProfile(configFields);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to create/update desktop app profile: ${message}`);
    }
  }

  private async createProfile(config: Record<string, any>): Promise<CallToolResult> {
    const { name, description, allowedAppIds } = config;

    if (!name || typeof name !== 'string' || !name.trim()) {
      return this.createErrorResult('name is required to create a desktop app profile.');
    }

    if (!allowedAppIds || !Array.isArray(allowedAppIds) || allowedAppIds.length === 0) {
      return this.createErrorResult('allowedAppIds is required to create a desktop app profile.');
    }

    const service = this.ensureService();
    const profile = await service.createProfile({
      name: name.trim(),
      description: description?.trim() || '',
      allowedAppIds,
    });
    const serialized = this.serializeProfile(profile);

    return this.createSuccessResult(
      { success: true, operation: 'created', profile: serialized },
      `Desktop app profile created successfully.\n\n${JSON.stringify(serialized, null, 2)}`
    );
  }

  private async updateProfile(profileId: string, updates: Record<string, any>): Promise<CallToolResult> {
    const { name, description, allowedAppIds } = updates;

    if (name === undefined && description === undefined && allowedAppIds === undefined) {
      return this.createErrorResult(
        'Provide at least one field (name, description, or allowedAppIds) to update.'
      );
    }

    this.logExecution('Updating desktop app profile', { profileId });

    const service = this.ensureService();
    const updatedProfile = await service.updateProfile(profileId, {
      name,
      description,
      allowedAppIds,
    });
    const serialized = this.serializeProfile(updatedProfile);

    return this.createSuccessResult(
      { success: true, operation: 'updated', profile: serialized },
      `Desktop app profile updated successfully.\n\n${JSON.stringify(serialized, null, 2)}`
    );
  }

  private async cloneProfile(sourceProfileId: string, overrides: Record<string, any>): Promise<CallToolResult> {
    const service = this.ensureService();
    const sourceProfile = await service.getProfile(sourceProfileId);

    if (!sourceProfile) {
      return this.createErrorResult(`Source desktop app profile not found: ${sourceProfileId}`);
    }

    const profile = await service.createProfile({
      name: overrides.name ?? `${sourceProfile.name} (Copy)`,
      description: overrides.description ?? sourceProfile.description ?? '',
      allowedAppIds: overrides.allowedAppIds ?? sourceProfile.settings.securitySettings.allowedAppIds,
    });
    const serialized = this.serializeProfile(profile);

    return this.createSuccessResult(
      { success: true, operation: 'cloned', profile: serialized, clonedFrom: sourceProfileId },
      `Desktop app profile cloned successfully.\nCloned from: ${sourceProfile.name} [${sourceProfileId}]\n\n${JSON.stringify(serialized, null, 2)}`
    );
  }
}
