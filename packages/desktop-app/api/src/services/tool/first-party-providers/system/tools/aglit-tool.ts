import { callLocalSdkIpc } from '@aglit-ai/sdk';
import type { CallToolResult } from '@aglit-ai/types';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { container } from 'tsyringe';
import { FileStorageManager } from '../../../../core/file-storage-manager';
import { resolveWorkspaceScope } from './workspace-scope';
import { validateGeneratedToolInput } from '../../../tool-input-schema-validation';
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
  | 'get_workspace_details'
  | 'get_source_zip_url';

type AglitToolInput = {
  action: AglitAction;
  workspaceId?: string;
  workspaceSlug?: string;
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
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const args = (rawArgs ?? {}) as AglitToolInput;
    const action = args.action;

    if (!action) {
      return this.createErrorResult(
        'action is required. Valid actions: status, list_references, get_resources, get_history, get_diff, list_api_keys, create_api_key, delete_api_key, import_local, clone_repo, register_reference, publish, get_publish_eligibility, get_publish_status, update_resource_selection, refresh_references, sync_server_references, get_workspace_details, get_source_zip_url.'
      );
    }

    try {
      const validation = validateGeneratedToolInput(this.id, rawArgs);
      if (!validation.ok) return this.createErrorResult('Invalid workspace tool input.');
      const scopedActions: AglitAction[] = ['get_resources', 'get_history', 'get_diff', 'list_api_keys', 'create_api_key', 'delete_api_key', 'clone_repo', 'publish', 'get_publish_status', 'update_resource_selection', 'refresh_references', 'get_workspace_details', 'get_source_zip_url'];
      const workspaceId = scopedActions.includes(action)
        ? (await resolveWorkspaceScope(container.resolve(FileStorageManager), {}, context)).workspaceId
        : undefined;
      const response = await this.executeAction(action, { ...args, workspaceId });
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
        return this.requestJson('GET', '/workspaces/status');

      case 'list_references':
        return this.requestJson('GET', '/workspaces');

      case 'get_resources': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for get_resources.');
        }
        return this.requestJson('GET', `/workspaces/${encodeURIComponent(workspaceId)}/resources`);
      }

      case 'get_history': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for get_history.');
        }
        return this.requestJson('GET', `/workspaces/${encodeURIComponent(workspaceId)}/history`);
      }

      case 'get_diff': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for get_diff.');
        }
        return this.requestJson('GET', `/workspaces/${encodeURIComponent(workspaceId)}/diff`);
      }

      case 'list_api_keys': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for list_api_keys.');
        }
        return this.requestJson('GET', `/workspaces/${encodeURIComponent(workspaceId)}/api-keys`);
      }

      case 'create_api_key': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for create_api_key.');
        }
        return this.requestJson(
          'POST',
          `/workspaces/${encodeURIComponent(workspaceId)}/api-keys`,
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
          `/workspaces/${encodeURIComponent(workspaceId)}/api-keys/${encodeURIComponent(keyId)}`
        );
      }

      case 'import_local':
        return this.requestJson(
          'POST',
          '/workspaces/import',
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
          `/workspaces/${encodeURIComponent(workspaceId)}/clone`,
          pickDefined({
            clonePath: trimToUndefined(args.clonePath),
            repositoryUrl: trimToUndefined(args.repositoryUrl),
          })
        );
      }

      case 'register_reference':
        return this.requestJson(
          'POST',
          '/workspaces',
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
          `/workspaces/${encodeURIComponent(workspaceId)}/publish`,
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
        return this.requestJson('GET', '/workspaces/publish-eligibility');

      case 'get_publish_status': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for get_publish_status.');
        }
        return this.requestJson(
          'GET',
          `/workspaces/${encodeURIComponent(workspaceId)}/publish-status`
        );
      }

      case 'update_resource_selection': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for update_resource_selection.');
        }
        return this.requestJson(
          'PUT',
          `/workspaces/${encodeURIComponent(workspaceId)}/resource-selection`,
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
          '/workspaces/refresh',
          pickDefined({
            all: args.all === true,
            workspaceId: trimToUndefined(args.workspaceId),
            applyUpdates: args.applyUpdates,
          })
        );

      case 'sync_server_references':
        return this.requestJson(
          'POST',
          '/workspaces/sync-server',
          pickDefined({
            companyId: trimToUndefined(args.companyId),
            organizationId: trimToUndefined(args.organizationId),
            teamId: trimToUndefined(args.teamId),
          })
        );

      case 'get_workspace_details':
        return this.getWorkspaceDetails(args);

      case 'get_source_zip_url': {
        const workspaceId = trimToUndefined(args.workspaceId);
        if (!workspaceId) {
          throw new Error('workspaceId is required for get_source_zip_url.');
        }
        const path = `/workspaces/${encodeURIComponent(workspaceId)}/source-zip`;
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

  private async getWorkspaceDetails(args: AglitToolInput): Promise<unknown> {
    const workspaceId = trimToUndefined(args.workspaceId);
    const explicitWorkspaceSlug = trimToUndefined(args.workspaceSlug);
    const companyId = trimToUndefined(args.companyId);
    const repoRoot = this.findRepoRoot();
    const referenceDetails = await this.resolveWorkspaceReferenceDetails(workspaceId);
    const workspaceSlug =
      explicitWorkspaceSlug ||
      this.extractWorkspaceSlug(referenceDetails) ||
      this.deriveWorkspaceSlugFromCompanyId(companyId);

    if (!workspaceSlug) {
      throw new Error(
        'Could not resolve workspace slug. Provide workspaceSlug or companyId, or ensure workspaceId matches a tracked reference.'
      );
    }

    const referenceSourceRoot = this.resolveWorkspaceSourceRootFromReference(
      referenceDetails,
      repoRoot
    );
    const sourceRoot =
      referenceSourceRoot ||
      (repoRoot
        ? path.join(
            repoRoot,
            'packages',
            'enterprise-workspace',
            'src',
            'workspaces',
            workspaceSlug
          )
        : undefined);
    const sourceExists = Boolean(sourceRoot && existsSync(sourceRoot));
    const paths = sourceRoot
      ? {
          root: sourceRoot,
          agents: path.join(sourceRoot, 'agents'),
          tasks: path.join(sourceRoot, 'tasks'),
          tools: path.join(sourceRoot, 'tools'),
          profiles: path.join(sourceRoot, 'profiles'),
          conventions: path.join(sourceRoot, 'conventions'),
          widgets: path.join(sourceRoot, 'widgets'),
          manifest: path.join(sourceRoot, 'manifest.ts'),
          index: path.join(sourceRoot, 'index.ts'),
        }
      : undefined;

    return {
      success: true,
      workspaceId,
      workspaceSlug,
      companyId,
      repoRoot,
      sourceExists,
      reference: referenceDetails || undefined,
      paths,
      files:
        paths && sourceExists
          ? {
              agents: this.listDirectoryFiles(paths.agents),
              tasks: this.listDirectoryFiles(paths.tasks),
              tools: this.listDirectoryFiles(paths.tools),
              profiles: this.listDirectoryFiles(paths.profiles),
              conventions: this.listDirectoryFiles(paths.conventions),
              widgets: this.listDirectoryFiles(paths.widgets),
            }
          : undefined,
      guidance: sourceExists
        ? [
            'Workspace source root is the primary code location for workspace-specific agents, tasks, tools, and branding.',
            'Check agents/ for agent prompts and tool lists, tasks/ for task definitions, and tools/ for workspace custom-tool wiring.',
            'Use the reference metadata plus these source paths before searching the broader repo.',
          ]
        : [
            'Workspace source root was not found from the tracked package reference or enterprise workspace fallback path.',
            'Use the returned reference metadata to locate the runtime package or add workspaceSlug/companyId explicitly.',
          ],
    };
  }

  private resolveWorkspaceSourceRootFromReference(
    reference: Record<string, unknown> | null,
    repoRoot?: string
  ): string | undefined {
    if (!reference) {
      return undefined;
    }

    const sourcePath =
      trimToUndefined(reference.sourcePath) ||
      trimToUndefined(reference.packagePath) ||
      trimToUndefined(reference.packageRoot);

    if (!sourcePath) {
      return undefined;
    }

    const candidateRoots = [
      sourcePath,
      repoRoot ? path.join(repoRoot, sourcePath) : undefined,
    ].filter((value): value is string => Boolean(value));

    for (const candidateRoot of candidateRoots) {
      const normalizedRoot = path.resolve(candidateRoot);
      const directSrc = path.join(normalizedRoot, 'src');
      if (existsSync(path.join(directSrc, 'manifest.ts'))) {
        return directSrc;
      }
      if (existsSync(path.join(normalizedRoot, 'manifest.ts'))) {
        return normalizedRoot;
      }
    }

    return undefined;
  }

  private async resolveWorkspaceReferenceDetails(
    workspaceId?: string
  ): Promise<Record<string, unknown> | null> {
    if (!workspaceId) {
      return null;
    }

    const referencesPayload = (await this.requestJson('GET', '/workspaces')) as
      | Record<string, unknown>
      | unknown[];
    const references = Array.isArray(referencesPayload)
      ? referencesPayload
      : Array.isArray((referencesPayload as Record<string, unknown>)?.references)
        ? (((referencesPayload as Record<string, unknown>).references as unknown[]) ?? [])
        : [];

    const matchingReference = references.find(reference => {
      if (!reference || typeof reference !== 'object') {
        return false;
      }
      const record = reference as Record<string, unknown>;
      return (
        trimToUndefined(record.id) === workspaceId ||
        trimToUndefined(record.workspaceId) === workspaceId ||
        trimToUndefined(record.referenceId) === workspaceId
      );
    });

    return matchingReference && typeof matchingReference === 'object'
      ? (matchingReference as Record<string, unknown>)
      : null;
  }

  private extractWorkspaceSlug(reference: Record<string, unknown> | null): string | undefined {
    if (!reference) {
      return undefined;
    }

    const candidates = [
      trimToUndefined(reference.workspaceSlug),
      trimToUndefined(reference.slug),
      trimToUndefined(reference.packageName),
      trimToUndefined(reference.source),
      trimToUndefined(reference.sourcePath),
      trimToUndefined(reference.packagePath),
      trimToUndefined(reference.repositoryUrl),
      trimToUndefined(reference.companyId),
      trimToUndefined(reference.displayName),
    ].filter(Boolean) as string[];

    for (const candidate of candidates) {
      const directWorkspaceMatch =
        candidate.match(/packages\/enterprise-workspace\/src\/workspaces\/([^/]+)/) ||
        candidate.match(/workspaces\/([^/]+)/) ||
        candidate.match(/workspace-([a-z0-9-]+)/i);
      if (directWorkspaceMatch?.[1]) {
        return directWorkspaceMatch[1].toLowerCase();
      }
      const derivedFromDomain = this.deriveWorkspaceSlugFromCompanyId(candidate);
      if (derivedFromDomain) {
        return derivedFromDomain;
      }
    }

    return undefined;
  }

  private deriveWorkspaceSlugFromCompanyId(companyId?: string): string | undefined {
    const normalized = trimToUndefined(companyId)?.toLowerCase();
    if (!normalized) {
      return undefined;
    }

    const stripped = normalized
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .split('/')[0]
      .split(':')[0]
      .split('.')[0]
      ?.replace(/[^a-z0-9-]/g, '-');

    return stripped || undefined;
  }

  private findRepoRoot(): string | undefined {
    let current = process.cwd();

    while (true) {
      const candidate = path.join(current, 'packages', 'enterprise-workspace', 'src', 'workspaces');
      if (existsSync(candidate)) {
        return current;
      }

      const parent = path.dirname(current);
      if (parent === current) {
        return undefined;
      }
      current = parent;
    }
  }

  private listDirectoryFiles(directoryPath: string): string[] {
    if (!existsSync(directoryPath)) {
      return [];
    }

    return readdirSync(directoryPath)
      .filter(name => !name.startsWith('.'))
      .sort()
      .map(name => path.join(directoryPath, name));
  }
}
