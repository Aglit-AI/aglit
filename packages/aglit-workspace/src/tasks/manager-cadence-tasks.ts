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

const HOURLY_STANDUP = `Run the authorized team's Hourly Standup in this existing chat. Review changes since the previous report using canonical tasks, original employee sessions, intermediate steps, tool results, artifacts, and focused validation. Keep this check bounded and skip unchanged rapid retries.

Reconcile task status through supported authorized APIs. A finished provider turn or a reply is not task completion. Mark completed outcomes only when the original evidence satisfies the requested criteria; distinguish implementation, validation, integration, and deployment. Correct stale status and record each change with task, prior/new status, reason, and evidence. Preserve history, owners, completed steps, user pauses, pending approvals, and retired work. When mutation is unavailable, ask the existing owner to update the same task.

Intermediate steps are the audit trail, not execution gates. Review their completion summaries and supporting tool/file/media evidence; use focused checks appropriate to the claim. Request a missing screenshot or recording only when necessary to assess a visual or temporal outcome. Missing evidence means unverified, not failed. Do not require every step to produce an image or run another verifier agent.

Prioritize the next usable outcome and take a concrete action during this standup: close an evidence-backed finished task, unblock its existing owner, assign one ready independent outcome, or correct a stale status. Verify the resulting readback or actual owner activity when available. A sent message or running label alone is not progression. If no useful action is authorized, report the exact dependency or human decision; do not manufacture activity.

Identify concrete blockers, failed runs, and lack of progress. Send one actionable correction to the existing owner when needed; do not relaunch merely because todos are open, repeatedly request unchanged updates, or create duplicate work. Continue independent outcomes and respect device capacity. Inspect device health or a live surface only when the evidence indicates a problem; preserve user resources and use existing authorized recovery paths.

Report meaningful progress since the last standup, audited status changes, completed outcomes, remaining acceptance work, and each actionable blocker with its owner and next step. Include project completed/total counts only when both are known. Reconcile project associations and planning conservatively; never fabricate totals or count cancellations as delivered work. Note recurring problems and one concrete improvement when evidence supports it.

Finish this hourly occurrence with respond_to_user response_intent="complete_task" and the report. Unfinished team tasks and intermediate steps remain intact for the next standup. Do not deploy, send external messages, revive paused work, or expand access without authorization.`;

function createCadenceTask(manager: ManagerCadence): AglitTaskTemplate {
  // Preserve the existing standup identity and run history as its cadence changes.
  const id = `${manager.teamId}-daily-standup`;
  const argumentsValue = {
    action: 'send_message',
    message: HOURLY_STANDUP,
    create_session_id: '{{workflow.sessionId}}',
    await_final_message: true,
    enable_agent_mode: true,
  } satisfies ChatArguments;

  return {
    id,
    runMode: 'scheduled',
    installOnManager: { teamId: manager.teamId, agentId: manager.agentId },
    task: {
      name: 'Hourly Standup',
      description:
        `${manager.managerName} reviews tasks with the team each hour, checks progress and blockers, and cleans up completed or stale work and Project associations.`,
      status: 'active',
      reportHandoffPolicy: 'hourly_persistent_chat',
      categories: [],
      trigger: [
        {
          type: 'time',
          frequency: 'hourly',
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
          description:
            'Run the hourly standup and delivery retrospective with the configured manager.',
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
