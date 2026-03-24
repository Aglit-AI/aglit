import { callLocalSdkIpc } from '@aglit-ai/sdk';
import type { CallToolResult } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';

type AglitAction =
  | 'status'
  | 'list_references'
  | 'get_resources'
  | 'get_history'
  | 'get_diff'
  | 'list_api_keys'
  | 'create_api_key'
  | 'delete_api_key'
  | 'import_local'
  | 'clone_repo'
  | 'register_reference'
  | 'publish'
  | 'get_publish_eligibility'
  | 'get_publish_status'
  | 'update_resource_selection'
  | 'refresh_references'
  | 'sync_server_references'
  | 'get_source_zip_url';

type AglitToolInput = {
  action: AglitAction;
  workspaceId?: string;
  keyId?: string;
  name?: string;
  packagePath?: string;
  sourceType?: 'local_path' | 'zip_url' | 'package';
  source?: string;
  clonePath?: string;
  repositoryUrl?: string;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  updatePreference?: 'manual' | 'latest';
  displayName?: string;
  version?: string;
  slug?: string;
  applyUpdates?: boolean;
  all?: boolean;
  resourceSelection?: Record<string, string[]>;
};

const trimToUndefined = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
};

const pickDefined = <T extends Record<string, unknown>>(value: T): Record<string, unknown> => {
  const output: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (field !== undefined) {
      output[key] = field;
    }
  }
  return output;
};

export class AglitTool extends BaseTool {
  get id(): string {
    return 'p1_workspaces';
  }

  get name(): string {
    return 'p1_workspaces';
  }

  get categories(): string[] {
    return ['Builder'];
  }

