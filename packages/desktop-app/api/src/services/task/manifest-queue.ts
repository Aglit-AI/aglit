import {createHash,randomUUID} from 'node:crypto';
import {container} from 'tsyringe';
import {getLocalSessionDeviceId} from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import {resolveSessionPath} from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import {EmployeeManagementService} from '../agent/employee-management-service';
import type {FileStorageManager} from '../core/file-storage-manager';
import {readReassignmentProject} from '../devices/task-reassignment-project';
import {listEmployeeTasks} from '../devices/employee-task-discovery';
import {listManagedEmployees} from '../devices/employee-directory';
import {projectPreferences} from '../provider/project-preferences';
import {currentModelOwner} from '../provider/user-model-connections';
import {requireConfiguredTeamId} from '../remote/configured-team';
import type {ToolExecutionContext} from '../tool/tool-provider-types';
import {isolateTaskRun,listTaskGroups} from './task-slots';

type Storage = FileStorageManager;
type Config = {project:string;owners:string[];teamGroup:string;employeeGroup:string;notifications?:boolean;require_review?:boolean;provider?:string;chat_model?:string;complexity?:'low'|'medium'|'high'};
const hash=(...parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const valid=(id:unknown):id is string=>typeof id==='string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(id);
function header(raw:string):Config {
  const {project,owners,teamGroup,employeeGroup,notifications,require_review,provider,chat_model,complexity}=JSON.parse(raw);
  if(![project,teamGroup,employeeGroup].every(valid)||!Array.isArray(owners)||!owners.length||
     owners.length>128||!owners.every(valid)||new Set(owners).size!==owners.length)
    throw Error('A project, distinct owner IDs and both existing groups are required');
  if([notifications,require_review].some(v=>v!==undefined&&typeof v!=="boolean"))
    throw Error("Expected boolean notification and review preferences");
  if([provider,chat_model].some(v=>v!==undefined&&(typeof v!=='string'||!/^[A-Za-z0-9_][A-Za-z0-9_./:-]{0,199}$/.test(v))))
    throw Error('Invalid queue provider or model');
  if(complexity!==undefined&&!['low','medium','high'].includes(complexity))
    throw Error('Invalid queue task complexity');
  return {project,owners,teamGroup,employeeGroup,notifications,require_review,provider,chat_model,complexity};
}
// Allow the project-local workspace only at this exact root. Keep the full
// relative path for ownership and deduplication, and validate every child.
const localOutputRoot = 'tools/_local/';
function validOutput(output: unknown): output is string {
  if (typeof output !== 'string' || output.length > 512) return false;
  const path = output.startsWith(localOutputRoot) ? output.slice(localOutputRoot.length) : output;
  return path.split('/').every(part => valid(part) && !part.endsWith('.'));
}
function parse(line:string,c:Config){
  try{
    const {site,scope,key,output,name,message,owner=''}=JSON.parse(line);
    if(![site,scope,key].every(valid)||!validOutput(output)||
      typeof name!=='string'||!name.trim()||name.length>100||/[\x00-\x1f]/.test(name)||
      typeof message!=='string'||!message.trim()||message.length>12000||message.includes('\0')||
      (owner!==''&&!c.owners.includes(owner)))throw Error();
    return {work:hash(c.project,site.toLowerCase(),scope.toLowerCase()),dedup:hash(c.project,key),
      file:hash(c.project,output.toLowerCase()),fixed:owner,body:JSON.stringify({site,scope,key,output,name,message,owner})};
  }catch{return {error:'Invalid JSON, work identity, owner, output or task text'};}
}
async function identity(storage:Storage,context?:ToolExecutionContext){
  const owner=await currentModelOwner(storage);
  const employee=(await container.resolve(EmployeeManagementService).getInstalledEmployee()).id;
  const team=await requireConfiguredTeamId(storage);
  const device=getLocalSessionDeviceId();
  const email=(context?.metadata?.remoteAuth as {userEmail?:unknown}|undefined)?.userEmail;
  if(!employee||!device||!team||(context&&(context.employeeId!==employee||context.employeeTaskDelegation||
      (context.userId && context.userId!==owner.ownerId)||
      (email!==undefined ? typeof email!=='string'||email.trim().toLowerCase()!==owner.email :
        !context.userId&&(context.isRemoteSession||context.publicApiAccessToken)))))
    throw Error('Use the enrolled project source as the signed-in owner');
  return {employee,team,device,userId:owner.ownerId,scope:hash(owner.ownerId,team,employee,device)};
}
type Identity=Awaited<ReturnType<typeof identity>>;
async function visible(storage:Storage,ctx:ToolExecutionContext,id:Identity,project:string,employee=id.employee){
  const view:any=await projectPreferences(storage,{action:'get_team_projects',employee_id:employee,
    team_id:id.team,team_only:true},ctx);
  return !view.sync_unavailable && [...(view.team_projects||[]),...(view.shared_projects||[])].some(p=>
    p.id===project&&p.enabled&&(employee!==id.employee||
      (p.source_device_id===id.device&&p.source_employee_id===id.employee)));
}
async function original(storage:Storage,ctx:ToolExecutionContext,id:Identity,c:Config){
  const {sessionId}=ctx;
  if(!valid(sessionId)||sessionId==='hidden')throw Error('Choose an existing project source chat');
  const path=resolveSessionPath(storage,{employeeId:id.employee,sessionId});
  const project=await readReassignmentProject(storage,id.employee,path);
  if(project?.groupId!==c.project||!await visible(storage,ctx,id,c.project))
    throw Error('The source chat must be scoped to this registered project');
}
export async function manage(storage:Storage,args:Record<string,any>,context:ToolExecutionContext){
  const id=await identity(storage,context);
  const {batch,op,offset:before,filter:state,cursor}=args;
  const amend=op==='amend-first';
  if(amend ? typeof args.brief!=='string'||!args.brief.trim()||args.brief.length>12000 : args.brief!==undefined)
    throw Error('Specify a replacement brief only for amend-first');
  const transfer=amend||op==='lend-first'||op==='restore-first';
  const prior=args.original;
  if(transfer ? !prior || !valid(prior.task) || !valid(prior.run) || prior.task===args.task ||
       prior.run===args.run || !Number.isSafeInteger(prior.revision) || prior.revision<1 ||
       !valid('task-'+prior.task+'-'+prior.run) : prior!==undefined)
    throw Error('Specify the exact original task, run and original admission revision');
  if(transfer||op==='reserve-first'||op==='release-first'){
    const {task,run,chat,team_group:teamGroup,employee_group:employeeGroup,expected_updated_at:revision}=args;
    if(!valid(batch)||!valid(task)||!valid(run)||!valid(teamGroup)||!valid(employeeGroup)||
       !Number.isSafeInteger(revision)||revision<1||!valid(chat)||chat!=='task-'+task+'-'+run||
       [args.header,args.chunk,args.offset,args.cursor,args.filter].some(v=>v!==undefined))
      throw Error('Exact first admission identifiers required');
    const config={project:batch,owners:[id.employee],teamGroup,employeeGroup};
    if(amend||op==='reserve-first'||op==='lend-first')await original(storage,context,id,config);
    const {reserveFirst}=await import('./first-admission');
    return reserveFirst(storage,id,context.sessionId!,{task,run,chat,teamGroup,employeeGroup,project:batch,revision},op==='reserve-first',
      transfer?{task:prior.task,run:prior.run,revision:prior.revision,lend:amend||op==='lend-first',brief:args.brief}:undefined);
  }
  if(args.team_group!==undefined||args.employee_group!==undefined||args.expected_updated_at!==undefined)
    throw Error('Unexpected first admission parameters');
  if(!valid(batch)||!['page','append','seal','start','once','pause','isolate','unisolate'].includes(op))throw Error('Invalid batch or operation');
  const query={scope:id.scope,batch,op,before,state,cursor};
  let data:unknown;
  if(op==='isolate'||op==='unisolate'){
    const {task,run,chat}=args;
    if(![task,run,chat].every(valid))throw Error('Specify the original task, run and chat');
    const config=await storage.taskQueue({...query,op:'config'});
    if(typeof config!=='string')throw Error('Unknown batch');
    const c=header(config);
    await original(storage,context,id,c);
    const exact={...query,origin:context.sessionId,task,digest:hash(task,run,chat),state:op};
    const item=await storage.taskQueue({...exact,op:'inspectIsolation'}) as {owner:string;closed?:boolean;task:string};
    if(item.task!==task||!c.owners.includes(item.owner))throw Error('Assignment owner changed');
    if(op==='isolate'){
      if(!await visible(storage,context,id,c.project,item.owner))throw Error('Project unavailable on original employee');
      const view:any=await listEmployeeTasks({action:'list_tasks',employee_id:item.owner,search:task,view:'all'},context);
      const row=view.tasks?.find((r:any)=>r.task_id===task && r.employee_id===item.owner);
      if(view.partial!==false||view.has_more||!row||row.run_id!==run||row.chat_session_id!==chat||
          row.status!=='paused'||row.run_state!=='paused'||row.run_is_active!==false||
          row.teamConcurrencyId!==c.teamGroup||row.employeeConcurrencyId!==c.employeeGroup)
        throw Error('Confirm a complete read of the same paused task, run, chat and groups');
    }
    if((await identity(storage,context)).scope!==id.scope)throw Error('Source identity changed');
    const group={concurrencyTeamId:id.team,teamConcurrencyId:c.teamGroup,
      employeeConcurrencyId:c.employeeGroup,concurrencyEmployeeId:item.owner};
    const selected={id:run,taskId:task,sessionId:chat};
    if(op==='isolate'){
      // Check admin rights and zero before locking locally. The transaction
      // repeats both checks, including after a lost acknowledgement.
      await isolateTaskRun(storage,group,'check_isolation',selected);
      await storage.taskQueue({...exact,op:'lockIsolation'});
    }
    if(!item.closed)await isolateTaskRun(storage,group,op,selected);
    const state=await storage.taskQueue({...exact,op:op==='isolate'||item.closed?'page':'unlockIsolation',state:op==='isolate'||item.closed?undefined:op});
    if(op==='isolate'&&(state as {mode?:string}).mode!=='isolated')throw Error('Isolation changed during confirmation');
    return {success:true,action:'task_queue',...state as object,isolated:op==='isolate',task,run,chat,owner:item.owner};
  }
  if(op==='append'){
    const c=header(args.header);
    if(!Number.isSafeInteger(before)||before<0||typeof args.chunk!=='string'||!args.chunk||args.chunk.length>48000)
      throw Error('Invalid manifest chunk');
    const lines=args.chunk.split('\n');
    if(lines.length>100)throw Error('At most 100 records per chunk');
    if(!before&&!await visible(storage,context,id,c.project))throw Error('Import from the registered project source');
    data=await storage.taskQueue({...query,config:JSON.stringify(c),digest:hash(args.chunk),rows:lines.map(line=>parse(line,c))});
  }else if(op==='start'||op==='once'){
    const config=await storage.taskQueue({...query,op:'config'});
    if(typeof config!=='string')throw Error('Import and seal the queue first');
    await original(storage,context,id,header(config));
    data=await storage.taskQueue({...query,origin:context.sessionId});
    // A queue write does not increment the task revision. Wake the existing
    // lease owner instead of waiting for the idle scheduler's five-minute scan.
    if((data as {mode?:string})?.mode===(op==='once'?'once':'active')){
      due=0;
      void import('./task-execution-service').then(({TaskExecutionService})=>
        container.resolve(TaskExecutionService).requestSchedulerPass('manifest-start'))
        .catch(()=>console.warn('[TaskScheduler] Queue saved; waiting for the next scheduler pass'));
    }
  }else data=await storage.taskQueue(query);
  return {success:true,action:'task_queue',...data as object};
}

let busy=false;
let due=0;
export async function refill(storage:Storage,allowed:()=>boolean|Promise<boolean>,onProgress?:()=>void){
  if(busy||Date.now()<due||!await allowed()||busy)return;
  busy=true;
  try{
    due=Date.now()+5000;
    if(!await storage.taskQueue({op:'has'}))return;
    const id=await identity(storage);
    const b:any=await storage.taskQueue({scope:id.scope,op:'next'});
    if(!b)return;
    const q=(op:string,fields:Record<string,unknown>={})=>storage.taskQueue({op,scope:id.scope,batch:b.batch,...fields});
    const ctx:ToolExecutionContext={id:randomUUID(),employeeId:id.employee,userId:id.userId,sessionId:b.origin};
    const c=header(b.config);
    try{
      await original(storage,ctx,id,c);
      const poll=await q('poll') as {n:number;task:string;owner:string}[];
      // Never infer success or issue replacement work from a missing read.
      const inspect=async()=>{
        for(let item;(item=poll.shift());){
          const {n,owner,task}=item;
          try{
            const result:any=await listEmployeeTasks({action:'list_tasks',employee_id:owner,search:task},{...ctx,id:randomUUID()});
            const row=result.tasks?.find((r:any)=>r.task_id===task && r.employee_id===owner);
            // The remote task can appear before its first run ID. Discovery
            // reports a null state then. Keep the dispatch reservation until
            // a later poll confirms execution or an explicit task hold.
            const awaitingRun=row?.status==='active' && row.run_state==null &&
              row.run_availability==='unavailable';
            if(!row||row.run_state==='unavailable'||awaitingRun){
              await q('reason',{reason:'Some task owners are unavailable. Retaining their last confirmed status.'});
              continue;
            }
            const ended=row.run_is_active===false;
            const state=!ended && ['running','starting'].includes(row.run_state)?'running':
              ended && ['completed','cancelled','ready_for_review'].includes(row.status) &&
                ['succeeded','cancelled'].includes(row.run_state)?'terminal':
              row.status==='active' && (row.run_state==='waiting' ||
                row.run_reason?.startsWith('Waiting for concurrency capacity'))?'dispatched':'blocked';
            // A parked task keeps its writer reservation. The reason on its last
            // run can predate the hold and must not suggest automatic recovery.
            const detail=row.status==='draft'?'In Backlog. Review the original task before activating.':
              row.status==='paused'?'Task paused. Preserve the hold.':
              typeof row.run_reason==='string'?row.run_reason.trim().slice(0,240):'';
            const reason=state==='blocked'?detail||('Check original task · '+(row.run_state||row.status||'unknown')):
              state==='dispatched'?detail||'Waiting for execution capacity':null;
            await q('observe',{n,task,state,reason});
          }catch{await q('reason',{reason:'Task status check failed. Retaining last confirmed state.'});}
        }
      };
      await Promise.all(Array.from({length:Math.min(4,poll.length)},inspect));
      if(b.mode==='draining'||!b.queued || !await allowed())return;
      const groups:any[]=[];
      let cursor:string|undefined;
      do{
        const page=await listTaskGroups(storage,cursor);
        groups.push(...page.groups);cursor=page.next_cursor;
      }while(cursor);
      const shared=groups.find(g=>g.scope==='team'&&g.id===c.teamGroup);
      if(shared?.isolated){await q('reason',{reason:'Team reserved for an existing run'});return;}
      if(!shared || shared.limit !== undefined && shared.inUse>=shared.limit){
        await q('reason',{reason:shared?'Team at capacity':'Missing team group'});return;
      }
      const roster:any=await listManagedEmployees(ctx,true);
      const candidates:{id:string;free:number;measured:number;score:number;swapWarning:boolean}[]=[];
      for(const row of [roster.self,...roster.teammates]){
        const employee=row?.employee_id;
        if(!c.owners.includes(employee))continue;
        const group=groups.find(g=>g.scope==='employee'&&g.id===c.employeeGroup&&g.employeeId===employee);
        const cap=row.capacity,d=cap?.device;
        // A warn-only high swap sample can persist after memory demand
        // subsides. Never relax a block, unknown load or kernel warning.
        const pressure=d?.resource_pressure;
        const swapWarning=d?.load_status==='pressured' && pressure?.swapWarningOnly===true &&
          pressure.mode==='warn' && pressure.shouldBlock===false && pressure.memoryPressureLevel==='normal' &&
          cap.active_count===0 && d.active_provider_count===0;
        if(!group||cap?.status!=='available'||cap.incomplete!==false||(d?.load_status!=='nominal'&&!swapWarning)||
          ![d.cpu_percent,d.memory_percent,cap.active_count,cap.queued_count,group.limit ?? 0,group.inUse].every(Number.isFinite))continue;
        const measured=Math.min(...[cap.observed_at,d.metrics_captured_at].map(t=>typeof t==='number'?t:Date.parse(t)));
        const free=Math.min(group.limit!==undefined?group.limit-group.inUse:Number.MAX_SAFE_INTEGER,d.available_provider_slots??Number.MAX_SAFE_INTEGER);
        if(!Number.isFinite(measured)||free<=0||measured>Date.now()+15000||Date.now()-measured>90000)continue;
        candidates.push({id:employee,free,measured,swapWarning,score:(cap.active_count+Math.min(2,cap.queued_count))/(d.cpu_core_count||1)
          +(d.cpu_percent+d.memory_percent)/100+(group.limit?group.inUse/group.limit:0)});
      }
      // Resolve independent destinations concurrently, but serialize claims.
      // Never fan out more than three creates or submit twice to one employee.
      const owners:typeof candidates=[];
      const seen=new Set<string>();
      const verify=async()=>{
        for(let candidate;(candidate=candidates.shift());){
          if(seen.has(candidate.id))continue;
          seen.add(candidate.id);
          if(candidate.id===id.employee||await visible(storage,{...ctx,id:randomUUID()},id,c.project,candidate.id).catch(()=>false))
            owners.push(candidate);
        }
      };
      await Promise.all(Array.from({length:Math.min(4,candidates.length)},verify));
      const dispatch=async({owner,n,body}:{owner:string;n:number;body:string})=>{
        const {name,message,output,site,scope,key}=JSON.parse(body);
        const description='Project '+c.project+' / '+site+' / '+scope+' / '+key+'\nWrite only '+output+'.\n'+message;
        const args={action:'create',status:'active',name,description,teamConcurrencyId:c.teamGroup,
          employeeConcurrencyId:c.employeeGroup,
          ...(c.provider ? {provider:c.provider} : {}),
          ...(c.chat_model ? {chat_model:c.chat_model} : {}),
          ...(c.complexity ? {complexity:c.complexity} : {}),
          ...(c.notifications!==undefined?{notifications:c.notifications}:{}),
          ...(c.require_review!==undefined?{require_review:c.require_review}:{})};
        let attempted=false;
        try{
          await original(storage,ctx,id,c);
          if(!await allowed()||(await identity(storage)).scope!==id.scope||
              (await q('page') as {mode:string}).mode!==(b.mode==='once'?'draining':'active'))throw Error('Source changed or queue paused');
          const source={...ctx,id:randomUUID()};
          let receipt;
          if(owner===id.employee){
            const {TaskTool}=await import('../tool/first-party-providers/system/tools/task-tool');
            const {TaskService}=await import('./task-service');
            const {TaskWebhookService}=await import('./task-webhook-service');
            const tool=new TaskTool(container.resolve(TaskService),container.resolve(TaskWebhookService),
              container.resolve(EmployeeManagementService));
            attempted=true;
            receipt=await tool.execute(args,source);
          }else{
            const {EmployeeTool}=await import('../tool/first-party-providers/system/tools/employee-tool');
            const tool=new EmployeeTool();
            attempted=true;
            receipt=await tool.execute({...args,employee_id:owner,delegation_message:description},source);
          }
          const result:any=receipt._meta?.result;
          const task=result?.taskId||result?.task?.id;
          if(receipt.isError||!valid(task))throw Error('No confirmed receipt');
          await q('receipt',{n,task,state:'dispatched',reason:'Awaiting run status'});
        }catch{
          // Only this dispatch can prove its create call was never entered.
          if(!attempted){
            await q('unsent',{n,origin:b.origin,owner});
            return false;
          }
          await q('receipt',{n,task:null,state:'blocked',reason:'Unconfirmed create. Check the original destination before recovery.'});
          return false;
        }
        return true;
      };
      const sends:Promise<boolean>[]=[];
      try{
        for(let i=0;i<(b.mode==='once'?1:3);i++){
          if(!await allowed()||(await identity(storage)).scope!==id.scope)break;
          const claim=await q('claim',{origin:b.origin,owners:owners.filter(o=>Date.now()-o.measured<90000),limit:shared.limit,used:shared.inUse}) as {owner:string;n:number;body:string}|null;
          if(!claim){
            if(!i)await q('reason',{reason:'Waiting for fresh owner capacity, an eligible assignment or a free output file'});
            break;
          }
          owners.splice(owners.findIndex(o=>o.id===claim.owner),1);
          sends.push(dispatch(claim).catch(()=>false));
        }
      }finally{
        // Keep single-flight ownership until every admitted send has settled.
        // Unconfirmed creates remain held for reconciliation, never retried.
        const results=await Promise.all(sends);
        if(b.mode==='active'&&results.length&&results.every(Boolean)&&
          (b.queued>results.length||await storage.taskQueue({scope:id.scope,op:'hasQueued'})))onProgress?.();
      }
    }catch{await q('reason',{reason:'Check source session, project access, owner connectivity and group registration'});}
  }finally{busy=false;}
}
