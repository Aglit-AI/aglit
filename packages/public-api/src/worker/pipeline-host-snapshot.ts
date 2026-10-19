import type { DurableObjectStorage } from '@cloudflare/workers-types';

/** Bounded display projection. Admission continues to read authoritative jobs. */
export function readHostSnapshotJobs(storage: Pick<DurableObjectStorage, 'sql'>, deviceIds: readonly string[]): { data: string }[] {
  const devices = [...new Set(deviceIds)];
  if (!devices.length) return [];
  const placeholders = devices.map(() => '?').join(',');
  const rows: { data: string }[] = [];
  const latest = new Set<string>(), successful = new Set<string>();
  // Retain indexed early exit when every device has a recent build, while a
  // device without any build no longer causes a separate historical rescan.
  for (const row of storage.sql.exec<{ data: string; state: string; device_id: string }>(`
    SELECT jobs.data,jobs.state,device.value AS device_id
    FROM jobs INDEXED BY jobs_host_action_created
    CROSS JOIN json_each(jobs.data,'$.deviceIds') AS device
    WHERE json_extract(jobs.data,'$.deploymentTarget')='host-controller'
      AND json_extract(jobs.data,'$.action')='build'
      AND device.value IN (${placeholders}) ORDER BY jobs.created_at DESC`, ...devices)) {
    if (!latest.has(row.device_id)) { latest.add(row.device_id); rows.push({ data: row.data }); }
    if (row.state === 'succeeded' && !successful.has(row.device_id)) {
      successful.add(row.device_id); rows.push({ data: row.data });
    }
    if (latest.size === devices.length && successful.size === devices.length) break;
  }
  const receipt = `'$.hostControllerReceipts."' || device.value || '"'`;
  const filters = [
    { where: "json_extract(jobs.data,'$.action') IN ('canary','promote')" },
    { where: "json_extract(jobs.data,'$.action') IN ('canary','promote') AND jobs.state!='cancelled'" },
    { where: `json_extract(jobs.data,'$.action') IN ('canary','promote') AND jobs.state='succeeded' AND json_type(jobs.data,${receipt})='object'`,
      order: `json_extract(jobs.data,${receipt} || '.checkedAt') DESC, ` },
  ];
  // Each category scans relevant host history once for the whole fleet, rather
  // than rescanning it for every device (including devices with no host job).
  // SQL retains its original timestamp/null ordering; at most five rows per
  // configured device leave these queries, regardless of historical job count.
  return [...rows, ...filters.flatMap(filter => [...storage.sql.exec<{ data: string }>(`
    SELECT data FROM (
      SELECT jobs.data, ROW_NUMBER() OVER (
        PARTITION BY device.value ORDER BY ${filter.order ?? ''}jobs.created_at DESC
      ) AS position
      FROM jobs INDEXED BY jobs_host_action_created
      CROSS JOIN json_each(jobs.data,'$.deviceIds') AS device
      WHERE json_extract(jobs.data,'$.deploymentTarget')='host-controller'
        AND ${filter.where} AND device.value IN (${placeholders})
    ) WHERE position=1`, ...devices)])];
}
