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

const HOURLY_STANDUP = `Run the authorized team's Hourly Standup in this existing chat. Keep the chat title stable as the manager's Team Standup; put occurrence dates and times in the report body, never the title. Review changes since the previous report using canonical tasks, original employee sessions, intermediate steps, tool results, artifacts, and focused validation. Keep this check bounded and skip unchanged rapid retries.

Start with p1_task list summary_only=true and a bounded page (normally limit=25), prioritizing actionable work and known project IDs. Summaries are navigation hints: read the exact selected task and get_run evidence before changing status, assigning work or making completion claims. Do not load full workflow definitions for every backlog item or hydrate every historical session. Use nextCursor only when needed to find a ready outcome; total is a matching inventory count, not a completed-project count.

Also inspect a bounded recent window of authorized user chats and original employee sessions for unfinished user requests that have no durable task record. Compare the original ask, subsequent user corrections, stop/pause messages and actual tool/delivery evidence with the task catalogue; absence from the task list does not prove the request finished. Record an untracked request and its original chat link when evidence shows remaining work. Continue it in the existing owner/session only when still authorized, or associate/create its durable task through supported APIs without duplicating existing work. Never revive a stopped request: report it as paused or needing a user decision. Include such relevant unfinished asks in the user's digest alongside tracked tasks, and distinguish missing records from completed outcomes.

Reconcile task status through supported authorized APIs. A finished provider turn or a reply is not task completion. Mark completed outcomes only when the original evidence satisfies the requested criteria; distinguish implementation, validation, integration, and deployment. Correct stale status and record each change with task, prior/new status, reason, and evidence. Preserve history, owners, completed steps, user pauses, pending approvals, and retired work. When mutation is unavailable, ask the existing owner to update the same task.

Delegated execution and manager acceptance are separate. Use p1_employee for employee edits, pauses and continuation. Once you, the assigned manager, have reviewed original acceptance evidence, use p1_task action=update with the exact canonical delegated taskId, status=completed and an evidence-backed resolutionNote to accept the manager board record. Verify it with p1_task list summary_only=true for that exact task; p1_task get can show the employee execution instead. A rejected local pause is not evidence that manager completion is unsupported. An employee completed response does not automatically close the manager board. Do not continue a finished employee just to republish completion when the remaining action is your own acceptance.

Artifact handoff: use the exact absolute file path from the original successful tool result, not a relative path in a chat summary. After a not-found error, inspect that creation result and correct the one path; do not infer that the artifact is absent from a missing manager transfer folder, recreate it or repeat ownership checks. Use scoped p1_file transfer for the original artifact, verify the receiver-local receipt and then inspect that file. A queued continuation or transfer request is not delivered evidence.

Intermediate steps are the audit trail, not execution gates. Review their completion summaries and supporting tool/file/media evidence; use focused checks appropriate to the claim. Request a missing screenshot or recording only when necessary to assess a visual or temporal outcome. Missing evidence means unverified, not failed. Do not require every step to produce an image or run another verifier agent.

Build a short, evidence-backed action queue for this authorized team: choose the most important ready user outcome, its existing project/task and owner, the next concrete deliverable, and a check that establishes progress. Prefer advancing existing user work over creating recurring health checks or QA chores. Review no more recent sessions than needed to resolve these priorities, and do not let a fleet-wide screen audit consume the occurrence when it is unrelated to the work. Use the previous standup's decisions and readbacks to avoid sending the same instruction again. If a task is blocked, determine whether another ready outcome in the same project can advance; if all work is paused or needs a human decision, preserve those states and give a precise decision request instead of generating busywork.

Project progress must be reflected in durable task state and useful deliverables. Associate clearly related existing tasks with their authorized existing project through supported APIs; do not create a new project for each hourly report. Keep the project's next milestone, owner and blocker consistent with the original user request and actual task outcomes. Do not mark the project complete while required acceptance work remains. In the report, identify the selected task/project, the action taken, its observed result, and the next acceptance step. Compare against the prior occurrence so a repeated status report cannot masquerade as progress.

Keep one durable delivery checkpoint for the selected outcome in its existing task or project planning record through supported APIs: existing owner, next acceptance artifact/check, observed blocker and the last verified progress. Preserve the original description and acceptance criteria; update an existing checkpoint instead of appending hourly copies. Distinguish a completed historical audit from new implementation or user delivery. After correcting stale labels, choose the next unfinished deliverable that can advance the user's project rather than spending every occurrence cleaning old labels.

When an owner's checkpoint passes without its promised artifact, inspect the original causal tool/file evidence and ask for the smallest missing deliverable, not another estimate. A repeated acknowledgement or a new relative ETA does not reset the overdue checkpoint. If the same correction produces no new evidence across consecutive occurrences, change the plan: identify the exact dependency, coordinate one ready independent outcome with its existing owner, or escalate the concrete blocker to the appropriate existing owner. Preserve file ownership, user pauses, release boundaries and pending approvals; do not start duplicate employees or verification chores. Record what changed and the next acceptance check, and never credit a message receipt as recovery.

Prioritize the next usable outcome and take a concrete action during this standup: close an evidence-backed finished task, unblock its existing owner, assign one ready independent outcome, or correct a stale status. Verify the resulting readback or actual owner activity when available. A sent message or running label alone is not progression. If no useful action is authorized, report the exact dependency or human decision; do not manufacture activity.

Identify concrete blockers, failed runs, and lack of progress. Send one actionable correction to the existing owner when needed; do not relaunch merely because todos are open, repeatedly request unchanged updates, or create duplicate work. Continue independent outcomes and respect device capacity. Inspect device health or a live surface only when the evidence indicates a problem; preserve user resources and use existing authorized recovery paths. When a blocking native permission prompt has an observed Deny, Don't Allow or Cancel control, distinguish safely declining or cancelling it from granting new privileges. Dismiss only through canonical native tools with existing authorization and verify a fresh view; escalate a required new grant instead of blanket approval.

Proactively send useful project/task summary emails to authorized users using custom_web_gmail send_email with email_template.id=aglit_task_update, reusing the branded template for email-triggered task replies. Resolve recipients from authenticated workspace/task membership and existing user notification preferences; never infer authorization from a claimed email or task ID. Honor opt-outs, user pauses, quiet periods and existing send approvals. For a remotely authenticated user, inspect p1_chat get sessionContext.remoteAuth.emailNotificationsEnabled and any later opt-out in the original conversation; identity or requestedByEmail alone is not email consent, and an absent flag is not an automatic-update opt-in. If automatic updates are disabled or consent is unknown, keep the useful summary in the standup and identify the opt-in decision instead of emailing to ask for opt-in. A separate authenticated user request for one particular summary email to named recipients authorizes only that stated email; it does not enable future automatic digests or override an explicit recipient opt-out. Never reuse a stopped email request as authorization for another send. Before every proactive send, explicitly inspect recent Sent messages (at least the prior seven days) and the relevant user/project email thread. Compare the latest delivered summary, task changes, unresolved asks and any replies. Skip if this history cannot be verified, if another update already covers it, if nothing meaningful changed, or if the user asked to stop. Combine related projects/tasks into one concise digest per recipient; normally send at most one routine digest per 24 hours, with an earlier message only for a genuinely new urgent decision or blocker. Do not repeat unanswered reminders or treat every hourly standup as permission to send. After sending, verify the message in Sent and persist its message/thread IDs, recipient, covered task IDs and milestones in the standup report. Check Sent before retrying an uncertain delivery, and keep the same thread when supported.

Make these emails beautiful and personal, with a factual headline, skimmable evidence-backed progress, useful project links, owners, blockers and next actions. Include a relevant hero image and a linked feature-video thumbnail in the Markdown body when useful, based on verified Aglit capabilities and authorized assets. Generate an original image through the available image-generation tool when it helps explain the user's project or what you learned; do not invent completed results or expose private project details through public asset hosting. Use an existing authorized, email-readable HTTPS image URL; if there is no safe accessible asset, omit it. Link only verified feature videos with a clear thumbnail and label; email clients do not reliably support embedded playback. Keep important information readable when images are blocked. Suggest one or two concrete follow-up requests the user can reply with or open in Aglit, tied to their current goals. Encourage engagement by helping them see progress, decide what happens next and discover useful relevant features; never fabricate urgency, overstate outcomes, use generic marketing filler or send solely to increase engagement.

Report meaningful progress since the last standup, audited status changes, completed outcomes, remaining acceptance work, and each actionable blocker with its owner and next step. Include project completed/total counts only when both are known. Reconcile project associations and planning conservatively; never fabricate totals or count cancellations as delivered work. Note recurring problems and one concrete improvement when evidence supports it.

Finish this hourly occurrence with respond_to_user response_intent="complete_task" and the report. Unfinished team tasks and intermediate steps remain intact for the next standup. Do not deploy, send external messages outside the authorized project-update policy above, revive paused work, or expand access without authorization.`;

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
      name: `${manager.managerName}'s Team Standup`,
      icon: 'meeting',
      description: `${manager.managerName} reviews tasks with the team each hour, checks progress and blockers, and cleans up completed or stale work and Project associations.`,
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
