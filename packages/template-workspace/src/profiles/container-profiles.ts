import type { TerminalProfile } from '@aglit-ai/types';

// VM-native terminals have no selectable container backend.
export const CONTAINER_PROFILES: TerminalProfile[] = [];
export const TEMPLATE_CONTAINER_PROFILES = CONTAINER_PROFILES;
