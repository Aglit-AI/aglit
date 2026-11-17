'use strict';

// Canonical approval rows remain in storage_entries. This partial expression index
// is maintained by SQLite in the same transaction as every approval mutation.
const indexSql = `CREATE INDEX IF NOT EXISTS storage_pending_requests_v1
  ON storage_entries(json_extract(value, '$.employeeId'), json_extract(value, '$.sessionId'),
    json_extract(value, '$.requestedAt'), key)
  WHERE namespace = 'tool-approvals' AND deleted = 0 AND json_extract(value, '$.status') = 'pending'`;
const querySql = `SELECT approval.value FROM json_each(?) AS target
  JOIN storage_entries AS approval INDEXED BY storage_pending_requests_v1
    ON json_extract(approval.value, '$.employeeId') = json_extract(target.value, '$.employeeId')
    AND json_extract(approval.value, '$.sessionId') = json_extract(target.value, '$.sessionId')
  WHERE approval.namespace = 'tool-approvals' AND approval.deleted = 0
    AND json_extract(approval.value, '$.status') = 'pending'
  ORDER BY json_extract(approval.value, '$.requestedAt'), approval.key LIMIT 1001`;
exports.install = database => database.exec(indexSql);
exports.querySql = querySql;
exports.query = (database, { targets }) => {
  if (!Array.isArray(targets) || targets.length > 500 || targets.some(target =>
    !target || !/^[A-Za-z0-9_-]+$/.test(target.employeeId) || !/^[A-Za-z0-9_-]+$/.test(target.sessionId)))
    throw Error('Invalid pending request targets');
  const unique = [...new Map(targets.map(target => [JSON.stringify([target.employeeId, target.sessionId]),
    { employeeId: target.employeeId, sessionId: target.sessionId }])).values()];
  const rows = database.prepare(querySql).all(JSON.stringify(unique));
  if (rows.length > 1000) throw Error('Too many pending requests; narrow the chat scope');
  return rows.map(row => row.value);
};
