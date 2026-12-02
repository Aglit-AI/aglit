'use strict';

const os = require('node:os');
const path = require('node:path');
const operationsDbPath = path.join(os.homedir(), '.aglit-ai', 'operations-health', 'metrics.sqlite');

// Self-contained so the Desktop API can run it in a worker, while the sampler runs it directly.
function runOperationsDb(filename, command, payload) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(filename, { readOnly: command === 'read' });
  try {
    db.exec('PRAGMA busy_timeout=1000');
    if (command === 'initialize') {
      const metricIndex = 'CREATE INDEX IF NOT EXISTS measurements_metric_time ' +
        'ON measurements(category, environment, operation, variant, observed_at)';
      const failureIndex = "CREATE INDEX IF NOT EXISTS measurements_failure_time " +
        "ON measurements(observed_at DESC) WHERE outcome <> 'healthy'";
      if (db.prepare('PRAGMA user_version').get().user_version === 1) {
        // The index is additive, so older collectors can keep writing during rollout.
        const indexes = db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema " +
          "WHERE name IN ('measurements_metric_time', 'measurements_failure_time')").get();
        if (indexes.n < 2) db.exec(metricIndex + ';' + failureIndex);
        return;
      }
      db.exec([
        'PRAGMA journal_mode=WAL;',
        'BEGIN IMMEDIATE;',
        'CREATE TABLE IF NOT EXISTS measurements (id TEXT PRIMARY KEY, observed_at INTEGER NOT NULL,',
        'category TEXT NOT NULL, environment TEXT NOT NULL, operation TEXT NOT NULL,',
        'outcome TEXT NOT NULL, duration_ms INTEGER NOT NULL, status INTEGER, variant TEXT NOT NULL DEFAULT \'\');',
        'CREATE INDEX IF NOT EXISTS measurements_time ON measurements(observed_at);',
        metricIndex + ';',
        failureIndex + ';',
        'CREATE TABLE IF NOT EXISTS host_snapshots (host TEXT NOT NULL, observed_at INTEGER NOT NULL,',
        'load_1m REAL, free_memory_bytes INTEGER, total_memory_bytes INTEGER, free_disk_bytes INTEGER,',
        'total_disk_bytes INTEGER, memory_free_percent REAL, swap_used_bytes INTEGER, api_rss_bytes INTEGER,',
        'PRIMARY KEY(host, observed_at));',
        'CREATE INDEX IF NOT EXISTS host_snapshots_time ON host_snapshots(observed_at);',
        'PRAGMA user_version=1;',
        'COMMIT;',
      ].join(' '));
      return;
    }
    if (command === 'write') {
      db.exec('BEGIN IMMEDIATE');
      try {
        const insert = db.prepare('INSERT OR IGNORE INTO measurements VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
        for (const row of payload.events ?? []) {
          insert.run(row.id, row.at, row.category, row.environment, row.operation,
            row.outcome, row.duration_ms, row.status ?? null, row.variant ?? '');
        }
        const snapshot = db.prepare('INSERT OR IGNORE INTO host_snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        for (const row of payload.hosts ?? []) {
          snapshot.run(row.host, row.at, row.load_1m ?? null, row.free_memory_bytes ?? null, row.total_memory_bytes ?? null,
            row.free_disk_bytes ?? null, row.total_disk_bytes ?? null, row.memory_free_percent ?? null,
            row.swap_used_bytes ?? null, row.api_rss_bytes ?? null);
        }
        if (payload.pruneBefore) {
          db.prepare('DELETE FROM measurements WHERE observed_at < ?').run(payload.pruneBefore);
          db.prepare('DELETE FROM host_snapshots WHERE observed_at < ?').run(payload.pruneBefore);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return;
    }
    const now = Date.now();
    const since = now - 86_400_000;
    const withoutNulls = row => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null));
    const metric = payload?.metric;
    if (metric) {
      const series = db.prepare([
        'WITH points AS (SELECT observed_at / 3600000 * 3600000 AS bucket_start, outcome, duration_ms',
        'FROM measurements WHERE category = ? AND environment = ? AND operation = ? AND variant = ?',
        'AND observed_at > ? AND observed_at <= ?),',
        'ranked AS (SELECT *, COUNT(CASE WHEN outcome = \'healthy\' THEN 1 END) OVER (PARTITION BY bucket_start) AS n,',
        'ROW_NUMBER() OVER (PARTITION BY bucket_start, outcome = \'healthy\' ORDER BY duration_ms) AS rank FROM points)',
        'SELECT bucket_start, COUNT(*) AS samples, SUM(outcome <> \'healthy\') AS errors,',
        'MAX(CASE WHEN outcome = \'healthy\' AND rank = (99 * n + 99) / 100 THEN duration_ms END) AS p99_ms',
        'FROM ranked GROUP BY bucket_start ORDER BY bucket_start',
      ].join(' ')).all(metric.category, metric.environment, metric.operation, metric.variant, since, now);
      return { observed_at: now, services: [], hosts: [], series: series.map(withoutNulls) };
    }
    const rows = db.prepare([
      'WITH recent AS (SELECT * FROM measurements WHERE observed_at > ? AND observed_at <= ?),',
      'measured AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY category, environment, operation, variant ORDER BY observed_at DESC, id) AS latest FROM recent),',
      'successes AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY category, environment, operation, variant ORDER BY duration_ms) AS rank,',
      'COUNT(*) OVER (PARTITION BY category, environment, operation, variant) AS n FROM recent WHERE outcome = \'healthy\'),',
      'tails AS MATERIALIZED (SELECT category, environment, operation, variant, duration_ms FROM successes WHERE rank = (99 * n + 99) / 100),',
      'totals AS (SELECT category, environment, operation, variant, COUNT(*) AS samples, SUM(outcome <> \'healthy\') AS errors,',
      'SUM(outcome = \'timeout\') AS timeouts, MAX(observed_at) AS last_at, MAX(CASE WHEN latest = 1 THEN outcome END) AS outcome,',
      'MAX(CASE WHEN latest = 1 THEN status END) AS status, MAX(CASE WHEN outcome <> \'healthy\' THEN observed_at END) AS last_error_at',
      'FROM measured GROUP BY category, environment, operation, variant)',
      'SELECT totals.*, tails.duration_ms AS p99_ms FROM totals LEFT JOIN tails USING (category, environment, operation, variant)',
      'ORDER BY category, CASE WHEN category = \'tool\' THEN samples END DESC, environment, operation, variant LIMIT 200',
    ].join(' ')).all(since, now);
    const hosts = db.prepare([
      'SELECT host, observed_at, load_1m, free_memory_bytes, total_memory_bytes, free_disk_bytes, total_disk_bytes,',
      'memory_free_percent, swap_used_bytes, api_rss_bytes FROM (',
      'SELECT *, ROW_NUMBER() OVER (PARTITION BY host, CAST((observed_at - ?) / 3600000 AS INTEGER) ORDER BY observed_at DESC) AS latest',
      'FROM host_snapshots WHERE observed_at > ? AND observed_at <= ?)',
      'WHERE latest = 1 ORDER BY observed_at DESC LIMIT 100',
    ].join(' ')).all(since, since, now);
    const failures = db.prepare([
      'SELECT category, environment, operation, variant, MAX(observed_at) AS observed_at, outcome, status,',
      'COUNT(*) AS occurrences FROM measurements',
      "WHERE outcome <> 'healthy' AND observed_at > ? AND observed_at <= ?",
      'GROUP BY category, environment, operation, variant, outcome, status',
      'ORDER BY observed_at DESC, category, environment, operation, variant, outcome, status LIMIT 40',
    ].join(' ')).all(since, now);
    return { observed_at: now, services: rows.map(withoutNulls), hosts: hosts.map(withoutNulls), failures: failures.map(withoutNulls) };
  } finally {
    db.close();
  }
}

module.exports = { operationsDbPath, runOperationsDb };
