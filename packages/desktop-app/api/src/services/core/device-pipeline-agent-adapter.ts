import { randomUUID } from 'node:crypto';
import { container, type DependencyContainer } from 'tsyringe';
import { TaskService } from '../task/task-service';
import { TaskRunEnqueueService } from '../task/task-run-enqueue-service';
import { DurableTaskRuntimeStore } from '../task/durable-task-runtime-store';

type PipelineAgentTask = { taskId: string; runId: string; sessionId?: string; status?: string };
type PipelineAgentAdmission = {
  instruction: string; admissionKey: string; pipelineId: string; runId: string;
  commandId: string; sourceCommit: string; configRevision: string; cwd: string;
};

/** Agent workflows use the same durable admission and outcomes as local tasks.
 * Creating a task is not a successful pipeline step: only a terminal task run
 * can complete it. Missing evidence is surfaced, never converted to exit 0. */
export function createDevicePipelineAgentAdapter(dependencies: DependencyContainer = container) {
  const tasks = dependencies.resolve(TaskService);
  const enqueue = dependencies.resolve(TaskRunEnqueueService);
  const runtime = dependencies.resolve(DurableTaskRuntimeStore);
  return {
    async start(input: PipelineAgentAdmission): Promise<PipelineAgentTask> {
      const message = [
        input.instruction,
        '',
        `This is pipeline ${input.pipelineId}, run ${input.runId}, workflow ${input.commandId}.`,
        `Work in the admitted Git worktree package directory: ${input.cwd}`,
        `The selected source commit is ${input.sourceCommit}; configuration revision is ${input.configRevision}.`,
        'Preserve other active work, task identity, credentials, and deployment gates.',
        'Collect actual command or store evidence. Report unavailable evidence precisely; do not invent outcomes.',
      ].join('\n');
      const task = await tasks.createTask({
        name: `Pipeline: ${input.commandId}`,
        description: message,
        status: 'active',
        // Pipeline admission, rather than a second time-based scheduler, owns
        // this task's deterministic durable trigger.
        trigger: [],
        sequence: {
          tool: {
            id: randomUUID(), type: 'call-tool', label: 'Run pipeline workflow',
            config: {
              toolId: 'p1_chat', agentId: 'root-agent',
              arguments: { action: 'send_message', message, create_session_id: '{{workflow.sessionId}}' },
              metadata: { taskExecution: { autoApproveTools: false } },
            },
          },
        },
      });
      const result = await enqueue.enqueue({
        taskId: task.id,
        trigger: { kind: 'manual', key: `pipeline:${input.admissionKey}`, payload: {
          pipelineId: input.pipelineId, pipelineRunId: input.runId, commandId: input.commandId,
          sourceCommit: input.sourceCommit, configRevision: input.configRevision, cwd: input.cwd,
        } },
        priority: 'p2', resourceKey: `pipeline:${input.pipelineId}:${input.commandId}`,
      });
      return { taskId: task.id, runId: result.run.id,
        ...(result.run.sessionId ? { sessionId: result.run.sessionId } : {}), status: result.run.state };
    },
    async poll(reference: PipelineAgentTask) {
      const run = await runtime.get(reference.runId);
      if (!run || run.taskId !== reference.taskId) {
        return { status: 'interrupted', completedAt: new Date().toISOString(), error: 'Admitted agent task run is unavailable; workflow was not replayed' };
      }
      const task = { taskId: run.taskId, runId: run.id,
        ...(run.sessionId ? { sessionId: run.sessionId } : {}), status: run.state };
      const completedAt = run.finishedAt ? new Date(run.finishedAt).toISOString() : undefined;
      return {
        status: run.state, task, ...(completedAt ? { completedAt } : {}),
        log: `Agent task: ${task.taskId}\nRun: ${task.runId}\n${task.sessionId ? `Session: ${task.sessionId}\n` : ''}Status: ${run.state}\n${run.waitReason ? `Waiting: ${run.waitReason}\n` : ''}`,
        ...(run.state === 'failed' || run.state === 'cancelled' ? { error: `Agent task run ${run.state}` } : {}),
      };
    },
  };
}
