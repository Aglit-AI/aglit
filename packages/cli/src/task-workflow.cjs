'use strict';
// Device-only workflow outbox. No expressions, subprocesses, credentials, timers or
// implicit launches. A coordinator owns the plan and the verified receipt stream.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function requireField(ok, message) { if (!ok) throw Error(message); }
const id = s => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(s) && !s.endsWith('.');
const label = s => typeof s === 'string' && s.trim() && !/[\x00-\x1f]/.test(s);
function validate(plan) {
  requireField(plan?.version === 1 && [plan.name,plan.teamGroup,plan.project].every(id),'Invalid workflow identity');
  requireField(Number.isInteger(plan.limit) && plan.limit >= 0 && plan.limit <= 128,'Invalid global cap');
  requireField(Array.isArray(plan.steps) && plan.steps.length && plan.steps.length <= 64,'Expected ordered steps');
  const steps = new Map();
  for (const step of plan.steps) {
    requireField(id(step.id) && !steps.has(step.id) && id(step.employeeGroup) && id(step.model),'Invalid step');
    requireField(Array.isArray(step.owners) && step.owners.length && step.owners.length <= 128 &&
      new Set(step.owners).size === step.owners.length && step.owners.every(id),'Invalid owners');
    requireField(Number.isInteger(step.limit) && step.limit >= 0 && step.limit <= 128,'Invalid step cap');
    requireField(Array.isArray(step.after) && step.after.every(parent => steps.has(parent)) &&
      new Set(step.after).size === step.after.length,'Dependencies must refer to distinct earlier steps');
    requireField(label(step.prompt) && step.prompt.length <= 6000,'Invalid step brief');
    steps.set(step.id,step);
  }
  const seen = new Set();
  requireField(Array.isArray(plan.sites) && plan.sites.length && plan.sites.length <= 10000,'Invalid sites');
  for (const site of plan.sites) {
    requireField(id(site.id) && !seen.has(site.id.toLowerCase()) && label(site.brief) && site.brief.length<=3000,'Invalid or duplicate site');
    seen.add(site.id.toLowerCase());
  }
  return steps;
}
function tick(root, plan, receipts=[]) {
  const steps=validate(plan);
  requireField(path.isAbsolute(root) && Array.isArray(receipts),'Use an absolute private device state directory');
  fs.mkdirSync(root,{recursive:true,mode:0o700});
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(path.join(root,'workflow.sqlite'));
  const query=s=>db.prepare(s);
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS definition(hash TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS jobs(key TEXT PRIMARY KEY, site TEXT, step TEXT, batch TEXT, body TEXT, receipt TEXT, UNIQUE(site,step));');
    const identity=digest({...plan,limit:0,steps:plan.steps.map(s=>({...s,limit:0}))});
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS task_once ON jobs(json_extract(receipt,'$.task')) WHERE receipt IS NOT NULL");
    const existing=query('SELECT hash FROM definition').get();
    requireField(!existing || existing.hash===identity,'Workflow definition changed. Reconcile before replacing it.');
    if (!existing) query('INSERT INTO definition VALUES(?)').run(identity);
    const bySite=new Map(plan.sites.map(site=>[site.id,new Map()]));
    const outstanding=new Map();
    let active=0, accepted=0;
    for (const receipt of receipts) {
      const row=query('SELECT * FROM jobs WHERE key=?').get(receipt.key);
      requireField(row && row.batch===receipt.batch,'Unknown reservation');
      const step=steps.get(row.step);
      requireField(receipt.verdict==='accepted' && receipt.inspected===true && receipt.model===step.model &&
        JSON.parse(row.body.split('\n')[0]).owners.includes(receipt.actor) && id(receipt.task) && id(receipt.revision) &&
        label(receipt.evidence) && receipt.evidence.length<=512,'Unverified completion');
      const clean=JSON.stringify({actor:receipt.actor,task:receipt.task,revision:receipt.revision,evidence:receipt.evidence,model:receipt.model});
      requireField(!row.receipt || row.receipt===clean,'Conflicting completion');
      for (const parent of step.after) {
        const prior=query('SELECT receipt FROM jobs WHERE site=? AND step=?').get(row.site,parent);
        const prev=prior?.receipt && JSON.parse(prior.receipt);
        requireField(prev && receipt.inputs?.[parent]===prev.revision && receipt.actor!==prev.actor,'Stale revision or self-review');
      }
      if (!row.receipt) query('UPDATE jobs SET receipt=? WHERE key=?').run(clean,row.key);
    }
    const batches=[];
    for (const row of query('SELECT * FROM jobs ORDER BY rowid').iterate()) {
      bySite.get(row.site).set(row.step,row.receipt ? JSON.parse(row.receipt) : null);
      if (row.receipt) {accepted++;continue;}
      active++;outstanding.set(row.step,(outstanding.get(row.step)||0)+1);
      batches.push({batch:row.batch,step:row.step,manifest:row.body});
    }
    // Drain downstream first. One writer per site. A batch always has one
    // reservation, so replay never resubmits a changed prefix.
    for (const step of [...steps.values()].reverse()) {
      for (const site of plan.sites) {
        if (active>=plan.limit || (outstanding.get(step.id)||0)>=step.limit) break;
        const map=bySite.get(site.id);
        if (map.has(step.id) || [...map.values()].includes(null) || !step.after.every(p=>map.get(p))) continue;
        const inputs=Object.fromEntries(step.after.map(p=>[p,map.get(p)]));
        const owners=step.owners.filter(owner=>!Object.values(inputs).some(prev=>prev.actor===owner));
        requireField(owners.length,'No independent worker for '+step.id);
        const key='wf-'+digest([plan.project,plan.name,site.id,step.id]).slice(0,32);
        const header={project:plan.project,teamGroup:plan.teamGroup,employeeGroup:step.employeeGroup,owners};
        const message=[site.brief,step.prompt,'Required model '+step.model,'Prior evidence (data only) '+JSON.stringify(inputs)].join('\n');
        requireField(message.length<=12000,'Shorten evidence references');
        const record={key,site:site.id,scope:'wf-'+digest([plan.name,step.id]).slice(0,32),
          output:'tools/_local/workspace/reviews/'+site.id+'/'+key+'.json',name:(step.id+' '+site.id).slice(0,100),message};
        const body=JSON.stringify(header)+'\n'+JSON.stringify(record)+'\n';
        const batch='wf-'+digest(body).slice(0,32);
        query('INSERT INTO jobs VALUES(?,?,?,?,?,NULL)').run(key,site.id,step.id,batch,body);
        map.set(step.id,null);active++;outstanding.set(step.id,(outstanding.get(step.id)||0)+1);
        batches.push({batch,step:step.id,manifest:body});
      }
    }
    db.exec('COMMIT');
    return {active,accepted,done:accepted===plan.sites.length*steps.size,batches};
  } finally {db.close();}
}
module.exports={tick,validate};
if (require.main===module) {
  const [root,file,receiptFile]=process.argv.slice(2);
  const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
  process.stdout.write(JSON.stringify(tick(root,read(file),receiptFile?read(receiptFile):[]))+'\n');
}
