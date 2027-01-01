'use strict';
const {createHash} = require('node:crypto');
const path = require('node:path');
const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const valid = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(value);
const timestamp = value => typeof value === 'number' ? value : Date.parse(value);
function workers(roster) {
  const result = new Map();
  for (const row of [roster.self,...(roster.teammates || []),...(roster.employees || [])]) {
    if (!row?.employee_id || !row.device_id) continue;
    const prev = result.get(row.employee_id);
    if (prev && prev.device_id !== row.device_id) throw Error('Ambiguous employee device');
    if (!prev || !prev.capacity) result.set(row.employee_id,row);
  }
  return [...result.values()];
}

function candidate(row, group, now) {
  const c = row.capacity, d = c?.device;
  if (!group || c?.status !== 'available' || c.incomplete !== false || !d ||
      d.load_status !== 'nominal' || d.available_provider_slots === 0 ||
      ![c.active_count,c.queued_count,d.cpu_percent,d.memory_percent,d.active_provider_count,group.inUse,group.limit ?? 0]
        .every(x=>Number.isFinite(x) && x>=0)) return;
  const times = [timestamp(c.observed_at),timestamp(d.metrics_captured_at)];
  if (times.some(t=>!Number.isFinite(t) || t>now+15000 || t<now-90000)) return;
  const waiting = (c.tasks || []).filter(t=>t.runs?.some(r=>r.state==='paused' &&
    r.wait_reason?.startsWith('Waiting for concurrency capacity'))).length;
  const busy = Math.max(group.inUse,c.active_count,d.active_provider_count);
  return {employee:row.employee_id,name:row.name,cpu:d.cpu_percent,memory:d.memory_percent,
    queue:c.queued_count+waiting,active:busy,limit:group.limit,inUse:group.inUse,
    measured:Math.min(...times),cores:Math.max(1,d.cpu_core_count || 1)};
}

// Ordinary creates choose one authorized owner at submission. No speculative
// submits or fallback sends: a timeout may follow a successful remote create.
async function chooseTaskOwner(call, args) {
  const groups = new Map();
  if (args.employeeConcurrencyId) {
    let cursor;
    const seen = new Set();
    do {
      const page = await call('p1_employee',{action:'list_tasks',groups_only:true,...(cursor ? {cursor} : {})});
      if (!Array.isArray(page.groups) || page.partial || (page.has_more && !page.next_cursor) ||
          seen.has(page.next_cursor)) throw Error('Cannot verify employee group limits. No task submitted.');
      for (const group of page.groups) {
        if (group.scope === 'employee' && group.id === args.employeeConcurrencyId)
          groups.set(group.employeeId, group);
      }
      cursor = page.next_cursor;
      seen.add(cursor);
    } while (cursor);
  }
  const roster = await call('p1_employee',{action:'list',include_capacity:true});
  const now = Date.now();
  const ranked = [];
  for (const row of workers(roster)) {
    const group = groups.get(row.employee_id);
    if (group && args.employeeMaxConcurrency !== undefined && group.limit !== args.employeeMaxConcurrency) continue;
    const worker = candidate(row,group || {inUse:0,limit:args.employeeMaxConcurrency},now);
    if (!worker || worker.limit === 0) continue;
    const full = worker.limit !== undefined && worker.inUse >= worker.limit;
    const score = (worker.active + worker.queue) / worker.cores + (worker.cpu + worker.memory) / 200;
    ranked.push({employee:worker.employee,full,score,tie:Math.random()});
  }
  ranked.sort((a,b)=>Number(a.full)-Number(b.full) || a.score-b.score || a.tie-b.tie);
  if (!ranked.length) throw Error('No eligible employee with fresh capacity. No task submitted. Check aglit employees list --capacity or specify --employee EMPLOYEE_ID.');
  return ranked[0].employee;
}

