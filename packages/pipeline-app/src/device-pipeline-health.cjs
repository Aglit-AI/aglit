'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { openRunIds } = require('./pipeline-open-runs.cjs');

const MAX_ACTIVE_RUN_READS = 100;
const MAX_JSON_BYTES = 16 * 1024 * 1024;
const ACTIVE_RUN_STATES = new Set(['pending', 'running', 'waiting', 'interrupted']);
const SAFE_ID = /^[a-z0-9][a-z0-9-]{0,95}$/;

async function readJson(file) {
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_JSON_BYTES) throw Error('Pipeline receipt exceeds read limits');
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) throw Error('Pipeline receipt changed during the read');
      offset += bytesRead;
    }
    return JSON.parse(buffer.toString('utf8'));
  } finally {
    await handle.close();
  }
}

async function readControllerLease(stateRoot) {
  const file = path.join(stateRoot, 'owner.sqlite');
  let database;
  try {
    if (!(await fs.lstat(file)).isFile()) return 'unknown';
    const { DatabaseSync } = require('node:sqlite');
    database = new DatabaseSync(file, { readOnly: true, timeout: 0 });
    database.prepare('PRAGMA schema_version').get();
    return 'unheld';
  } catch (error) {
    if (error.code === 'ENOENT') return 'missing';
    if ((error.errcode & 0xff) === 5) return 'held';
    return 'unknown';
  } finally {
    database?.close();
  }
}

function displayText(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  return value.replace(/\b(?:https?|ssh):\/\/[^\s]+/gi, '[URL omitted]').slice(0, 300);
}

function summarizeError(value) {
  if (/ENOSPC|no space left/i.test(value)) return 'Disk space exhausted';
  if (/permission denied|authentication failed|not authorized|access denied/i.test(value)) return 'Access denied';
  if (/timed out|timeout|ETIMEDOUT/i.test(value)) return 'Operation timed out';
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|could not resolve host/i.test(value)) return 'Connection failed';
  return 'Operation failed';
}

async function readPipelineHealth(stateRoot) {
  const lease = await readControllerLease(stateRoot);
  let catalog;
  try {
    catalog = await readJson(path.join(stateRoot, 'state.json'));
    if (catalog?.version !== 1 || !catalog.repositories || !catalog.pipelines) throw Error('Unsupported pipeline catalog');
  } catch (error) {
    return { lease, catalogStatus: error.code === 'ENOENT' ? 'missing' : 'unavailable', repositories: [], pipelines: [], steps: [], incomplete: true };
  }

  const repositories = Object.entries(catalog.repositories).map(([id, repository]) => ({
    id, branch: displayText(repository.branch), sourceCommit: displayText(repository.sourceCommit),
    lastCheckedAt: displayText(repository.lastCheckedAt), hasError: Boolean(repository.lastError),
  }));
  const pipelines = [];
  const steps = [];
  let lastError;
  let lastErrorTime = -Infinity;
  const recordError = (kind, id, entry) => {
    if (typeof entry.lastError !== 'string' || !entry.lastError.trim()) return;
    const timestamp = Date.parse(entry.lastCheckedAt ?? entry.updatedAt);
    const candidateTime = Number.isFinite(timestamp) ? timestamp : -Infinity;
    if (lastError && candidateTime <= lastErrorTime) return;
    lastErrorTime = candidateTime;
    lastError = `${kind}${SAFE_ID.test(id) ? ` ${id}` : ''}: ${summarizeError(entry.lastError)}`;
  };
  for (const [id, repository] of Object.entries(catalog.repositories)) recordError('Repository', id, repository);
  let remainingReads = MAX_ACTIVE_RUN_READS;
  let incomplete = false;
  for (const [id, pipeline] of Object.entries(catalog.pipelines)) {
    recordError('Pipeline', id, pipeline);
    pipelines.push({ id, name: displayText(pipeline.config?.name), packagePath: displayText(pipeline.packagePath),
      status: displayText(pipeline.status), waitReason: displayText(pipeline.waitReason), hasError: Boolean(pipeline.lastError) });
    if (!SAFE_ID.test(id)) { incomplete = true; continue; }
    const runIds = new Set(openRunIds(pipeline));
    for (const runId of runIds) {
      if (typeof runId !== 'string' || !SAFE_ID.test(runId) || remainingReads === 0) { incomplete = true; continue; }
      remainingReads--;
      try {
        const run = await readJson(path.join(stateRoot, 'runs', id, `${runId}.json`));
        if (run.id !== runId || run.pipelineId !== id) { incomplete = true; continue; }
        if (!ACTIVE_RUN_STATES.has(run.status)) continue;
        for (const command of run.commands ?? []) {
          if (command.status !== 'running' && command.status !== 'interrupted' &&
              !(command.status === 'pending' && command.waitReason)) continue;
          steps.push({ pipelineId: id, runId, stepId: command.key, status: command.status,
            waitReason: displayText(command.waitReason), startedAt: displayText(command.attempts?.at(-1)?.startedAt) });
        }
      } catch {
        incomplete = true;
      }
    }
  }
  return { lease, catalogStatus: 'available', repositories, pipelines, steps, incomplete, lastError };
}

module.exports = { readPipelineHealth };
