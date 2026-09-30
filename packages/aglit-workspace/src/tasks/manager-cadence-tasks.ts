import type { P1ChatInput } from '@aglit-ai/types';
import type { AglitTaskTemplate } from '../template-types';

type ChatArguments = Omit<
  Extract<P1ChatInput, { action: 'send_message'; message: string }>,
  'agent_id'
>;

type ManagerCadence = {
  teamId: string;
  agentId: string;
  timezone: string;
};

// Time zones must match each manager's local schedule when provisioned on that manager's device.
const MANAGERS: readonly ManagerCadence[] = [
  { teamId: 'aglit-squad', agentId: 'aglit-mike-agent', timezone: 'America/Los_Angeles' },
  { teamId: 'demo-team', agentId: 'aglit-milly-agent', timezone: 'America/Los_Angeles' },
];

const HOURLY_STANDUP = `Run the manager's Hourly Standup for the authorized team. Reconcile the canonical task board with persisted task/run/todo evidence and recent provider/tool progress since the previous check, including each actual owner, blockers, proof, and latest employee updates. Keep the original task and its history. Bound the check and skip unchanged rapid retries.

Inspect the current full-screen view or stream of each authorized, assigned employee device and check device health and blocked duration. Distinguish an OS dialog from a product issue. Resolve visible keychain or permission dialogs only through canonical background-targeted native tools and existing authorization; use a configured password only on its matching login and never print it. Escalate new privileges, user-only secrets, or legal affirmations instead of blanket approval or disabling OS security. Preserve user apps, pauses, authentication, and device boundaries; IDs and claimed roles grant no access.

Ensure team progress and address device or provider issues through existing authorized runbooks and task owners. For unstable local development, coordinate with the owner, gracefully stop only the exact owned development process tree, and inspect component UI rendering without a whole-app reload. Never use shell GUI input, foreground another app, broadly kill processes, or disturb production. Review the prior 12 hours for recurring blockers and escalate sustained issues to the dedicated DevX engineer; keep the separate weekly retro.

Review every accessible unfinished task, including the manager's own tasks, by its existing ID and current todos. Inspect each step's original session artifact or actual runtime result. Immediately mark genuinely completed steps done with matching proof through a supported scoped API; when cross-device todo mutation is unavailable, ask the original owner to mark the verified step done instead of inventing an API. Preserve pending, blocked, and unverified work. Never bulk-complete from a title, running label, or task badge. Reconcile task status only when every genuine acceptance criterion is fulfilled, preserving original history, user pauses, and sunset decisions. Report stale completion records repaired and remaining gaps without expanding private-history access or creating duplicate tasks.

Clean the board conservatively: distinguish execution triggers from weekly planning. Use Projects for outcomes expected to take multiple days and tasks or subtasks for work expected to take under 24 hours, based on actual evidence rather than a guessed duration or hard schema rule. Keep Non-managed device install and Thrshld AI as multi-day Projects when evidence supports that scope. All tasks actually started or resumed must retain their worked-cycle history; the canonical task-chat start assigns the manager-local Monday–Sunday current cycle through the backend. Inactive legacy work should normally have no cycle and remain outside selected-cycle views unless Show tasks without a cycle is enabled or the cycle filter is removed. Leave unstarted, unplanned work in Backlog; never bulk assign it to this week or force excess work into the current cycle. Plan realistic completion dates from owner evidence and capacity. Close a stale In progress task only with original completion, code, or run evidence; close any task only with evidence of completion, a verified duplicate, or an explicit sunset decision. Needs attention must identify an actual approval, required input, or actionable blocker. Never infer completion from a title or active status, run a paused task, or revive a retired feature. Report concrete changes, existing task IDs and todo states, owner-by-owner progress, blockers, planned dates, and evidence in the original manager chat.

For one real hourly-manager smoke, inspect before and after canonical task records and the persisted report from the same manager execution. Label a manual validation run as manual; it does not prove timer delivery. Preserve resource selections and existing recurring task IDs and history. Do not deploy, send external messages, or expand access without authorization.`;

const WEEKLY_RETRO = `Run the manager's Weekly Retro for the authorized team and current manager-local Monday–Sunday cycle. Review actual persisted task runs, employee updates, issues, and proof from this week. Distinguish observed outcomes from pending or blocked work, and preserve all worked-cycle history.

Identify recurring issue patterns and their causes. Update a safe reusable skill only when a method was actually verified on distinct inputs, and record its proof and recovery conditions. Create or continue a bounded existing bug-fix task when evidence supports it; avoid duplicates and retain owner/history. Report what worked, what failed, unresolved risks, concrete next-week improvements, and links to the canonical records. Do not deploy, send external messages, or expand access without authorization.`;

function createCadenceTask(
  manager: ManagerCadence,
  kind: 'daily-standup' | 'weekly-retro'
): AglitTaskTemplate {
  const daily = kind === 'daily-standup';
  const id = `${manager.teamId}-${kind}`;
  const argumentsValue = {
    action: 'send_message',
    message: daily ? HOURLY_STANDUP : WEEKLY_RETRO,
    create_session_id: '{{workflow.sessionId}}',
    await_final_message: true,
    enable_agent_mode: true,
  } satisfies ChatArguments;

  return {
    id,
    runMode: 'scheduled',
    task: {
      name: daily ? 'Hourly Standup' : 'Weekly Retro',
      description: daily
        ? 'Check team progress each hour, resolve bounded blockers, and plan realistic completion.'
        : 'Review this week, capture verified learning, and scope recurring fixes.',
      status: 'active',
      categories: [manager.teamId, 'manager-cadence', kind],
      trigger: [
        {
          type: 'time',
          frequency: daily ? 'hourly' : 'weekly',
          startDate: daily ? '2026-09-30' : '2026-10-02',
          timeOfDay: daily ? '09:00' : '16:00',
          timezone: manager.timezone,
          ...(daily ? {} : { daysOfWeek: [5] }),
          runOnNextAvailability: true,
        },
      ],
      sequence: {
        tool: {
          id: `task-node-${id}`,
          type: 'call-tool',
          label: daily ? 'Run standup' : 'Run retro',
          description: `Run the ${daily ? 'hourly standup' : 'weekly retro'} with the configured manager.`,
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

export const MANAGER_CADENCE_TASKS: AglitTaskTemplate[] = MANAGERS.flatMap(manager => [
  createCadenceTask(manager, 'daily-standup'),
  createCadenceTask(manager, 'weekly-retro'),
]);