// One authority per registered source profile. Never keep a transaction open
// across network I/O or repeat an ambiguous submission.
async function place({plan,call,control,employee,configPath,start,submit}) {
  const {site,phase,output,project,teamGroup,employeeGroup,owners,browserSlots}=plan;
  if (![site,phase,project,teamGroup,employeeGroup].every(valid) ||
      !Array.isArray(owners) || !owners.length || !owners.every(valid) ||
      typeof output!=='string' || output.length>512 ||
      output.split('/').some(part=>!valid(part)||part.endsWith('.')) ||
      (browserSlots!==undefined && (!Number.isSafeInteger(browserSlots)||browserSlots<1)))
    throw Error('Provide a project, site, phase, relative output file, explicit owners and existing team and employee groups.');
  if (start && (!plan.name?.trim() || !plan.message?.trim() || plan.name.length>100 || plan.message.length>16000))
    throw Error('A bounded name and message are required for active placement.');
  const status=await control('status');
  const projects=await control('projects-list',{teamId:status.teamId});
  const source=projects.team_projects?.find(p=>p.id===project && p.enabled);
  if (!status.teamId || projects.sync_unavailable || !source || source.source_employee_id!==employee ||
      source.source_device_id!==status.deviceId) throw Error('Use the registered project source computer and enrolled profile.');
  const projectKey=hash([status.teamId,project]);
  const key=hash([projectKey,site.toLowerCase(),phase.toLowerCase()]);
  const file=hash([projectKey,output.toLowerCase()]);
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(path.join(path.dirname(path.dirname(configPath)),'task-placement.sqlite'));
  try {
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS placements (
        work TEXT PRIMARY KEY, project TEXT NOT NULL, file TEXT NOT NULL, owner TEXT NOT NULL,
        teamGroup TEXT NOT NULL, employeeGroup TEXT NOT NULL, browser INTEGER NOT NULL, device TEXT NOT NULL,
        created INTEGER NOT NULL, task TEXT, released INTEGER DEFAULT 0);
      CREATE UNIQUE INDEX IF NOT EXISTS placement_writer ON placements(file) WHERE released=0;
      CREATE INDEX IF NOT EXISTS placement_project ON placements(project, released, created);`);
    const existing=()=>db.prepare('SELECT owner, task, released FROM placements WHERE work=?').get(key);
    const prior=existing();
    if (prior) return {decision:'already_claimed',...prior};
    const team=await call('p1_employee',{action:'list',include_capacity:true});
    const roster=workers(team).filter(r=>owners.includes(r.employee_id));
    const eligible=[];
    for (const row of roster) {
      if (row.capacity?.status!=='available') continue;
      const view=row.employee_id===employee ? projects :
        await call('p1_system',{action:'get_team_projects',employee_id:row.employee_id,
          team_id:status.teamId,team_only:true}).catch(()=>null);
      if (view && !view.sync_unavailable && [...(view.shared_projects||[]),...(view.team_projects||[])]
          .some(p=>p.id===project && p.enabled)) eligible.push(row);
    }
    // A new phase may use a file only after its previous writer stopped.
    // Missing/ambiguous receipts keep their locks for manual reconciliation.
    const outstanding=db.prepare('SELECT work,owner,task FROM placements WHERE project=? AND released=0 AND task IS NOT NULL AND (file=? OR (browser>0 AND ?=1))').all(projectKey,file,Number(Boolean(browserSlots)));
    const completed=[];
    for (const old of outstanding) {
      const result=await call('p1_employee',{action:'list_tasks',employee_id:old.owner,search:old.task,read_task:true}).catch(()=>null);
      const row=result?.tasks?.[0];
      if (!result?.partial && result?.tasks?.length===1 && row.task_id===old.task &&
          ['completed','ready_for_review'].includes(row.status) && row.run_is_active===false &&
          ['succeeded','cancelled'].includes(row.run_state)) completed.push(old.work);
    }
    const groups=[];
    let cursor;
    do {
      const page=await call('p1_employee',{action:'list_tasks',groups_only:true,...(cursor?{cursor}:{})});
      if (!Array.isArray(page.groups) || page.partial || (page.has_more && !page.next_cursor))
        throw Error('Complete group inventory required.');
      groups.push(...page.groups); cursor=page.next_cursor;
    } while(cursor);
    const shared=groups.find(g=>g.scope==='team' && g.id===teamGroup);
    if (!shared || ![shared.limit ?? 0,shared.inUse].every(n=>Number.isSafeInteger(n) && n>=0)) throw Error('Team group is not configured.');
    const current=await control('status');
    if(current.teamId!==status.teamId || current.deviceId!==status.deviceId) throw Error('Enrollment changed.');
    db.exec('BEGIN IMMEDIATE');
    try {
      if (existing()) return {decision:'already_claimed',...existing()};
      for (const work of completed) db.prepare('UPDATE placements SET released=1 WHERE work=?').run(work);
      if (db.prepare('SELECT 1 FROM placements WHERE file=? AND released=0').get(file))
        return {decision:'file_held'};
      const now=Date.now();
      const history=db.prepare('SELECT * FROM placements WHERE project=? AND (browser>0 AND released=0 OR created>?)').all(projectKey,now-3600000);
      const fresh=history.filter(h=>!h.released && h.created>=now-90000);
      if (shared.limit !== undefined && shared.inUse+fresh.filter(h=>h.teamGroup===teamGroup).length>=shared.limit)
        return {decision:'team_full'};
      const ranked=[];
      for (const row of eligible) {
        const id=row.employee_id;
        const worker=candidate(row,groups.find(g=>g.scope==='employee' && g.employeeId===id && g.id===employeeGroup),now);
        if (!worker) continue;
        const own=history.filter(h=>h.owner===id);
        const pending=own.filter(h=>!h.released && h.created>=worker.measured && h.employeeGroup===employeeGroup).length;
        if (worker.limit !== undefined && worker.inUse+pending>=worker.limit) continue;
        const deviceClaims=history.filter(h=>h.device===row.device_id && !h.released);
        const providerSlots=row.capacity.device.available_provider_slots;
        if (providerSlots!=null && deviceClaims.filter(h=>h.created>=worker.measured).length>=providerSlots) continue;
        const reserved=deviceClaims.filter(h=>h.browser);
        const browsers=reserved.length;
        if (browserSlots && browsers>=Math.min(browserSlots,...reserved.map(h=>h.browser))) continue;
        const recent=own.filter(h=>h.created>now-3600000).length;
        const score=(worker.active+worker.queue+pending)/worker.cores +
          (worker.cpu+worker.memory)/100 + (worker.limit?(worker.inUse+pending)/worker.limit:0) +
          Math.log1p(recent)/5 + (browserSlots ? browsers/browserSlots : 0);
        ranked.push({...worker,device:row.device_id,providerSlots,mountVerified:false,browsers,recent,pending,score});
      }
      ranked.sort((a,b)=>a.score-b.score || hash([key,a.employee]).localeCompare(hash([key,b.employee])));
      if (!ranked.length) return {decision:'no_eligible_owner',partial:team.partial};
      if (!start) return {decision:'preview',selected:ranked[0].employee,ranked,partial:team.partial};
      db.prepare('INSERT INTO placements(work,project,file,owner,teamGroup,employeeGroup,browser,device,created) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(key,projectKey,file,ranked[0].employee,teamGroup,employeeGroup,browserSlots || 0,ranked[0].device,now);
      db.exec('COMMIT');
    } finally { if (db.isTransaction) db.exec('ROLLBACK'); }
    const selected=existing().owner;
    let result;
    try {
      result=await submit(selected,{action:'create',name:plan.name,status:'active',
        description:'Registered project '+project+' · '+site+' / '+phase+'\nOnly write '+output+'. Verify project sync before editing.\n'+plan.message,
        teamConcurrencyId:teamGroup,employeeConcurrencyId:employeeGroup});
    } catch(error) {
      throw Error('Placement claim retained for '+selected+'. Reconcile before any resubmission. '+error.message);
    }
    const task=result?.task?.id || result?.taskId;
    if (!valid(task)) throw Error('Missing create receipt. Claim retained for reconciliation.');
    db.prepare('UPDATE placements SET task=? WHERE work=?').run(task,key);
    return {decision:'submitted',selected,task};
  } finally { db.close(); }
}
module.exports={workers,place,chooseTaskOwner};
