'use strict';

// Compare two complete R2 archive projections. This module plans changes only;
// it never opens the live store or modifies either archive.
const { createHash } = require('node:crypto');

const fields = [
  'key', 'version', 'size', 'etag', 'uploaded', 'http_metadata',
  'custom_metadata', 'checksums', 'storage_class', 'payload_sha256',
];
const rowValues = row => fields.map(field => row[field]);
const encode = row => JSON.stringify(rowValues(row));
const entries = db => db.prepare(
  `SELECT ${fields.join(', ')} FROM objects ORDER BY key COLLATE BINARY`,
).iterate();

function assertProjection(db, report) {
  if (report?.purpose !== 'r2-source-projection' || report.complete !== true ||
      !Number.isSafeInteger(report.archivedObjects) || report.archivedObjects < 0 ||
      report.sourceObjects !== report.archivedObjects ||
      !/^[a-f0-9]{64}$/.test(report.logicalSha256)) {
    throw Error('complete_r2_projection_required');
  }
  const hash = createHash('sha256');
  let count = 0;
  for (const row of entries(db)) {
    hash.update(encode(row) + '\n');
    count++;
  }
  if (count !== report.archivedObjects || hash.digest('hex') !== report.logicalSha256) {
    throw Error('r2_projection_integrity_failed');
  }
}

// Call with immutable archive snapshots. Compare in SQLite's binary UTF-8
// order; JavaScript's UTF-16 order disagrees for some valid object keys.
function* planR2Delta(before, beforeReport, after, afterReport) {
  if (!beforeReport?.binding || !beforeReport?.bucket ||
      beforeReport.binding !== afterReport?.binding || beforeReport.bucket !== afterReport?.bucket) {
    throw Error('r2_projection_binding_mismatch');
  }
  const base = beforeReport.thin ? beforeReport.baseLogicalSha256 : beforeReport.logicalSha256;
  if ((beforeReport.thin && !/^[a-f0-9]{64}$/.test(base)) ||
      (afterReport.thin && afterReport.baseLogicalSha256 !== base)) {
    throw Error('r2_projection_base_mismatch');
  }
  // Validate both full projections before returning any operation to a caller.
  assertProjection(before, beforeReport);
  assertProjection(after, afterReport);
  const oldRows = entries(before);
  const newRows = entries(after);
  try {
    let old = oldRows.next(), current = newRows.next();
    while (!old.done || !current.done) {
      const order = old.done ? 1 : current.done ? -1 :
        Buffer.compare(Buffer.from(old.value.key), Buffer.from(current.value.key));
      if (order < 0) {
        yield { kind: 'delete', key: old.value.key, before: old.value };
        old = oldRows.next();
      } else if (order > 0) {
        yield { kind: 'put', key: current.value.key, before: null, after: current.value };
        current = newRows.next();
      } else {
        if (encode(old.value) !== encode(current.value)) {
          yield { kind: 'put', key: current.value.key, before: old.value, after: current.value };
        }
        old = oldRows.next();
        current = newRows.next();
      }
    }
  } finally {
    oldRows.return();
    newRows.return();
  }
}

module.exports = { planR2Delta };
