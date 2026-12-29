import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { container } from 'tsyringe';
import { DurableTaskRuntimeStore } from '../../runtime/desktop-task-runtime';
import type { FileStorageManager } from '../core/file-storage-manager';
import { isDeviceMaintenanceTask } from './default-device-tasks';
import { getTaskDefinitionEmployeeId } from './task-definition-contract';
import { TaskService } from './task-service';
import { groupKey, isolateTaskRun, taskGroup, transitionIsolation } from './task-slots';

type FirstAdmission = {
  project: string; task: string; run: string; chat: string;
  teamGroup: string; employeeGroup: string; revision: number;
};

// Only restrict eligibility. The normal scheduler stays responsible for admission,
// permissions, resource leases, employee capacity and execution.
export async function reserveFirst(storage: FileStorageManager,
  id: {scope:string; employee:string; team:string}, origin: string, input: FirstAdmission, reserve: boolean,
  transfer?: {task:string;run:string;revision:number;lend:boolean;brief?:string}) {
  const {project,task,run,chat,teamGroup,employeeGroup,revision} = input;
  if (!origin || origin === 'hidden') throw Error('Original coordination session required');
  const group = {concurrencyTeamId:id.team, concurrencyEmployeeId:id.employee,
    teamConcurrencyId:teamGroup, employeeConcurrencyId:employeeGroup};
  const selected = {taskId:task,id:run,sessionId:chat};
  const key = 'first-admission:' + createHash('sha256')
    .update(JSON.stringify([id.scope,origin,project,task,run,chat,teamGroup,employeeGroup,revision])).digest('hex');
  const runtime = container.resolve(DurableTaskRuntimeStore);
  async function verify() {
    const definition = await container.resolve(TaskService).getTaskForExecution(task);
    const queued = await runtime.get(run);
    if (!definition || definition.id !== task || definition.status !== 'active' ||
        definition.kind !== 'task' || definition.reassignment || definition.delegatedExecution ||
        isDeviceMaintenanceTask(definition) || getTaskDefinitionEmployeeId(definition) !== id.employee ||
        Date.parse(String(definition.updatedAt)) !== revision ||
        !isDeepStrictEqual(taskGroup(definition),group) ||
        definition.chatSessionId && definition.chatSessionId !== chat ||
        !queued || queued.id !== run || queued.taskId !== task || queued.sessionId !== chat ||
        queued.state !== 'paused' || queued.attempt !== 0 || queued.startedAt !== null ||
        queued.finishedAt !== null || queued.ownerId !== null || queued.providerPid !== null ||
        queued.leaseExpiresAt !== null || queued.waitCondition?.type !== 'concurrency_available' ||
        queued.waitCondition.concurrencyId !== groupKey(group) ||
        !isDeepStrictEqual(definition.waitingCondition,queued.waitCondition))
      throw Error('Expected the unchanged local task waiting for its first concurrency slot');
  }
  if (transfer) {
    const prior = {taskId:transfer.task,id:transfer.run,sessionId:'task-'+transfer.task+'-'+transfer.run};
    const priorKey = 'first-admission:' + createHash('sha256')
      .update(JSON.stringify([id.scope,origin,project,prior.taskId,prior.id,prior.sessionId,
        teamGroup,employeeGroup,transfer.revision])).digest('hex');
    if (!await storage.get('tasks',priorKey)) throw Error('Original first admission receipt required');
    const receiptKey = 'temporary-admission:'+priorKey+':'+key;
    if (transfer.lend) {
      await verify();
      const held = await runtime.get(prior.id);
      const owner = await container.resolve(TaskService).getTaskForExecution(prior.taskId);
      if (!owner || owner.status !== 'paused' || owner.reassignment || owner.delegatedExecution ||
          getTaskDefinitionEmployeeId(owner)!==id.employee || !isDeepStrictEqual(taskGroup(owner),group) ||
          owner.chatSessionId!==prior.sessionId || !held || held.taskId!==prior.taskId ||
          held.sessionId!==prior.sessionId || held.state!=='paused' || held.ownerId || held.providerPid ||
          held.leaseExpiresAt || held.waitCondition?.type!=='wait_until' ||
          held.waitCondition.until.type!=='user_reply')
        throw Error('Original run must be paused for a reply on this employee');
      if (transfer.brief !== undefined) {
        if (!await isolateTaskRun(storage,group,'check_isolation',prior))
          throw Error('Original idle reservation required');
        const updated = await storage.taskRuntime<number>('run.amend-first',{
          task,run,chat,revision,employee:id.employee,wait:groupKey(group),brief:transfer.brief,
        });
        const current = await container.resolve(TaskService).getTaskForExecution(task);
        const waiting = await runtime.get(run);
        if (!current || current.description !== transfer.brief || Date.parse(String(current.updatedAt)) !== updated ||
            current.status !== 'active' || waiting?.taskId !== task || waiting.sessionId !== chat ||
            waiting.state !== 'paused' || waiting.attempt !== 0 || waiting.startedAt != null ||
            waiting.waitCondition?.type !== 'concurrency_available' || waiting.waitCondition.concurrencyId !== groupKey(group))
          throw Error('Amendment readback changed. Keep held and inspect before any further action.');
        return {success:true,action:'task_queue',batch:project,mode:'amended',isolated:true,offset:0,
          task,run,chat,owner:id.employee,team_group:teamGroup,employee_group:employeeGroup,
          expected_updated_at:revision,original_run:prior.id,updated_at:updated};
      }
      // Persist before the network call so a lost acknowledgement can be reconciled.
      await storage.put('tasks',receiptKey,{...input,origin,prior});
      await verify();
    } else if (!await storage.get('tasks',receiptKey)) {
      throw Error('Exact handoff receipt required');
    }
    await transitionIsolation(storage,group,prior,selected,transfer.lend);
    if (transfer.lend) await verify();
    return {success:true,action:'task_queue',batch:project,mode:transfer.lend?'lent':'restored',
      isolated:true,offset:0,task,run,chat,owner:id.employee,team_group:teamGroup,
      employee_group:employeeGroup,expected_updated_at:revision,original_run:prior.id};
  }
  if (reserve) {
    await verify();
    await isolateTaskRun(storage,group,'check_isolation',selected);
    // Keep recovery possible if the acknowledgement is lost. A retired
    // binding cannot be rearmed by delayed duplicate requests.
    await storage.put('tasks',key,{...input,origin});
    await verify();
    await isolateTaskRun(storage,group,'isolate',selected);
    await verify();
  } else {
    if (!await storage.get('tasks',key)) throw Error('Original first admission receipt required');
    await isolateTaskRun(storage,group,'unisolate',selected);
  }
  return {success:true,action:'task_queue',batch:project,mode:reserve?'reserved':'released',
    isolated:reserve,offset:0,task,run,chat,owner:id.employee,team_group:teamGroup,
    employee_group:employeeGroup,expected_updated_at:revision};
}
