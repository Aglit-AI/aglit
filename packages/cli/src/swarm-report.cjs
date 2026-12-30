'use strict';

function windowOptions(values) {
  const minutes = values.minutes ?? '60';
  if (!/^[1-9]\d*$/.test(minutes) || Number(minutes)>10080)
    throw Error('Use --minutes 1 through 10080.');
  const until = values.until === undefined ? Date.now() : Date.parse(values.until);
  if (!Number.isSafeInteger(until) || until<=0 || until>Date.now() ||
      (values.until !== undefined && !/^\d{4}-\d\d-\d\dT.+Z$/.test(values.until)))
    throw Error('Use a past UTC timestamp for --until, such as 2026-12-28T12:00:00Z.');
  return {swarm_until:until, swarm_minutes:Number(minutes), limit:Number(values.limit ?? 20)};
}

const kinds = ['completed','submitted_for_review','run_succeeded','failed','clarification_requested','reply_pause',
  'question_answered','question_released','follow_up_sent','follow_up_queued','auto_continued','recovered'];
const actions = ['question_answered','question_released','follow_up_sent','follow_up_queued'];
const iso = time => new Date(time).toISOString();

async function report(call,values,groups) {
  const options=windowOptions(values);
  const {swarm_until:end,swarm_minutes:minutes,limit}=options;
  const result=await call('p1_employee',{action:'list_tasks',...options,...groups,
    ...(values.employee ? {employee_id:values.employee} : {})});
  if (!Array.isArray(result.employees) || result.has_more)
    throw Error('Incomplete swarm response. Update the local runtime before measuring throughput.');
  const unavailable=[...(result.unavailable_owners || [])], owners=[], events=[];
  const pending={active:0,paused:0}, questions=[];
  const durations=[...new Set([1,10,60,minutes])].sort((a,b)=>a-b);
  const current={active:0,paused:0,ready_for_review:0,live:0,waiting:0,parked:0,unconfirmed:0};
  const valid=n=>Number.isSafeInteger(n) && n>=0;
  for (const {employee_id,employee_name,device_id,swarm:s} of result.employees) {
    const owner={employee_id,employee_name,device_id};
    if (!s || s.until!==end || !valid(s.tracking_since) || s.tracking_since>8640000000000000 ||
        !Array.isArray(s.interventions) || !Array.isArray(s.windows) ||
        !durations.every(m=>s.windows.some(w=>w.minutes===m && w.counts && kinds.every(k=>valid(w.counts[k]??0)))) ||
        !valid(s.pending?.active) || !valid(s.pending?.paused) || !Array.isArray(s.questions) ||
        !s.questions.every(row=>row && ['active','paused'].includes(row.status) && valid(row.requests) &&
          valid(row.observed_at) && row.observed_at<=8640000000000000) ||
        !s.current || !Object.keys(current).every(k=>valid(s.current[k]??0))) {
      unavailable.push({...owner,advisory:'Invalid swarm report'});
      continue;
    }
    for (const k of Object.keys(current)) current[k]+=s.current[k]??0;
    pending.active+=s.pending.active;
    pending.paused+=s.pending.paused;
    for(const row of s.questions) questions.push({...owner,task_id:row.task_id,ticket_id:row.ticket_id,
      status:row.status,requests:row.requests,observed_at:iso(row.observed_at)});
    for (const row of s.interventions) {
      if (!valid(row.at_ms) || row.at_ms>end || row.at_ms<=end-minutes*60000 ||
          ![...actions,'clarification_requested','reply_pause'].includes(row.kind)) continue;
      events.push({...owner,at:iso(row.at_ms),kind:row.kind,task_id:row.task_id,ticket_id:row.ticket_id});
    }
    owners.push({...owner,tracking_since:iso(s.tracking_since),current:s.current,windows:s.windows});
  }
  const partial=!!result.partial || unavailable.length>0 || !owners.length;
  const windows=durations.map(m=>{
    const counts=Object.fromEntries(kinds.map(k=>[k,0]));
    for (const owner of owners) {
      const row=owner.windows.find(w=>w.minutes===m);
      for (const k of kinds) counts[k]+=row.counts[k]??0;
    }
    const interventions=actions.reduce((sum,k)=>sum+counts[k],0);
    const covered=!partial && owners.every(o=>Date.parse(o.tracking_since)<=end-m*60000);
    return {minutes:m,covered,...counts,interventions,
      completed_per_minute:covered ? counts.completed/m : null,
      submitted_for_review_per_minute:covered ? counts.submitted_for_review/m : null,
      interventions_per_completion:covered && counts.completed ? interventions/counts.completed : null};
  });
  const selected=windows.find(w=>w.minutes===minutes);
  const open=questions.sort((a,b)=>a.status.localeCompare(b.status)||a.observed_at.localeCompare(b.observed_at)).slice(0,limit);
  const listed=events.sort((a,b)=>b.at.localeCompare(a.at)).slice(0,limit);
  return {until:iso(end),minutes,...groups,partial,unavailable_owners:unavailable,owners,current,windows,
    pending,questions:open,questions_truncated:open.reduce((n,q)=>n+q.requests,0)<pending.active+pending.paused,
    interventions:listed,events_truncated:selected.interventions+selected.clarification_requested+selected.reply_pause>listed.length};
}

function render(value,clean) {
  const {current,windows,owners}=value;
  if (!owners.length) return ['No owner could provide swarm data. Counts and rates are unavailable.'];
  return [
    'Through '+value.until+' · '+owners.length+' reporting owners',
    'Now   active '+current.active+'   paused '+current.paused+'   awaiting review '+current.ready_for_review,
    'Active breakdown   live '+current.live+'   waiting '+current.waiting+'   parked '+current.parked+'   unconfirmed '+current.unconfirmed,
    'WINDOW\tDONE\tDONE/MIN\tTO REVIEW\tFOLLOW-UPS\tASKS\tREPLY PAUSES\tFAILED RUNS\tRECOVERIES',
    ...windows.map(w=>[w.minutes+'m',w.completed,w.completed_per_minute?.toFixed(3)??'n/a',w.submitted_for_review,w.interventions,
      w.clarification_requested,w.reply_pause,w.failed,w.recovered].join('\t')),
    ...(windows.some(w=>!w.covered)?['Incomplete coverage. Counts are observed only. Rates withheld.']:[]),
    ...(current.parked || current.unconfirmed ? ['Inspect active tasks with tasks list --status active using the same owner and group filters.'] : []),
    'OPEN INPUT · active '+value.pending.active+'   paused '+value.pending.paused,
    ...value.questions.map(q=>[q.employee_name||q.employee_id,q.ticket_id||q.task_id,q.status,q.requests].map(clean).join('\t')),
    ...(value.questions_truncated?['Showing a subset of open requests. Narrow by owner or raise --limit.']:[]),
    'EVENTS · last '+value.minutes+'m',
    ...value.interventions.map(e=>[e.at,e.employee_name||e.employee_id,e.ticket_id||e.task_id,e.kind].map(clean).join('\t')),
    ...(value.events_truncated?['Showing newest events. Narrow with --employee, --minutes or --until.']:[])
  ];
}
module.exports={windowOptions,report,render};
