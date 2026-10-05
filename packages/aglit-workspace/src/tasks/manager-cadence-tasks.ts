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

const HOURLY_STANDUP = `Run the authorized team’s standup using aglit-team-standup in this same chat. Count distinct canonical tasks completed in the preceding30minutes, list IDs/names, and distinguish newly started tasks from older active work. Verify and complete accepted canonical tasks. For linked unmerged PRs, reuse current reviews or create missing review tasks as the manager; the original agent may review its own work, then normally merge when authorized and required gates pass. Next distribute five initial actionable assignments total across the team by expertise and capacity, counting active/review work; reuse tasks and adjust workload from progress rather than adding five each run. Send each authenticated requesting user a separate summary of changes to their own authorized tasks: finished count, task IDs/names, newly started work/owners and changed blockers. Use supported recipient-scoped mobile notifications and configured email with verified media or task/PR links; honor opt-outs/holds, skip duplicates and verify each channel. Record an unsupported mobile action honestly. Preserve item-specific holds, pauses and access boundaries. Use existing task/PR links; no cross-task messaging, mailboxes, SCP, copies or artifact transfers for review. Keep one checkpoint and this chat’s30-minute cadence. Reply with3–5 short bullets, at most80 words, leading with outcomes/actions; no tables, heading, date preamble or housekeeping.`;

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
      name: 'Standup',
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
