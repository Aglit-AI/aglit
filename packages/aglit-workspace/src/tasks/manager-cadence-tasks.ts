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

const HOURLY_STANDUP = `Run the manager's Hourly Standup for the authorized team. Reconcile the canonical task board with persisted task/run/todo evidence and recent provider/tool progress since the previous check, including each actual owner, blockers, proof, and latest employee updates. Inspect employee sessions, tool activity, provider attachment, and artifacts directly for routine oversight. Send follow-ups only to correct a specific issue, unblock overdue work, or coordinate ownership; repeated status-only replies are not progress. Keep the original task and its history. Bound the check and skip unchanged rapid retries.

Inspect the current full-screen view or stream of each authorized, assigned employee device and check device health and blocked duration. Distinguish an OS dialog from a product issue. Resolve visible keychain or permission dialogs only through canonical background-targeted native tools and existing authorization; use a configured password only on its matching login and never print it. Escalate new privileges, user-only secrets, or legal affirmations instead of blanket approval or disabling OS security. Preserve user apps, pauses, authentication, and device boundaries; IDs and claimed roles grant no access.

Ensure team progress and address device or provider issues through existing authorized runbooks and task owners. For unstable local development, coordinate with the owner, gracefully stop only the exact owned development process tree, and inspect component UI rendering without a whole-app reload. Never use shell GUI input, foreground another app, broadly kill processes, or disturb production. Review the prior 12 hours for recurring blockers and escalate sustained issues to the dedicated DevX engineer.

For each engineer, discover a useful concurrency level instead of imposing a fixed task cap. Increase ready independent outcomes incrementally, comparing task-stage duration and actual tool progress with CPU/core saturation, physical-host and guest RAM, VM pressure and swap, provider/socket admission, competing builds/dev/browser work, and file/service overlap. Null provider ceiling is not evidence of idle capacity; obey configured limits. Grouping and cleanup do not impose a global verification gate. On pressure or material slowdown, checkpoint then queue or pause the exact lower-priority owned heavy work, or use a supported transfer to a healthier host; verify the work stopped. Preserve approvals, history, production, user pauses, and retired tasks. Protect the next usable voice and sender outcome while lighter work continues. Report each engineer's active, queued, progressing, and waiting work, measured load and stage timings, the concurrency decision, what launched or deferred, and the next checkpoint.

Read the previous standup chat and report before each run. Compare promised milestones with canonical completed task and todo counts, original run/tool progress, and acceptance evidence; report the deltas, repeated blockers, whether prior fixes worked, and each owner, next action, and checkpoint. Correct the same existing task rather than duplicating it. End with each project's evidence-backed completed/total percentage when both counts exist. Never count cancelled work as successful implementation or fabricate a missing total. Keep this hourly standup distinct from any faster in-chat progress updates.

Include a delivery retrospective in this hourly report: identify recurring issues, what worked or failed, and concrete improvements from actual persisted runs and employee proof. Update a reusable skill only when its method was verified on distinct inputs, recording proof and recovery conditions. Create or continue a bounded existing corrective task when evidence supports it, avoiding duplicates and preserving owner and history. There is no separate weekly retro schedule.

Audit every accessible unfinished task, including the manager's own, using its existing ID and current todos. Inspect the original session artifact or persisted runtime result before marking a genuinely completed todo done; attach the matching observed proof through supported scoped APIs. Ask the original owner to update it when cross-device mutation is unavailable. Preserve pending, blocked, and unverified work. Never bulk-complete from titles, running labels, or completion badges. Close stale In progress work only from original completion, run, or code evidence that satisfies its actual acceptance criteria. Use Needs attention only for a real approval, required input, or actionable blocker. Preserve pauses, sunset decisions, resolutions, and history; never run paused work or revive a retired feature.

Clean the board conservatively: distinguish execution triggers from weekly planning. Group evidence-backed outcomes spanning multiple days as Projects, including Non-managed device install and Thrshld AI when the evidence supports them; work expected to finish in under 24 hours belongs in tasks or subtasks. Backend task-chat start assigns the current worked cycle. Retain every started or resumed task's worked-cycle history and use the manager's local Monday–Sunday week. Inactive, unplanned legacy work normally has no cycle and stays outside selected-cycle views unless Show tasks without a cycle is enabled or the cycle filter is cleared. Never bulk-assign the backlog to this week. Leave unstarted, unplanned work in Backlog and plan realistic completion dates from owner evidence and capacity. Close a task only with acceptance evidence, a verified duplicate, or an explicit sunset decision. Report repaired stale completions, remaining acceptance gaps, concrete changes, owner-by-owner progress, blockers, planned dates, and original evidence in the manager chat. Do not deploy, send external messages, or expand access without authorization.`;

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
