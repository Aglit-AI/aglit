import {
  RuntimeApiEndpoint,
  createRuntimeApiClient,
  type GetWorkspaceReferenceResourcesInput,
  type GetWorkspaceReferenceAssetInput,
  type GetWorkspaceReferenceIconInput,
  type ListWorkspacePackageReferencesInput,
} from './generated/runtime-api-types';
const workspaceRuntimeApiClient = createRuntimeApiClient({ context: 'remote' });

export const buildWorkspacePackageReferencesPath = (
  input: ListWorkspacePackageReferencesInput = {}
): string =>
  workspaceRuntimeApiClient.urlFromInput(
    RuntimeApiEndpoint.LIST_WORKSPACE_PACKAGE_REFERENCES,
    input
  );

export const buildWorkspacePackageReferencesSyncServerPath = (): string =>
  workspaceRuntimeApiClient.pathFromInput(RuntimeApiEndpoint.SYNC_WORKSPACE_PACKAGE_REFERENCES, {});

export const buildWorkspaceReferenceResourcesPath = (
  workspaceId: string,
  input: Omit<GetWorkspaceReferenceResourcesInput, 'workspaceId'> = {}
): string =>
  workspaceRuntimeApiClient.urlFromInput(RuntimeApiEndpoint.GET_WORKSPACE_REFERENCE_RESOURCES, {
    ...input,
    workspaceId,
  });

export const buildWorkspaceReferenceAssetPath = (
  workspaceId: string,
  assetPath: string,
  input: Omit<GetWorkspaceReferenceAssetInput, 'workspaceId' | 'assetPath'> = {}
): string =>
  workspaceRuntimeApiClient.urlFromInput(RuntimeApiEndpoint.GET_WORKSPACE_REFERENCE_ASSET, {
    ...input,
    workspaceId,
    assetPath,
  });

export const buildWorkspaceReferenceIconPath = (
  workspaceId: string,
  input: Omit<GetWorkspaceReferenceIconInput, 'workspaceId'> = {}
): string =>
  workspaceRuntimeApiClient.urlFromInput(RuntimeApiEndpoint.GET_WORKSPACE_REFERENCE_ICON, {
    ...input,
    workspaceId,
  });
