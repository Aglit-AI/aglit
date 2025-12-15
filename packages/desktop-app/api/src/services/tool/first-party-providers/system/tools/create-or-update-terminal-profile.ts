import { CallToolResult, ExtendedJSONSchema } from '@aglit-ai/types';
import containerProfileSchema from '@aglit-ai/types/schema/container-profile-config.schema.json';
import {
  CreateTerminalProfileRequest as CreateContainerProfileRequest,
  TerminalSecuritySettings as ContainerSecuritySettings,
  UpdateTerminalProfileRequest as UpdateContainerProfileRequest,
} from '../../../../profile/terminal-profile-service';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTerminalProfileBuilderTool } from '../base-terminal-profile-builder-tool';

/**
 * Deep merge utility that:
 * - Merges objects recursively
 * - Uses null to explicitly remove/unset fields
 * - Overrides only the deepest level (leaf values)
 * - Arrays are replaced, not merged
 */
function deepMergeWithNull<T extends Record<string, any>>(
  base: T,
  updates: Record<string, any>
): T {
  const result = { ...base };

  for (const [key, value] of Object.entries(updates)) {
    if (value === null) {
      delete (result as any)[key];
    } else if (
      value !== undefined &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      value !== null &&
      typeof (result as any)[key] === 'object' &&
      !Array.isArray((result as any)[key]) &&
      (result as any)[key] !== null
    ) {
      (result as any)[key] = deepMergeWithNull((result as any)[key], value);
    } else if (value !== undefined) {
      (result as any)[key] = value;
    }
  }

  return result;
}

/**
 * Unified tool for creating or updating terminal profiles.
 *
 * - If `profileId` is provided and the profile exists, updates it
 * - If `profileId` is not provided, creates a new profile
 * - If `cloneFrom` is provided, clones from that profile and applies overrides
 * - Uses deep merge: nested objects are merged recursively, null removes fields
 */
export class CreateOrUpdateTerminalProfileTool extends BaseTerminalProfileBuilderTool {
  get id(): string {
    return 'p1_system_create_or_update_terminal_profile';
  }

  get name(): string {
    return 'p1_system_create_or_update_terminal_profile';
  }

  get description(): string {
    return 'Create a new terminal sandbox profile or update an existing one. If profileId is provided and exists, updates that profile. If cloneFrom is provided, creates a new profile based on the source profile. Uses deep merge: nested objects are merged recursively, null removes fields.';
  }

  get shortDescription(): string {
    return 'Create or update terminal profile';
  }

  get categories(): string[] {
    return ['Profiles', 'Terminal'];
  }

  get providerId(): string {
    return 'container-builder';
  }

  get autoExecute(): boolean {
    return false;
  }

  get inputSchema() {
    const schema = JSON.parse(JSON.stringify(containerProfileSchema)) as ExtendedJSONSchema;
    (schema.properties as Record<string, any>).cloneFrom = {
      type: 'string',
      description: 'ID of a terminal profile to clone from. The new profile will inherit settings from this profile with your overrides applied.',
    };
    schema.required = [];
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
          description: 'Terminal profile serialized with ISO timestamps',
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
      return this.createErrorResult(`Failed to create/update terminal profile: ${message}`);
    }
  }

  private async createProfile(config: Record<string, any>): Promise<CallToolResult> {
    const { name, description, securitySettings, settings } = config;

    if (!name || typeof name !== 'string' || !name.trim()) {
      return this.createErrorResult('name is required to create a terminal profile.');
    }

    const service = this.ensureService();
    const payload: CreateContainerProfileRequest = {
      name: name.trim(),
      description: description?.trim() || '',
      settings: {},
    };

    if (settings && typeof settings === 'object') {
      payload.settings = { ...settings };
    }

    if (securitySettings && typeof securitySettings === 'object') {
      payload.settings = {
        ...(payload.settings || {}),
        securitySettings: {
          ...(payload.settings?.securitySettings || {}),
          ...securitySettings,
        },
      };
    }

    const profile = await service.createProfile(payload);
    const serialized = this.serializeProfile(profile);

    return this.createSuccessResult(
      { success: true, operation: 'created', profile: serialized },
      `Terminal profile created successfully.\n\n${JSON.stringify(serialized, null, 2)}`
    );
  }

  private async updateProfile(profileId: string, updates: Record<string, any>): Promise<CallToolResult> {
    const { name, description, securitySettings, settings } = updates;

    if (
      name === undefined &&
      description === undefined &&
      securitySettings === undefined &&
      settings === undefined
    ) {
      return this.createErrorResult(
        'Provide at least one field (name, description, securitySettings, or settings) to update.'
      );
    }

    this.logExecution('Updating terminal profile', {
      profileId,
      hasSecuritySettings: Boolean(securitySettings),
    });

    const service = this.ensureService();
    const updatePayload: UpdateContainerProfileRequest = {};

    if (name !== undefined) {
      updatePayload.name = name;
    }

    if (description !== undefined) {
      updatePayload.description = description;
    }

    const mergedSettings: Record<string, any> = {};

    if (settings && typeof settings === 'object') {
      Object.assign(mergedSettings, settings);
    }

    if (securitySettings && typeof securitySettings === 'object') {
      mergedSettings.securitySettings = deepMergeWithNull(
        mergedSettings.securitySettings || {},
        securitySettings
      );
    }

    if (Object.keys(mergedSettings).length > 0) {
      updatePayload.settings = mergedSettings;
    }

    const updatedProfile = await service.updateProfile(profileId, updatePayload);
    const serialized = this.serializeProfile(updatedProfile);

    return this.createSuccessResult(
      { success: true, operation: 'updated', profile: serialized },
      `Terminal profile updated successfully.\n\n${JSON.stringify(serialized, null, 2)}`
    );
  }

  private async cloneProfile(sourceProfileId: string, overrides: Record<string, any>): Promise<CallToolResult> {
    const service = this.ensureService();
    const sourceProfile = await service.getProfile(sourceProfileId);

    if (!sourceProfile) {
      return this.createErrorResult(`Source terminal profile not found: ${sourceProfileId}`);
    }

    // Deep merge source with overrides
    const mergedConfig = deepMergeWithNull(
      {
        name: sourceProfile.name,
        description: sourceProfile.description,
        settings: sourceProfile.settings,
      },
      {
        ...overrides,
        name: overrides.name ?? `${sourceProfile.name} (Copy)`,
      }
    );

    const payload: CreateContainerProfileRequest = {
      name: mergedConfig.name,
      description: mergedConfig.description || '',
      settings: mergedConfig.settings || {},
    };

    const profile = await service.createProfile(payload);
    const serialized = this.serializeProfile(profile);

    return this.createSuccessResult(
      { success: true, operation: 'cloned', profile: serialized, clonedFrom: sourceProfileId },
      `Terminal profile cloned successfully.\nCloned from: ${sourceProfile.name} [${sourceProfileId}]\n\n${JSON.stringify(serialized, null, 2)}`
    );
  }
}
