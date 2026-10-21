import type { DurableObjectStorage } from '@cloudflare/workers-types';
import type { components } from '@aglit-ai/types/generated/public-api-types';

type Schemas = components['schemas'];
const packages = ['@aglit-ai/public-api', '@aglit-ai/web-app', '@aglit-ai/model-proxy-service', '@aglit-ai/mobile-app', '@aglit-ai/desktop-app', '@aglit-ai/host-app'];
export function pipelineArchiveScope(packageName: unknown): asserts packageName is Schemas['PipelineArchivedHistory']['packageName'] {
  if (typeof packageName !== 'string' || !packages.includes(packageName)) throw Error('Invalid archive scope');
}
function archiveCursor(value: unknown): {createdAt: number; rowId: number} | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !value.length || value.length > 2048 || !/^[A-Za-z0-9+/=]+$/.test(value)) throw Error('Invalid archive cursor');
  const cursor = JSON.parse(atob(value));
  if (!cursor || Array.isArray(cursor) || Object.keys(cursor).length !== 2 || !Object.hasOwn(cursor, 'rowId') || !Object.hasOwn(cursor, 'createdAt') || !Number.isSafeInteger(cursor.createdAt) || cursor.createdAt < 0 || !Number.isSafeInteger(cursor.rowId) || cursor.rowId < 1 || btoa(JSON.stringify(cursor)) !== value) throw Error('Invalid archive cursor');
  return cursor;
}
export function validatePipelineArchiveCursor(value: unknown) { archiveCursor(value); }
function savedPackage(job: Schemas['PipelineJob'], parent: Schemas['PipelineJob'] | null): string | null {
  const flow = job.flowId ?? parent?.flowId;
  if (flow) return ({'public-api': '@aglit-ai/public-api', web: '@aglit-ai/web-app', 'model-proxy': '@aglit-ai/model-proxy-service', mobile: '@aglit-ai/mobile-app'} as Record<string, string>)[flow] ?? null;
  const target = job.deploymentTarget ?? parent?.deploymentTarget ?? 'guest-desktop';
  return target === 'host-controller' ? '@aglit-ai/host-app' : target === 'guest-desktop' ? '@aglit-ai/desktop-app' : null;
}
/** Bounded existing jobs_created index page; filtering never scans beyond these 100 saved rows. */
export function readPipelineArchive(storage: Pick<DurableObjectStorage, 'sql'>, packageName: string, cursorValue?: string): Schemas['PipelineArchivedHistory'] {
  pipelineArchiveScope(packageName);
  const cursor = archiveCursor(cursorValue);
  const select = `SELECT child.id,child.rowid AS row_id,child.created_at,child.data,parent.data AS parent_data
    FROM jobs child INDEXED BY jobs_created
    LEFT JOIN jobs parent ON parent.id=COALESCE(json_extract(child.data,'$.workflowForDeploy'),json_extract(child.data,'$.postDeployForJobId'))`;
  type Row = {id: string; row_id: number; created_at: number; data: string; parent_data: string | null};
  // Separate equality/range seeks keep even a large equal-time group bounded.
  const rows = cursor
    ? [...storage.sql.exec<Row>(select + ' WHERE child.created_at = ? AND child.rowid > ? ORDER BY child.created_at DESC,child.rowid ASC LIMIT 100', cursor.createdAt, cursor.rowId)]
    : [...storage.sql.exec<Row>(select + ' ORDER BY child.created_at DESC,child.rowid ASC LIMIT 100')];
  if (cursor && rows.length < 100) rows.push(...storage.sql.exec<Row>(select + ' WHERE child.created_at < ? ORDER BY child.created_at DESC,child.rowid ASC LIMIT ?', cursor.createdAt, 100 - rows.length));
  const status: Record<string, Schemas['PipelineRunStatus']> = {queued: 'queued', running: 'running', dispatching: 'running', succeeded: 'succeeded', failed: 'blocked', uncertain: 'unknown', cancelled: 'cancelled', superseded: 'superseded'};
  const items: Schemas['PipelineArchivedHistory']['items'] = [];
  for (const row of rows) {
    try {
      const job = JSON.parse(row.data) as Schemas['PipelineJob'], parent = row.parent_data === null ? null : JSON.parse(row.parent_data) as Schemas['PipelineJob'];
      if (job.id !== row.id || savedPackage(job, parent) !== packageName || !/^[A-Za-z0-9._-]{1,128}$/.test(job.id) || typeof job.action !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(job.action) || !Number.isSafeInteger(job.createdAt) || !Number.isSafeInteger(job.updatedAt)) continue;
      items.push({id: job.id, name: job.action, status: status[job.state] ?? 'unknown', sourceCommit: typeof job.sha === 'string' && /^[a-f0-9]{40}$/.test(job.sha) ? job.sha : null,
        createdAt: new Date(job.createdAt).toISOString(), updatedAt: new Date(job.updatedAt).toISOString(), logsAvailable: false});
    } catch { /* Corrupt legacy rows do not invent an execution. */ }
  }
  const last = rows.at(-1);
  return {packageName, readAt: new Date().toISOString(), items,
    nextCursor: rows.length === 100 && last ? btoa(JSON.stringify({createdAt: last.created_at, rowId: last.row_id})) : null};
}