  async execute(
    rawArgs: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const args = (rawArgs ?? {}) as AglitToolInput;
    const action = args.action;

    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: status, list_references, get_resources, get_history, get_diff, list_api_keys, create_api_key, delete_api_key, import_local, clone_repo, register_reference, publish, get_publish_eligibility, get_publish_status, update_resource_selection, refresh_references, sync_server_references, get_source_zip_url.'
      );
    }

    try {
      const response = await this.executeAction(action, args);
      return this.createSuccessResult(
        {
          action,
          ...(response && typeof response === 'object' ? response : { result: response }),
        },
        'system',
        `Aglit action "${action}" completed.`
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Aglit action "${action}" failed: ${message}`, {
        windowId: 'system',
      });
    }
  }

  private async executeAction(action: AglitAction, args: AglitToolInput): Promise<unknown> {
    switch (action) {
      case 'status':
        return this.requestJson('GET', '/system/package-resources/status');

      case 'list_references':
        return this.requestJson('GET', '/system/package-resources/references');

      case 'get_resources': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for get_resources.');
        }
        return this.requestJson(
          'GET',
          `/system/package-resources/references/${encodeURIComponent(workspaceId)}/resources`
        );
      }

      case 'get_history': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for get_history.');
        }
        return this.requestJson(
          'GET',
          `/system/package-resources/references/${encodeURIComponent(workspaceId)}/history`
        );
      }

      case 'get_diff': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for get_diff.');
        }
        return this.requestJson(
          'GET',
          `/system/package-resources/references/${encodeURIComponent(workspaceId)}/diff`
        );
      }

      case 'list_api_keys': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for list_api_keys.');
        }
        return this.requestJson(
          'GET',
          `/system/package-resources/references/${encodeURIComponent(workspaceId)}/api-keys`
        );
      }

      case 'create_api_key': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for create_api_key.');
        }
        return this.requestJson(
          'POST',
          `/system/package-resources/references/${encodeURIComponent(workspaceId)}/api-keys`,
          pickDefined({
            name: trimToUndefined(args.name),
          })
        );
      }

      case 'delete_api_key': {
        const workspaceId = trimToUndefined(args.workspaceId);
        const keyId = trimToUndefined(args.keyId);
        if (!workspaceId || !keyId) {
          throw new Error('workspaceId and keyId are required for delete_api_key.');
        }
        return this.requestJson(
          'DELETE',
          `/system/package-resources/references/${encodeURIComponent(workspaceId)}/api-keys/${encodeURIComponent(keyId)}`
        );
      }

      case 'import_local':
        return this.requestJson(
          'POST',
          '/system/package-resources/import',
          pickDefined({
            packagePath: trimToUndefined(args.packagePath),
            updatePreference: args.updatePreference,
            scopeType: args.scopeType,
            scopeId: trimToUndefined(args.scopeId),
            companyId: trimToUndefined(args.companyId),
            organizationId: trimToUndefined(args.organizationId),
            teamId: trimToUndefined(args.teamId),
            companyName: trimToUndefined(args.companyName),
            organizationName: trimToUndefined(args.organizationName),
            teamName: trimToUndefined(args.teamName),
            companyLogoUrl: trimToUndefined(args.companyLogoUrl),
          })
        );

      case 'clone_repo': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for clone_repo.');
        }
        return this.requestJson(
          'POST',
          `/system/package-resources/references/${encodeURIComponent(workspaceId)}/clone`,
          pickDefined({
            clonePath: trimToUndefined(args.clonePath),
            repositoryUrl: trimToUndefined(args.repositoryUrl),
          })
        );
      }

      case 'register_reference':
        return this.requestJson(
          'POST',
          '/system/package-resources/references',
          pickDefined({
            sourceType: args.sourceType,
            source: trimToUndefined(args.source),
            packagePath: trimToUndefined(args.packagePath),
            updatePreference: args.updatePreference,
            scopeType: args.scopeType,
            scopeId: trimToUndefined(args.scopeId),
            companyId: trimToUndefined(args.companyId),
            organizationId: trimToUndefined(args.organizationId),
            teamId: trimToUndefined(args.teamId),
            companyName: trimToUndefined(args.companyName),
            organizationName: trimToUndefined(args.organizationName),
            teamName: trimToUndefined(args.teamName),
            companyLogoUrl: trimToUndefined(args.companyLogoUrl),
            displayName: trimToUndefined(args.displayName),
            version: trimToUndefined(args.version),
            slug: trimToUndefined(args.slug),
          })
        );

      case 'publish': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for publish.');
        }
        return this.requestJson(
          'POST',
          `/system/package-resources/references/${encodeURIComponent(workspaceId)}/publish`,
          pickDefined({
            scopeType: args.scopeType,
            scopeId: trimToUndefined(args.scopeId),
            companyId: trimToUndefined(args.companyId),
            organizationId: trimToUndefined(args.organizationId),
            teamId: trimToUndefined(args.teamId),
            companyName: trimToUndefined(args.companyName),
            organizationName: trimToUndefined(args.organizationName),
            teamName: trimToUndefined(args.teamName),
            companyLogoUrl: trimToUndefined(args.companyLogoUrl),
            sourceType: args.sourceType,
            source: trimToUndefined(args.source),
            displayName: trimToUndefined(args.displayName),
            version: trimToUndefined(args.version),
            slug: trimToUndefined(args.slug),
          })
        );
      }

      case 'get_publish_eligibility':
        return this.requestJson('GET', '/system/package-resources/references/publish-eligibility');

      case 'get_publish_status': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for get_publish_status.');
        }
        return this.requestJson(
          'GET',
          `/system/package-resources/references/${encodeURIComponent(workspaceId)}/publish-status`
        );
      }

      case 'update_resource_selection': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for update_resource_selection.');
        }
        return this.requestJson(
          'PUT',
          `/system/package-resources/references/${encodeURIComponent(workspaceId)}/resource-selection`,
          {
            resourceSelection:
              args.resourceSelection && typeof args.resourceSelection === 'object'
                ? args.resourceSelection
                : {},
          }
        );
      }

      case 'refresh_references':
        return this.requestJson(
          'POST',
          '/system/package-resources/references/refresh',
          pickDefined({
            all: args.all === true,
            workspaceId: trimToUndefined(args.workspaceId),
            applyUpdates: args.applyUpdates,
          })
        );

      case 'sync_server_references':
        return this.requestJson(
          'POST',
          '/system/package-resources/references/sync-server',
          pickDefined({
            companyId: trimToUndefined(args.companyId),
            organizationId: trimToUndefined(args.organizationId),
            teamId: trimToUndefined(args.teamId),
          })
        );

      case 'get_source_zip_url': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for get_source_zip_url.');
        }
        const path = `/system/package-resources/references/${encodeURIComponent(workspaceId)}/source-zip`;
        return {
          success: true,
          workspaceId,
          sourceZipUrl: path,
        };
      }

      default:
        throw new Error(`Unsupported action: ${action}`);
    }
  }

  private async requestJson(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: Record<string, unknown>
  ): Promise<unknown> {
    const payload = await callLocalSdkIpc({
      method,
      path,
      body: method === 'GET' || method === 'DELETE' ? undefined : body,
      headers:
        method === 'GET' || method === 'DELETE'
          ? undefined
          : {
              'content-type': 'application/json',
            },
    });

    if (payload && typeof payload === 'object' && (payload as any).success === false) {
      const message =
        (payload as any).error || (payload as any).message || 'Internal Aglit API request failed.';
      throw new Error(String(message));
    }

    return payload;
  }
}
