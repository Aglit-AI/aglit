import type { TypedToolId } from '@aglit-ai/types';

export const shouldUseRootAgentForRemoteUiBootstrap = (toolName: TypedToolId): boolean =>
  toolName === 'p1_photos';
