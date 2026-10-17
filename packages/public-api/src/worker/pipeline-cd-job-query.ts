import type { SqlStorage } from '@cloudflare/workers-types';

/** Read the original CD request and all its retries through the unique request index. */
export function latestCdJob(sql: SqlStorage, requestId: string): { data: string } | undefined {
  // '-' sorts immediately before '.': these bounds cover exactly the retry
  // prefix, including an empty suffix, without scanning unrelated job history.
  return sql.exec<{ data: string }>(
    'SELECT data FROM jobs WHERE request_id=? OR (request_id>=? AND request_id<?) ORDER BY created_at DESC LIMIT 1',
    requestId, requestId + '-retry-', requestId + '-retry.'
  ).toArray()[0];
}
