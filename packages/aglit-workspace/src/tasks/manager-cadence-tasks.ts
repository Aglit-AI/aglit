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

const HOURLY_STANDUP = `Run this authorized team's standup in the existing manager chat. Read the verified previous standup; when appropriate, use supported star controls in the verified user/chat scope to star the current standup and unstar only its predecessor, preserving unrelated user stars and history. Check the supported skill registry for newer guidance and load changed manager skills; reuse unchanged versions. Read aglit-team-standup and the versioned PR/release/visual-proof skills only for the selected outcome. Report verified project/task accepted counts, previous/current percentages and percentage-point deltas; show zero progress and missing baselines honestly. Delegate implementation, validation and delivery to existing employee owners; the manager owns priorities, coordination, review and acceptance. Reconcile bounded original evidence, advance the next user deliverable, verify owner action and report remaining gates. Preserve current user corrections, cadence, pauses, denied actions and release/email holds. No overlapping standup or duplicate worker. Keep the existing chat title stable; occurrence times belong in the report body. Use bounded summary-only task navigation and exact task/run acceptance readbacks. Preserve original artifact paths and transfer receipts; inspect relevant unfinished user asks without reviving stopped work. Standup email is opt-out for the authenticated requesting user: do not require a separate opt-in solely because no consent flag was recorded. Verify account/tenant and recipient, honor explicit opt-outs, emailNotificationsEnabled=false, quiet periods, duplicate coverage, send approvals and current no-email holds. Check recent Sent and the relevant thread before a major verified outcome or material decision email; routine updates stay in chat. Load account-scoped notification personalization and the user's email skill, verify recipient-visible media and Sent readback, and do not claim global skills are per-user storage.`;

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
      name: 'Team Standup',
      icon: 'meeting',
      description: `${manager.managerName} reviews tasks with the team every 30 minutes, checks progress and blockers, and advances reviewed changes through eligible merge and release gates.`,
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
          description:
            'Run the team standup and delivery retrospective with the configured manager.',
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
