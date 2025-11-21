export const DEFAULT_CONTAINER_PROFILE_IDS = {
  // TODO: Add default container profile IDs
} as const;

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

export const MANAGED_CONTAINER_PROFILES: ReadonlyArray<ManagedContainerProfileDefinition> = [
  // TODO: Add managed container profiles
] as const;

export const MANAGED_CONTAINER_PROFILE_DEFINITIONS = MANAGED_CONTAINER_PROFILES;
