import { ROOT_TASK_CONTEXT_GUIDANCE, ROOT_WORKTREE_GUIDANCE } from '@aglit-ai/root-workspace';

/** Shared coding workflow: reduce waiting and repeated checks without relaxing acceptance. */
export const FOCUSED_CODING_SKILL = {
  id: 'focused_coding_delivery',
  name: 'Implement and verify coding tasks efficiently',
  description:
    'Implement Aglit coding tasks with scoped inspection, focused serial tests, reused local dev, and inspected product evidence; avoid repeated schema reads and self-polling.',
  kind: 'general',
  tags: ['coding', 'implementation', 'testing', 'development', 'performance', 'review'],
  content: [
    'Use the existing assigned task and an isolated task branch/worktree from an explicit base. Read prepare_worktree before checkout, install or build; no initial full checkout. Record the owner and path; isolate writable generated/build outputs and task ports. Keep master for reviewed integration, preserve existing dirty/staged work, and never copy production credentials or device identities. Read AGENTS.md and the relevant repository runbook once, inspect current owned changes and upstream work, then define the smallest observable behavior to change and the checks that will prove it. Preserve concurrent edits. Managers assign independent outcomes and file ownership; do not make several employees independently reproduce, implement, or validate the same change.',
    ROOT_TASK_CONTEXT_GUIDANCE,
    'Batch independent repository searches and reads by symbol and exact paths before editing. Use the registered action schemas; consult view_action_input_schema only when required by a runbook, when an action is not registered with its details, or when a validation error identifies a missing contract. Retain that schema for the task instead of fetching it before each call. A completed tool result needs no extra wait or second read merely to confirm it completed. Read a referenced large result only when a needed fact was omitted.',
    'Do not repeatedly poll your own task with get_run while already executing it. The manager observes your existing task and receives your normal progress/completion reports. Use a bounded wait only for an actual unfinished command, dependency, employee, or requested condition; inspect new output or a state change. Never wait for your own completion, a manager acceptance you have not requested, or a completed artifact. Report a real unavailable decision or access path precisely and keep independent work moving.',
    'Choose tests by changed behavior, not by the size of the repository. Read the validation action below before running checks. Reuse a healthy local dev stack and its authenticated surface. Start with focused behavioral/component tests and modular checks. Full-app E2E is not a default coding completion gate. Use targeted product/device evidence when the changed native, auth, transport or visual boundary requires it, and report any unverified boundary separately. After relevant checks pass, do not repeat them without a new change, failure, or unresolved concern. Stop only task-owned temporary processes after saving evidence.',
  ].join('\n\n'),
  actions: [
    {
      id: 'prepare_worktree',
      name: 'Prepare a bounded worktree and resource budget',
      description: 'Plan sparse materialization, dependencies, concurrency and safe task-owned cleanup.',
      tags: ['worktree', 'storage', 'resources'],
      content:
        ROOT_WORKTREE_GUIDANCE,
    },
    {
      id: 'review_pr',
      name: 'Review PR quality at an exact SHA',
      description: 'Inspect an assigned PR revision and return an evidence-backed quality verdict.',
      tags: ['review', 'quality', 'security'],
      content:
        'Work in the separate reviewer task assigned for this PR and exact SHA; reuse it rather than creating a duplicate PR/SHA review. Prefer another existing employee as reviewer. Read relevant existing project chat requirements, acceptance, decisions, blockers and prior findings through authorized access before review. Inspect the complete diff, ancestry and conflicts, feature correctness, targeted regression test results, acceptance/UI evidence for affected behavior, and security/access boundaries. Return an explicit pass or request-changes verdict with exact SHA, inspected evidence, findings and remaining gates; link the concise outcome back to project chat without secrets or unrelated context. A receipt or completed review task alone is not quality evidence. Changed SHA requires renewed relevant review and a recorded superseded verdict. Keep unrelated work moving while a review is blocked; preserve enforced protections and release holds.',
    },
    {
      id: 'validate_change',
      name: 'Validate a coding change',
      description: 'Select and run the smallest checks that prove the changed behavior.',
      tags: ['tests', 'typecheck', 'local-dev'],
      content: [
        'Select the existing focused test file that exercises the changed contract or previously observed failure. In aglit-ai, run pnpm test:focused -- <exact-test-file>. Run files serially on a shared device. For finite builds/type checks, use node scripts/dev/low-resource-run.js -- <command>; do not bypass its resource admission or start competing equivalent checks. While a required check is running, inspect the diff or prepare the actual product verification rather than repeatedly requesting unchanged terminal output.',
        'Use the relevant incremental type check from the repository development-validation skill: desktop API, desktop UI, Electron, shared types, or web app. Do not run unrelated packages or whole suites. Expand only if a focused failure, cross-surface change, explicit request, or release gate justifies it. Document pre-existing failures separately from the change; do not weaken checks or rewrite unrelated code to obtain green output.',
        'Focused behavioral/component checks can complete a coding task. Exercise the changed journey on the canonical authenticated local surface only when the affected boundary requires it, reusing a healthy stack that serves the intended commit. HMR covers API/UI/tool code; Electron main/preload changes require one deliberate restart. Inspect the resulting UI/file/output, attach its exact original proof to the matching todo, and keep unverified acceptance open. Preserve tool previews, unknown-field rejection, authorization, and per-action evidence.',
      ].join('\n\n'),
    },
    {
      id: 'handoff_change',
      name: 'Handoff a verified change',
      description: 'Send one coherent commit, check results, and original evidence to the manager.',
      tags: ['commit', 'evidence', 'manager'],
      content:
        'Review the final owned diff and publish the complete dependency chain from your isolated branch as a draft PR with exact head SHA through supported GitHub API/CLI. Do not require splitting a mixed PR. The manager reviews that SHA, names one conflict resolver, and requires focused checks and review on the final SHA before normal protected merge. Preserve repository protections and release holds. Transfer the smallest required original evidence together using p1_file transfer files, with unique names, to the originating manager session. Return the commit, changed behavior, exact checks, inspected proof paths/receipts, and any remaining acceptance gap. Reuse this task for corrections. The manager reviews the delivered proof once and asks for a targeted repair; neither party rebuilds unchanged code or re-creates proof just to make another status report.',
    },
  ],
} as const;
