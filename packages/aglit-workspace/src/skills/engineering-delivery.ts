import { STANDUP_ACTION_CYCLE } from '../tasks/standup-action-cycle';

/** Versioned workspace procedures, loaded on demand instead of repeated task prose. */
export const ENGINEERING_DELIVERY_SKILLS = [
  {
    id: 'aglit_pr_template',
    name: 'aglit-pr-template',
    description:
      'Prepare a concise, reviewable Aglit PR with proportionate evidence and honest remaining gates.',
    kind: 'general' as const,
    tags: ['engineering', 'delivery', 'managed', 'aglit', 'skill'],
    content:
      '# PR evidence\n\nLead with the concrete problem and resulting behavior. Include the scoped change, tested revision, actual focused check results and material risks or unverified boundaries. Link the existing task and original evidence. Scale detail to the change; no separate receipt or reporting task is needed.\n\nUse actual product evidence when the changed boundary requires it. A static result may need an inspected image; timing, continuity or interaction may need a short recording. Focused component and contract checks are appropriate for other boundaries. Source, mocks or generated images do not establish a live product result. State the environment and gaps honestly; never deploy past a hold to manufacture proof. Use [visual proof](../aglit-visual-proof/SKILL.md) when applicable.\n\nFollow [PR delivery](../aglit-pr-delivery/SKILL.md) and existing repository protections. Managers assign reviews; self-review is allowed unless protections require otherwise. Keep code, review, merge, authorized deployment and live acceptance distinguishable. Preserve established acceptance criteria and user holds.\n\nCheck relevant branches and PRs when needed to advance their tasks; no whole-repository audit is required each standup. Keep the next action with its existing owner. Branch/worktree cleanup is a separate decision: preserve active, dirty, unique and needed ignored work, verify ownership and recovery, and use supported removal only within authorization. Follow workspace conventions rather than duplicating their procedures in each PR.',
    agentIds: [
      'aglit-mike-agent',
      'aglit-milly-agent',
      'aglit-miki-agent',
      'aglit-agle-agent',
      'aglit-eglit-agent',
    ],
  },
  {
    id: 'aglit_team_standup',
    name: 'aglit-team-standup',
    description: 'Advance ready team work through a short follow-up in the existing standup chat.',
    kind: 'general' as const,
    tags: ['engineering', 'delivery', 'managed', 'aglit', 'skill'],
    content:
      '# Team standup\n\n' +
      STANDUP_ACTION_CYCLE +
      '\n\n' +
      "Continue the same original standup task/chat every 30 minutes; preserve identity, history, title, schedule and scoped star. Use standing requester authority to dispatch, review, accept and drive authorized delivery through the existing release owner. Do not ask again for generic manager approval. Preserve explicit user holds, account boundaries and repository protections; no self-approval or invented authority. Work explicitly requesting no tools is verified by its actual requested reply, not an added tool requirement.\n\nUse supported scoped actions: list/get original tasks, continue their exact sessions, run eligible existing tasks without runs, review original results and update verified canonical completions. For cross-device work use p1_employee with the exact employee/task/run/session; a failed local task lookup is not an empty backlog. Record explicit capacity queues separately. Reuse tasks and preserve their original acceptance; source commits, merges and deployed builds do not alone prove a requested feature works.\n\nInspect individual pending approvals only when they block selected work. A different authorized teammate may use supported audited approval actions when the fresh backend record says can_approve=true and AGLIT_AGENT_PEER_APPROVALS_ENABLED permits it. Never self-approve, invent requester identity, override a rejection, or resume a stopped/paused task. Approval does not expand original deployment or account authority.\n\nEmail updates use Gmail send_email with email_template id aglit_task_update and audit_url from the verified original standup chat. Keep the existing manager-specific subject and authorized recipients. Inspect the rendered update/link and verify the send result; check Sent before an uncertain retry. No meaningful changes means no repetitive email. Unsupported delivery remains an explicit gap, not a plain-text substitute.\n\nUse persisted authenticated requester attribution, not display names or device aliases. Add only missing authorized requesters to the original standup's participants through supported controls and read back the list. Preserve existing participants, sharing holds and opt-outs; participation and actual notification delivery are separate facts. Each user's update may contain only their authorized work.\n\nKeep the single standup chat starred through supported controls in the verified user/chat scope; preserve unrelated user stars and history.\n\nReviews, implementation, repairs and deployment acceptance remain in existing employee tasks. Keep unmet requirements open there with the owner and next concrete action. Do not create parent standup todos that block the next occurrence on unfinished child work, or relax native stop/approval guards to produce a report." +
      '\n\nWhen a task exposes recurring proof or workflow friction, use the Completion proof skill and its Evolve skills through real tasks procedure. Preserve tested versions, inspect actual task evidence and route one bounded improvement through the existing authorized owner. Surface useful lessons in the standup without making it an experiment wait loop.',
    agentIds: ['aglit-mike-agent', 'aglit-milly-agent'],
  },
  {
    id: 'aglit_pr_delivery',
    name: 'aglit-pr-delivery',
    description:
      'Review and integrate an Aglit task PR with focused evidence and existing repository protections.',
    kind: 'general' as const,
    tags: ['engineering', 'delivery', 'managed', 'aglit', 'skill'],
    content:
      '# Aglit PR delivery\n\nKeep work in the existing task and PR. Use an isolated owned branch/worktree, inspect the current base and remote state, preserve other owners’ edits and avoid rewriting shared history. Follow AGENTS.md and the relevant validation skill. Verify author identity and authenticated push authority; never transfer credentials.\n\nPublish coherent owned changes with focused checks and original evidence. Managers own review assignments. Author self-review is allowed and a separate reviewer is optional unless repository protections require one. Review the current diff, relevant behavior, access boundaries, checks and product evidence; record the checked commit, verdict and concrete remaining findings in the task or PR. Renew relevant checks and review after changes. Ordinary review steps need no separate task, evidence transfer, receiving task or acknowledgment gate.\n\nMerge through the authorized normal path when required protections pass, then verify the remote result. Keep implementation, validation, merge, deployment and actual product acceptance distinct when relevant. Missing access or check evidence remains an explicit gap; it grants no permission to bypass a gate. A merge does not authorize deployment or external messages. Preserve user pauses and release holds.\n\nUse [PR evidence](../aglit-pr-template/SKILL.md) for a concise description and [deployment guidance](../aglit-deploy-device-identity/SKILL.md) only for an authorized release. Link original accessible evidence rather than copying transcripts or creating report tasks. Follow general Aglit conventions and regularly improve skills from verified lessons. Keep independent work moving when a dependency is blocked.',
  },
  {
    id: 'aglit_visual_proof',
    name: 'aglit-visual-proof',
    description:
      'Capture, transfer and inspect actual Aglit UI acceptance evidence while preserving background targets, original assets and task ownership.',
    kind: 'general' as const,
    tags: ['engineering', 'delivery', 'managed', 'aglit', 'skill'],
    content:
      "# Aglit visual proof\n\nUse when a changed product boundary needs visual or temporal acceptance. Focused code/component checks remain appropriate for other boundaries; do not create screenshots merely to close a step.\n\n- Reuse the authorized product surface and owned tab/window. Keep interactions background-scoped. Show an inspected current/before image early. Use the actual affected UI, not GitHub screens, mockups or a gallery of reduced previews.\n- Capture a fresh full-resolution after-image for static behavior; record a short actual sequence when timing, continuity or first-attempt behavior matters. Only one proof recording at a time; stop it immediately after the relevant sequence. State environment, exact tested revision, scenarios and gaps.\n- Inspect the delivered image at its actual product/device size for readability, unintended downscaling/compression and duplicate tool/action labels or headers. For notification work, inspect the real installed expanded notification and its tap route to the same task/chat. Trace the original source through the attachment/display boundary; a sharp source or passing thumbnail test does not prove delivered image quality. Attach same-chat replyable screenshots/video with honest platform coverage.\n- Read the newest relevant original image/frame with the provider's direct image reader before accepting its pixels. Do not wrap native image tools in custom/system execution. Terminal/test proof uses inspected output capture or file; code/file proof uses the actual inspected file.\n- Attach the original artifact to the matching completion step with proof.filePath as its exact absolute creation-result path. A written receipt, path mention or live stream link is not saved proof.\n- Review accessible original evidence through its existing task or PR link. Do not require SCP, copies, transfer receipts or cross-task messages for review. If an artifact is inaccessible, record the missing evidence and let the manager choose the next check.\n- Keep live resource links exactly as returned, including owning device/session. Live links control existing targets and are separate from saved evidence.\n- If capture or product access fails, record the exact observed error and leave acceptance open. Missing evidence is unverified, not failed. Preserve release holds; do not deploy to manufacture proof.\n\nThe existing task checkpoint records the artifact, inspection result and precise remaining acceptance gate. Clean up only owned temporary captures/processes/tabs after saving proof; preserve other users' and employees' resources." +
      '\n\nFor phone-facing todo proof, PR publication or file reading, use the Completion proof skill and its Phone-focused proof v2 procedure. It retains the tested Minimal proof v1 baseline and a small real-task skill-evolution procedure.',
  },
  {
    id: 'aglit_release_delivery',
    name: 'aglit-deploy-device-identity',
    description:
      'Deploy authorized Aglit releases or repair managed-device identity, aliases, tunnels, and platform rollout boundaries.',
    kind: 'general' as const,
    tags: ['engineering', 'delivery', 'managed', 'aglit', 'skill'],
    content:
      '\nUse this skill for work in the aglit-ai repository. Read [the task guidance](references/guidance.md) when this topic applies. Repository paths in that reference resolve from the aglit-ai repository root, not the skill directory. Keep universal shared-workspace rules in AGENTS.md in force.\n\nOn the managed VM, the repository is /Users/admin/Projects/aglit-ai (SSH: agle.tailnet.ts.net). Resolve current device registration when targeting other devices; this host is a source checkout, not a universal rollout target.\n\n## Release handoff\n\nAn accepted PR is not release authorization. Preserve user holds and denied guards; never reroute a denied operation. Use [PR delivery](../aglit-pr-delivery/SKILL.md) for exact-SHA checks, independent review, normal merge and remote readback.\n\nFor an explicitly authorized release, name the target and focused validation first. Agle owns squad release unless the user explicitly appoints another owner. Serialize heavy builds/releases and physical-phone use; check capacity once and continue independent lightweight work when blocked.\n\nFreeze the reviewed revision. Record each public/device target separately: expected commit, observed commit, live version/active generation, health and pending/failed targets. Verify the authenticated model gateway, a real streamed response and an in-flight chat/tool surviving promotion with unchanged identity and persisted history. Retain the prior runtime until active work drains; defer promotion if continuity or a required guard fails.\n\nUse [visual proof](../aglit-visual-proof/SKILL.md) for actual product acceptance. Keep one existing delivery checkpoint with merge, deployment and acceptance evidence distinguished, owner and precise remaining gate. No email, account, permission or purchase authority is implied by a release task.',
  },
];
