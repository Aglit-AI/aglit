'use strict';
const fs = require('node:fs');
const path = require('node:path');

module.exports = function createTaskCapacityReader(database, { readOnly = false, runSqliteStartup, selectMigration, databasePath }) {
  // Exact task aliases are indexed once; capacity never hydrates the task catalogue.
  // Built-in SQL only: older overlapping workers must still be able to update these indexes.
  const capacityWhitespace = String.fromCharCode(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279);
  const capacityJson = field => `CASE WHEN json_type(CASE WHEN json_valid(value) THEN value ELSE '{}' END, '${field}')='text'
    THEN trim(json_extract(CASE WHEN json_valid(value) THEN value ELSE '{}' END, '${field}'), '${capacityWhitespace}') END`;
  const capacityId = capacityJson('$.id');
  const capacityLegacySuffix = `substr(${capacityId},instr(${capacityId},'_')+1)`;
  const capacityLegacyId = `CASE WHEN lower(substr(${capacityId},1,6))='import' AND instr(${capacityId},'_')>7
    AND substr(${capacityId},7,instr(${capacityId},'_')-7) NOT GLOB '*[^0-9a-fA-F]*'
    AND length(${capacityLegacySuffix})>0
    AND instr(${capacityLegacySuffix},char(10))=0 AND instr(${capacityLegacySuffix},char(13))=0
    AND instr(${capacityLegacySuffix},char(8232))=0 AND instr(${capacityLegacySuffix},char(8233))=0
    THEN ${capacityLegacySuffix} END`;
  const capacityAliases = ['$.id', '$.ticketId', '$.chatSessionId', '$.managedSource.resourceId', '$.importSource.taskId']
    .map(capacityJson).concat(capacityLegacyId);
  const capacityPredicate = "namespace='tasks' AND deleted=0 AND key LIKE 'task:%'";
  if (!readOnly) runSqliteStartup(() => {
    for (let index = 0; index < capacityAliases.length; index++) {
      database.exec(`CREATE INDEX IF NOT EXISTS storage_task_capacity_alias_v1_${index}
        ON storage_entries((${capacityAliases[index]}), key) WHERE ${capacityPredicate}`);
    }
  });
  const capacityAliasQuery = database.prepare(`
    WITH candidates AS (${capacityAliases.map(expression => `SELECT wanted.value AS requestedId,
      (SELECT key FROM storage_entries WHERE ${capacityPredicate}
        AND (${expression})=wanted.value ORDER BY key LIMIT 1) AS key
      FROM json_each(?) AS wanted`).join(' UNION ALL ')}),
    first_alias AS (SELECT requestedId, min(key) AS key FROM candidates GROUP BY requestedId)
    SELECT first_alias.requestedId, alias_entry.value AS aliasValue, canonical.value FROM first_alias
      JOIN storage_entries AS alias_entry ON alias_entry.namespace='tasks' AND alias_entry.key=first_alias.key
      LEFT JOIN storage_entries AS canonical ON canonical.namespace='tasks' AND canonical.key='task:'||
        (CASE WHEN json_valid(alias_entry.value) THEN trim(json_extract(alias_entry.value,'$.id'), '${capacityWhitespace}') END) AND canonical.deleted=0
      WHERE alias_entry.deleted=0`);
  const capacityExactQuery = database.prepare(`SELECT wanted.value AS requestedId, entry.value
    FROM json_each(?) AS wanted JOIN storage_entries AS entry
      ON entry.namespace='tasks' AND entry.key='task:'||wanted.value AND entry.deleted=0`);
  const capacityRuntimeQuery = database.prepare(`SELECT wanted.value AS taskId, entry.value
    FROM json_each(?) AS wanted JOIN storage_entries AS entry
      ON entry.namespace='managed-task-runtime' AND entry.key='runtime:'||wanted.value AND entry.deleted=0`);
  function requireReadOnlyNamespace(namespace) {
    if (selectMigration.get(namespace)) return;
    const legacyPath = path.join(path.dirname(databasePath), `${namespace}.json`);
    try {
      fs.statSync(legacyPath);
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
    // Importing here would mutate source during a capacity query. Existing setup owns migration.
    throw new Error('Read-only capacity namespace requires completed legacy import');
  }
  function queryTaskCapacity(message) {
    const allowed = new Set(['id', 'operation', 'namespace', 'legacyPath', 'taskIds', 'runtimeTaskIds']);
    if (message.namespace !== 'tasks' || Object.keys(message).some(key => !allowed.has(key)))
      throw new Error('Invalid task capacity query fields');
    for (const field of ['taskIds', 'runtimeTaskIds']) {
      const ids = message[field];
      if (!Array.isArray(ids) || ids.length > 500 || ids.some(id => typeof id !== 'string' || !id || id.length > 1024) || new Set(ids).size !== ids.length)
        throw new Error('Invalid task capacity selectors');
    }
    requireReadOnlyNamespace('tasks');
    requireReadOnlyNamespace('managed-task-runtime');
    const ids = JSON.stringify(message.taskIds);
    // One SQLite read transaction binds the exact/alias/runtime projections to the same snapshot.
    database.exec('BEGIN');
    try {
      const exact = new Map(capacityExactQuery.all(ids).map(row => [row.requestedId, row.value]));
      const aliasRows = capacityAliasQuery.all(...capacityAliases.map(() => ids));
      const alias = new Map(aliasRows.map(row => [row.requestedId, row]));
      const runtimeIds = new Set(message.runtimeTaskIds);
      for (const row of aliasRows) {
        const value = JSON.parse(row.aliasValue);
        if (typeof value?.id === 'string' && value.id.trim()) runtimeIds.add(value.id.trim());
      }
      const result = {
        tasks: message.taskIds.map(requestedId => ({ requestedId, exact: exact.get(requestedId) ?? null, alias: alias.get(requestedId)?.value ?? null, aliasId: alias.has(requestedId) ? JSON.parse(alias.get(requestedId).aliasValue)?.id?.trim?.() ?? null : null })),
        runtime: capacityRuntimeQuery.all(JSON.stringify([...runtimeIds])).map(row => [row.taskId, row.value]),
      };
      database.exec('COMMIT');
      return result;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  return { queryTaskCapacity, requireReadOnlyNamespace };
};
