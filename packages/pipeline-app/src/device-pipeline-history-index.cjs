'use strict';
const fs = require('node:fs');
const {DatabaseSync} = require('node:sqlite');

/** The catalog retains a bounded hot run list. This private index retains every
 * committed occurrence, including imported archives, for cursor-based history.
 * Import rows remain invisible until their catalog adoption is committed. */
function createPipelineHistoryIndex({file, admitFile, protectNewFile}) {
  function open() {
    try { const fd=fs.openSync(file,'wx',0o600); fs.closeSync(fd); protectNewFile(file); }
    catch(error) { if(error.code!=='EEXIST') throw error; }
    const before=admitFile(file), database=new DatabaseSync(file);
    try {
      const after=admitFile(file);
      if(before.dev!==after.dev||before.ino!==after.ino)throw Error('Pipeline history index custody changed');
      database.exec(`PRAGMA busy_timeout=0;
        CREATE TABLE IF NOT EXISTS history_plans (id TEXT PRIMARY KEY, committed INTEGER NOT NULL CHECK(committed IN (0,1)));
        CREATE TABLE IF NOT EXISTS history_runs (pipeline_id TEXT NOT NULL, run_id TEXT NOT NULL,
          created_ms INTEGER NOT NULL, origin_plan TEXT, PRIMARY KEY(pipeline_id,run_id));
        CREATE INDEX IF NOT EXISTS history_run_order ON history_runs(pipeline_id,created_ms DESC,run_id DESC);`);
      return database;
    } catch(error) { database.close(); throw error; }
  }
  function operation(action) { const database=open();try{return action(database);}finally{database.close();} }
  function put(run, originPlan) {
    if(typeof run.pipelineId!=='string'||typeof run.id!=='string'||!Number.isFinite(Date.parse(run.createdAt))||
      originPlan!==undefined&&!/^[a-f0-9]{64}$/.test(originPlan))throw Error('Bound original pipeline history occurrence required');
    operation(database=>{
      database.exec('BEGIN IMMEDIATE');
      try {
        const previous=database.prepare('SELECT created_ms,origin_plan FROM history_runs WHERE pipeline_id=? AND run_id=?').get(run.pipelineId,run.id);
        if(previous&&previous.created_ms!==Date.parse(run.createdAt))throw Error('Pipeline history occurrence timestamp differs');
        if(!previous) {
          if(originPlan)database.prepare('INSERT OR IGNORE INTO history_plans(id,committed) VALUES (?,0)').run(originPlan);
          database.prepare('INSERT INTO history_runs(pipeline_id,run_id,created_ms,origin_plan) VALUES (?,?,?,?)')
            .run(run.pipelineId,run.id,Date.parse(run.createdAt),originPlan||null);
        }
        database.exec('COMMIT');
      } catch(error) {database.exec('ROLLBACK');throw error;}
    });
  }
  function commitPlan(plan) {
    if(!/^[a-f0-9]{64}$/.test(plan))throw Error('Committed history plan digest required');
    operation(database=>database.prepare('INSERT INTO history_plans(id,committed) VALUES (?,1) ON CONFLICT(id) DO UPDATE SET committed=1').run(plan));
  }
  function list(pipelineId,{limit,before}) {
    return operation(database=>{
      let cursor;
      if(before){cursor=database.prepare(`SELECT r.created_ms,r.run_id FROM history_runs r LEFT JOIN history_plans p ON p.id=r.origin_plan
        WHERE r.pipeline_id=? AND r.run_id=? AND (r.origin_plan IS NULL OR p.committed=1)`).get(pipelineId,before);
        if(!cursor)throw Error('Unknown history cursor');}
      const rows=database.prepare(`SELECT r.run_id FROM history_runs r LEFT JOIN history_plans p ON p.id=r.origin_plan
        WHERE r.pipeline_id=? AND (r.origin_plan IS NULL OR p.committed=1)
        ${cursor?'AND (r.created_ms<? OR (r.created_ms=? AND r.run_id<?))':''}
        ORDER BY r.created_ms DESC,r.run_id DESC LIMIT ?`)
        .all(pipelineId,...(cursor?[cursor.created_ms,cursor.created_ms,cursor.run_id]:[]),limit+1);
      return {ids:rows.slice(0,limit).map(row=>row.run_id),hasMore:rows.length>limit};
    });
  }
  return {put,commitPlan,list};
}
module.exports={createPipelineHistoryIndex};
