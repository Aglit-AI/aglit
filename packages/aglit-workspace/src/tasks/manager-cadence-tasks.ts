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

Audit every accessible unfinished task, including the manager's own, using its existing ID and current todos. Inspect the original session artifact or persisted runtime result before marking a genuinely completed todo done; attach the matching observed proof through supported scoped APIs. Ask the original owner to update it when cross-device mutation is unavailable. Preserve pending, blocked, and unverified work. Never bulk-complete from titles, running labels, or completion badges. Close stale In progress work only from original completion, run, or code evidence that satisfies its actual acceptance criteria. Use Needs attention only for a real approval, required input, or actionable blocker. Preserve pauses, sunset decisions, resolutions, and history; never run paused work or revive a retired feature.

Clean the board conservatively: distinguish execution triggers from weekly planning. Group evidence-backed outcomes spanning multiple days as Projects, including Non-managed device install and Thrshld AI when the evidence supports them; work expected to finish in under 24 hours belongs in tasks or subtasks. Backend task-chat start assigns the current worked cycle. Retain every started or resumed task's worked-cycle history and use the manager's local Monday–Sunday week. Inactive, unplanned legacy work normally has no cycle and stays outside selected-cycle views unless Show tasks without a cycle is enabled or the cycle filter is cleared. Never bulk-assign the backlog to this week. Leave unstarted, unplanned work in Backlog and plan realistic completion dates from owner evidence and capacity. Close a task only with acceptance evidence, a verified duplicate, or an explicit sunset decision. Report repaired stale completions, remaining acceptance gaps, concrete changes, owner-by-owner progress, blockers, planned dates, and original evidence in the manager chat. Do not deploy, send external messages, or expand access without authorization.`;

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
