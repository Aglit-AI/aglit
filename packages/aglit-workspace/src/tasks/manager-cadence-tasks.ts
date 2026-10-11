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

const HOURLY_STANDUP = `Continue the same original standup task/chat every 30 minutes; preserve identity, history, title, schedule and scoped star. Use standing requester authority to dispatch, review, accept and drive authorized delivery through the existing release owner. Do not ask again for generic manager approval. Preserve explicit user holds, account boundaries and repository protections; no self-approval or invented authority. Work explicitly requesting no tools is verified by its actual requested reply, not an added tool requirement.`;

const TASK_RECONCILIATION = `Email updates use Gmail send_email with email_template id aglit_task_update and audit_url from the verified original standup chat. Keep the existing manager-specific subject and authorized recipients. Inspect the rendered update/link and verify the send result; check Sent before an uncertain retry. No meaningful changes means no repetitive email. Unsupported delivery remains an explicit gap, not a plain-text substitute.`;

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
      description: `${manager.managerName} verifies and completes finished tasks, assigns the next useful work, and reports progress and any required requester actions with direct resource links in the same chat every 30 minutes.`,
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
