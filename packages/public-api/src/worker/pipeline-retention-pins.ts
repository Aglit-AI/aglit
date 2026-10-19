import type { DurableObjectStorage } from '@cloudflare/workers-types';
import type { PipelineJob } from './pipeline-contract';

type PinGroup = { kind: string; value: string; count: number; sole_id: string };

/** Bound a candidate page's pin reads without adding indexes to heartbeat writes. */
export function readRetentionPins(
  storage: Pick<DurableObjectStorage, 'sql'>,
  candidates: readonly Pick<PipelineJob, 'id' | 'sha'>[]
): Set<string> {
  if (candidates.length > 100) throw new Error('Retention candidate page exceeds its bound');
  const pinned = new Set<string>();
  if (!candidates.length) return pinned;
  const ids = JSON.stringify(candidates.map(job => job.id));
  const shas = JSON.stringify([...new Set(candidates.map(job => job.sha))]);
  // Each branch returns at most one group per candidate value. Count + sole_id
  // preserve the original id != candidate.id rule, including self references.
  const rows = storage.sql.exec<PinGroup>(`
    SELECT 'release' kind,json_extract(data,'$.releaseId') value,COUNT(*) count,MIN(id) sole_id
      FROM jobs WHERE json_extract(data,'$.releaseId') IN (SELECT value FROM json_each(?))
      GROUP BY json_extract(data,'$.releaseId')
    UNION ALL
    SELECT 'baseline' kind,json_extract(data,'$.baselineReleaseId') value,COUNT(*) count,MIN(id) sole_id
      FROM jobs WHERE json_extract(data,'$.baselineReleaseId') IN (SELECT value FROM json_each(?))
      GROUP BY json_extract(data,'$.baselineReleaseId')
    UNION ALL
    SELECT 'active-sha' kind,json_extract(data,'$.sha') value,COUNT(*) count,MIN(id) sole_id
      FROM jobs WHERE json_extract(data,'$.sha') IN (SELECT value FROM json_each(?))
      AND state IN ('queued','dispatching','running','uncertain')
      GROUP BY json_extract(data,'$.sha')
    UNION ALL
    SELECT 'built-sha' kind,json_extract(data,'$.sha') value,COUNT(*) count,MIN(id) sole_id
      FROM jobs WHERE json_extract(data,'$.sha') IN (SELECT value FROM json_each(?))
      AND json_extract(data,'$.build') IS NOT NULL
      GROUP BY json_extract(data,'$.sha')
    UNION ALL
    SELECT 'download-current' kind,jobs.id value,1 count,'' sole_id
      FROM jobs WHERE jobs.id IN (SELECT value FROM json_each(?))
      AND json_extract(jobs.data,'$.resourceId') IN ('customer-download-mac','customer-download-win')
      AND EXISTS (SELECT 1 FROM cd_targets
        WHERE cd_targets.resource_id=json_extract(jobs.data,'$.resourceId')
        AND cd_targets.desired_sha=json_extract(jobs.data,'$.sha'))`, ids, ids, shas, shas, ids);
  const groups = new Map<string, PinGroup>();
  for (const row of rows) groups.set(row.kind + '/' + row.value, row);
  for (const job of candidates) {
    const keys = ['release/' + job.id, 'baseline/' + job.id,
      'active-sha/' + job.sha, 'built-sha/' + job.sha, 'download-current/' + job.id];
    if (keys.some(key => {
      const group = groups.get(key);
      return group && (group.count > 1 || group.sole_id !== job.id);
    })) pinned.add(job.id);
  }
  return pinned;
}
