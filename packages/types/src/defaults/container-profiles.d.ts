export declare const DEFAULT_CONTAINER_PROFILE_IDS: {};
export type DefaultContainerProfileId =
  (typeof DEFAULT_CONTAINER_PROFILE_IDS)[keyof typeof DEFAULT_CONTAINER_PROFILE_IDS];
export interface ContainerProfileMetadataDefinition {
  managed?: boolean;
  slug?: string;
  categories?: string[];
}
export interface ContainerProfileSettingsDefinition {
  metadata?: ContainerProfileMetadataDefinition;
  [key: string]: unknown;
}
export interface ManagedContainerProfileDefinition {
  id: DefaultContainerProfileId;
  slug: string;
  name: string;
  description: string;
  version: number;
  settings: ContainerProfileSettingsDefinition;
}
export declare const MANAGED_CONTAINER_PROFILES: ReadonlyArray<ManagedContainerProfileDefinition>;
export declare const MANAGED_CONTAINER_PROFILE_DEFINITIONS: readonly ManagedContainerProfileDefinition[];
