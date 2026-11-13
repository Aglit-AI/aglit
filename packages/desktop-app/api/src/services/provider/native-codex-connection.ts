import type { RuntimeApi } from '@aglit-ai/types';

type Connection = RuntimeApi.ModelConnectionSnapshot['connections'][number];

/** Provider labels also describe custom endpoints; only native credentials admit OAuth. */
export function isNativeCodexConnection(connection: Connection | undefined, model?: string | null): boolean {
  return Boolean(connection?.available &&
    !connection.id.startsWith('local:custom:') &&
    !connection.source_connection_id?.startsWith('local:custom:') &&
    connection.models.some(value => value.provider === 'codex' &&
      value.transport === 'provider-credential' && (!model || value.id === model)));
}
