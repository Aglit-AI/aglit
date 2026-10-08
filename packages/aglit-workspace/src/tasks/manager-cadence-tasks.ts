import { STANDUP_ACTION_CYCLE } from './standup-action-cycle';
import type { P1ChatInput } from '@aglit-ai/types';
import type { AglitTaskTemplate } from '../template-types';

type ChatArguments = Omit<
  Extract<P1ChatInput, { action: 'send_message'; message: string }>,
  'agent_id'
>;

type ManagerCadence = {
  teamId: string;
  agentId: string;
  managerName: string;
  timezone: string;
};

// Time zones must match each manager's local schedule when provisioned on that manager's device.
const MANAGERS: readonly ManagerCadence[] = [
  {
    teamId: 'aglit-squad',
    agentId: 'aglit-mike-agent',
    managerName: 'Mike',
    timezone: 'America/Los_Angeles',
  },
  {
    teamId: 'demo-team',
    agentId: 'aglit-milly-agent',
    managerName: 'Milly',
    timezone: 'America/Los_Angeles',
  },
];

const HOURLY_STANDUP = `Continue this team’s standup in the same original chat every30minutes using aglit-team-standup. Before reporting, add missing relevant authenticated requesters to this standup task's existing chat participants through p1_task add_participant, following the skill's requester, sharing authorization and readback checks. Preserve existing participants and notification opt-outs. Managers review, complete accepted tasks and allocate; employees implement. Managers act on the authenticated requester's behalf to finish the authorized backlog: assign implementation and independent review, approve other authorized agents through supported scoped actions, merge reviewed changes, and drive requested production delivery through the existing release owner. Use standing authorization already recorded in the original request instead of asking again at each delivery step. Preserve explicit user holds, account boundaries and repository protections; do not expand the requested scope. Split projects into small useful tasks targeting about30minutes, one employee owner and concrete acceptance. Maintain ready assignments across available team capacity, excluding blocked/paused work. Reuse matching tasks, verify useful activity, accept finished work and assign the next. Longer healthy tasks can continue; if the team completes nothing, find and fix actual stalls or allocate ready work. Managers assign PR reviews; self-review is allowed; merge normally when authorized and required checks pass. Use original evidence, no cross-task communication or transfers. Preserve genuine holds and access boundaries. Send each authenticated user a meaningful personal email/mobile summary through supported delivery, honoring opt-outs, dedupe and actual verification. Use the shared task/invite email template (Gmail send_email email_template id aglit_task_update), with audit_url linking to this verified original standup session; follow the skill's rendering, link and delivery checks. Never substitute plain text when the template or session link is unavailable. Reply in3–5 short bullets, <=80words: preceding30minutes completed task count/IDs, new tasks/employees, changed blockers and actual sends. Exclude old completions/milestones/failed launches. No table, heading or date preamble.`;

const TASK_RECONCILIATION = `Reconcile every accessible unfinished canonical task against its original todo, run and proof evidence. When all task todos are completed and their evidence satisfies the objective, persist status=completed and resolution=completed on the exact canonical task and verify its board row. Employee completion and manager acceptance are separate records: inspect the original employee result, then use p1_task update on the canonical manager task with status=completed and an evidence-backed resolutionNote. A succeeded employee run or completed checklist alone does not accept the manager record. Preserve recurring standup schedules, explicit pauses, cancelled outcomes, unresolved messages and incomplete acceptance work. Never bulk-complete from titles, badges or running labels.

Apply aglit-team-standup's acceptance and proof audit to unfinished work and tasks completed since the previous standup, including automatic todo completions. Compare the full original request and authenticated scope changes with the saved todos and actual results; identify omitted requirements and unsatisfactory completed todos. Keep gaps in the original implementation task and have its owner reconcile missing acceptance work through supported actions. Create or reuse a separate bounded code-review task for each unreviewed coding deliverable, linked to its exact source task, PR/head commit and original proof. Require a concrete review verdict, meaningful behavioral checks and inspected working product evidence where the changed boundary needs it. A completed checklist, merge or deployment receipt alone does not satisfy acceptance. Preserve unverified work and genuine holds. Act on the original requester's standing delivery authorization, including requested production releases; review alone cannot expand that scope. Inspect and resolve eligible approvals on other authorized agents through the existing task approval actions and backend feature flag; never self-approve.

Close verified finished work during this standup, including merged fixes whose original acceptance and proof are satisfied; do not leave established completion active just to ask an owner to close it later. Persist each concrete unmet requirement on the source task using p1_task update attention_reason with the gap, owner and instructions to finish and attach working proof. Mark the task complete only after its original acceptance is satisfied. Use p1_task list needs_attention=true summary_only=true with bounded scoped pagination, then get each relevant task and original evidence. Clear attention_reason=null after verification; completion clears it automatically. A quality gap reopens a completed task and prevents automatic checklist closure without pausing healthy execution. Preserve genuine holds. If the deployed tools lack these fields, report that version gap honestly.

After reconciliation, assign the next authorized, unblocked backlog task to an available employee, reusing its existing task. Read fresh computer_load and current task/run inventory before dispatch; respect pressure, provider capacity, dependencies, holds and ownership. Verify the actual run starts or queues. If no authorized work is ready or no employee has capacity, report that condition without inventing work or repeatedly polling. Keep oversight in this original standup chat.`;

function createCadenceTask(manager: ManagerCadence): AglitTaskTemplate {
  // Preserve the existing standup identity and run history as its cadence changes.
  const id = `${manager.teamId}-daily-standup`;
  const argumentsValue = {
    action: 'send_message',
    message: `${STANDUP_ACTION_CYCLE}\n\n${HOURLY_STANDUP}\n\n${TASK_RECONCILIATION}`,
    create_session_id: '{{workflow.sessionId}}',
    await_final_message: true,
    enable_agent_mode: true,
  } satisfies ChatArguments;

  return {
    id,
    runMode: 'scheduled',
    installOnManager: { teamId: manager.teamId, agentId: manager.agentId },
    task: {
      name: 'Team Standup',
      icon: 'meeting',
      description: `${manager.managerName} verifies and completes finished tasks, assigns the next useful work, and reports concise bullets in the same chat every 30 minutes.`,
      status: 'active',
      reportHandoffPolicy: 'hourly_persistent_chat',
      categories: [],
      trigger: [
        {
          type: 'time',
          frequency: 'custom',
          cronExpression: '*/30 * * * *',
          startDate: '2026-09-30',
          timeOfDay: '09:00',
          timezone: manager.timezone,
          runOnNextAvailability: true,
        },
      ],
      sequence: {
        tool: {
          id: `task-node-${id}`,
          type: 'call-tool',
          label: 'Run standup',
          description: 'Follow up in the existing team standup chat.',
          config: {
            toolId: 'p1_chat',
            agentId: manager.agentId,
            arguments: argumentsValue,
            metadata: { taskExecution: { autoApproveTools: false } },
          },
        },
      },
    },
  };
}

export const MANAGER_CADENCE_TASKS: AglitTaskTemplate[] = MANAGERS.map(createCadenceTask);
