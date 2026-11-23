{
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ROOT_CODING_SKILL = void 0;
const root_workspace_1 = require("./guidance.cjs");
/** Shared coding workflow: reduce waiting and repeated checks without relaxing acceptance. */
exports.ROOT_CODING_SKILL = {
  "id": "focused_coding_delivery",
  "name": "Implement and verify coding tasks efficiently",
  "description": "Finish an assigned coding outcome with focused checks and original evidence.",
  "kind": "general",
  "tags": [
    "coding",
    "implementation",
    "testing",
    "development",
    "performance",
    "review"
  ],
  "content": "Work in the existing task. Follow AGENTS.md and the relevant skill; preserve other owners’ work and follow the repository's checkout/branch convention. For an Agentic Dev Swarm, use its shared dev-swarm branch and proof workflow. Implement the smallest useful change, run focused checks, and record results and remaining blockers in the task. Improve reusable skills from verified lessons.",
  "actions": [
    {
      "id": "prepare_worktree",
      "name": "Prepare the authorized workspace",
      "description": "Preserve other work and isolate generated output.",
      "tags": [
        "worktree",
        "resources"
      ],
      "content": "Use the existing authorized checkout and repository branch convention; create a worktree only when authorized; preserve dirty and staged work. Materialize only needed paths, reuse immutable dependencies, isolate generated outputs and respect shared resource admission."
    },
    {
      "id": "review_pr",
      "name": "Review a change",
      "description": "Assess the current change and evidence.",
      "tags": [
        "review",
        "quality",
        "security"
      ],
      "content": "Managers assign reviews; self-review is allowed unless protections require otherwise. Inspect the current diff, focused checks and relevant product evidence. Record the verdict and concrete findings in the existing task or PR."
    },
    {
      "id": "validate_change",
      "name": "Validate a coding change",
      "description": "Prove the changed behavior with proportionate checks.",
      "tags": [
        "tests",
        "typecheck"
      ],
      "content": "Use the smallest behavioral test and relevant modular check. Run serially through the repository resource guard. Use actual product/device evidence when the changed boundary needs it. Report unverified results honestly and stop owned temporary processes."
    },
    {
      "id": "handoff_change",
      "name": "Record and publish a verified change",
      "description": "Keep original results with the task and PR.",
      "tags": [
        "commit",
        "evidence"
      ],
      "content": "Commit coherent owned changes and publish through the repository's branch/PR convention with focused check results and original evidence. For an Agentic Dev Swarm, update the rolling dev-swarm PR with a concise task-linked before/after proof comment and inspect its attachments before calling it delivered. Keep them in the implementation task; no copied receipts, separate receiving task or manager acknowledgment is needed. Respect repository protections and separately authorized deployment."
    }
  ]
};
exports.ROOT_CODING_SKILL.content += "\n\n" + root_workspace_1.ROOT_COMMIT_GUIDANCE;
exports.ROOT_CODING_SKILL.actions.find(action => action.id === "review_pr").content += "\n\n" + root_workspace_1.ROOT_COMMIT_GUIDANCE;

}
{
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ROOT_DEVICE_MANAGEMENT_SKILL = void 0;
const root_workspace_1 = require("./guidance.cjs");
/** Code-owned workspace skill; inherited by all employees, with procedures loaded on demand. */
const chromeMemoryHint = 'If Chrome is using much of the device memory, discard unused task-owned tabs with saved work. Chrome keeps the tabs open and reloads them on return. Leave active tabs and tabs owned by others alone. Recheck memory pressure before delegating more work.';
exports.ROOT_DEVICE_MANAGEMENT_SKILL = {
    id: 'employee_device_recovery',
    name: 'Debug and recover employee devices',
    description: 'Recover employee device health, resource pressure and runtime failures, including same-team Mac or Windows VM restart requests when guest tools are unavailable.',
    kind: 'general',
    tags: [
        'employee',
        'manager',
        'device',
        'runtime',
        'CPU',
        'terminal',
        'Chrome',
        'Tart',
        'Hyper-V',
        'health',
        'restart',
        'recovery',
    ],
    content: [
        'Own the recovery and the unfinished deliverable. Read the matching procedure below, inspect the assigned device through already-authorized supported direct read-only access (including SSH) before requesting copied terminal output; confirm the owning runtime and bounded source/log/test paths. This grants no new hosts, credentials or persistent access and cannot bypass denied routes or home Git-edit restrictions. Keep runtime identification and blocked diagnostics separate from independent Speak fixes, invitation acceptance and other merge candidates. Then make the smallest justified repair within the user’s authorization, and verify actual work resumes. Continue healthy assignments meanwhile; reclaim or reassign bounded unfinished work if recovery stalls. Preserve the original task, evidence, and explicit pauses. Do not ask the user to perform routine diagnostics or foreground an app that supported tools can inspect.',
        'A green HTTP endpoint proves a server answered, not that tools or providers work. A running badge proves neither progress nor completion. Record the exact failing operation, device, generation, task/session, time, and error code. After repair, repeat that operation and check a new meaningful artifact or task milestone. Report unresolved causes honestly; a restart is recovery, not proof of prevention.',
        'If a localhost tool transport reports a response deadline or ECONNRESET, distinguish an unknown delivery outcome from a recorded still-running execution. Inspect the exact returned toolExecutionId through view_tool_result; if no record exists, diagnose admission/routing instead of repeatedly waiting on the closed request. Never resend a task mutation solely because its HTTP response was lost. A capacity read or green alias alone does not establish that this request reached the owning API. Preserve explicit pauses and continue independent healthy work while recovering the original operation.',
        'For source validation on a local dev runtime, use the checkout runbook and typed localhost SDK with configPath set to that owning runtime’s actual published ipc/sdk-ipc.json. An environment base URL does not override the endpoint in a published config. Verify the nonsecret endpoint, generation and intended dev userData before any mutation. Do not fabricate an IPC config, copy production credentials, or silently fall back to the packaged API when dev is unavailable.',
        'Use stop-local-dev when development servers or watchers block progress. Use resource-pressure for high CPU, growing process counts, or fork/EAGAIN failures. Use restart-managed-vm when an enrolled same-team Mac or Windows VM is unresponsive and guest tools cannot run. Use managed-mac-startup for startup diagnosis. Use tool-packaging when a custom tool reports a missing module. Read only the relevant procedure. Do not reset credentials, weaken tool validation, change signing/TCC identity, kill unrelated work, or invent a new transport to bypass a broken contract.',
    ].join('\n\n'),
    actions: [
        {
            id: 'restart-managed-vm',
            name: 'Restart an unresponsive employee VM',
            description: 'Request host-side recovery of an enrolled same-team VM when guest tools are unavailable.',
            tags: ['device', 'health', 'recovery', 'restart', 'VM', 'Tart', 'Hyper-V'],
            content: [
                'Read the installed p1_employee schema. Resolve the exact employee from the authorized roster and confirm explicit same-team membership and a managed VM target. All team employees may request recovery; a claimed manager role or shared workspace alone grants no access. Preserve the original task, checkpoints and explicit user pauses. Inspect available recent task/session and health evidence. Restart interrupts every task and user session on that guest; do not restart a healthy busy VM as cleanup. If the guest is unresponsive, unknown live activity is not idle: record that limitation and use only the authorized recovery scope and normal tool approval.',
                'From a serving employee in that same team, call p1_employee with action restart_vm, the target employee_id, and a stable request_id for that recovery attempt. Agent Settings → Equipment → Restart VM invokes this same tool through a serving teammate. The target guest does not need to respond. If the installed action is absent, report the serving generation and unavailable action; do not fabricate another socket, shell transport or credential.',
                'The physical host makes outbound HTTPS checks to the public Aglit backend every 60 seconds using the VM’s existing device ID and device key. No public host tunnel, persistent socket or second key is required. The enrolled host configuration limits execution to stopping and starting the bound VM. Reusing the device key intentionally shares device authentication; it does not create a distinct restart-only cryptographic identity. Never disclose the key or expose a general host command endpoint.',
                'Queued means a durable request exists, not that the VM restarted. Expect up to one minute before an available host sees it, plus stop/start time. Requests expire after five minutes, with a five-minute admission cooldown and 24-hour idempotency history. Retry an uncertain request with the same request_id; do not create multiple restart requests. Respect pending approval rather than resubmitting it. The host persists its attempt before disruption and never repeats the same delivered request after a lost acknowledgement. An interrupted uncertain attempt reports failed instead of automatically restarting again.',
                'Polling and managed deployment share ~/.aglit-vm-recovery/operation.lock. A lock skips polling and prevents concurrent hypervisor changes. Never steal it based only on age. If recovery remains queued, inspect the owning host through existing authorized access: scheduler, network, enrolled config and lock. Remove a stale lock only after verifying its former poll/deploy process is stopped. A powered-off, asleep or disconnected physical host cannot recover through polling; report that concrete limitation rather than claiming an immediate restart.',
                'restart_started proves the hypervisor reported the same enrolled VM running, not that the agent recovered. After it returns, check the stable device alias, registered identity, guest terminal/file operation and the original failing tool/provider. Verify other host VMs remain running. Record fresh actual progress in the original task and resume only authorized unfinished work; preserve user pauses. failed or expired requires diagnosis and a new explicitly intended recovery attempt, not an automatic reboot loop. Production rollout of this capability requires separate release authorization.',
            ].join('\n\n'),
        },
        {
            "id": "discover-current-work",
            "name": "Find employee work and exact tasks",
            "description": "Read authorized current work and canonical task ownership without delegation receipts.",
            "tags": [
                "employee",
                "tasks",
                "ownership",
                "discovery"
            ],
            "content": "Read the installed p1_employee schema first. Use list_tasks with view current_work for one fair overview of every authorized workspace employee. Inspect each owner availability and run_is_active; an active task label, stale lease, offline runtime or unknown result never proves running or idle. For an exact ticket or UUID, use list_tasks search, then the returned next_read with employee_id and read_task true. Preserve canonical task, owner, device, agent, run and chat identifiers and use only the returned supported route. Continue existing work in its owning authenticated runtime; discovery does not grant manager lifecycle authority. Claimed IDs, other workspaces and revoked roster entries grant no access. If the installed action is unavailable, record the runtime generation and observed schema rather than inventing a plural tool alias, scraping provider state or starting a replacement task."
        },
        {
            id: 'balance-work',
            name: 'Balance work before dispatch',
            description: 'Allocate work using fresh device load and verified task ownership; pause conflicts before transferring work.',
            tags: ['manager', 'capacity', 'priority', 'conflict', 'pause'],
            content: [
                'Before assigning a costly build, test, browser batch or implementation, read computer_load for candidate employees. Use fresh CPU/core, memory, socket and active-provider measurements plus the current task/run inventory. An available snapshot means the read succeeded, not that the laptop is idle or healthy. Null provider slots mean no configured ceiling; missing measurements and truncated inventories remain unknown. Use resource_pressure.pressured and its measured thresholds to recognize saturation. Do not keep adding work to a pressured or unresponsive device.',
                chromeMemoryHint,
                'Separate independent work from actual conflicts: the same files or shared checkout, browser profile/portal session, development listeners, deployment target, or equivalent build/test can need one owner even on a lightly loaded laptop. Inspect the named active tasks and exact runs; do not infer conflicts from task titles alone or stop every task on the device. Pick the highest-priority critical-path owner and send disjoint work to another healthy employee. If lower-priority conflicting work must wait, preserve its task, artifacts and continuation context, pause that exact run through the registered employee action within existing authority, and verify provider activity stopped before reassignment. Respect explicit user pauses and coordinate across managers rather than silently overriding their priorities.',
                'When several projects compete for the same checkout, build, or release path, finish one smallest useful deliverable before advancing the others. Retain disjoint work on healthy devices. Choose from the user’s latest priorities; if equally important outcomes compete, ask the user which should go first while continuing the known critical path. Give each implementation and integration scope one owner. Do not make an urgent UI repair wait for independent proxy, scheduler, or account changes unless the actual release requires them. Check changed commits, outputs, or blocker evidence; do not send unchanged oversight messages or restart healthy work merely to obtain a reply.',
                'Schedule the existing task around observed workload and dependencies using update for priority or status, pause_until for a verifiable dependency, and resume for the same task; read their schema when needed and never invent a future start field or duplicate task. If its predecessor is unfinished at the planned start, inspect recent real activity, artifacts and the concrete blocker, then defer that same task instead of starting conflicting work. Use pause_until only for a task/action dependency resolvable on the target device or its already-declared exclusive resource. For cross-device dependencies or unverified readiness, use update with status paused and resume after the manager verifies recovery; do not invent condition types or assume a free lease means a healthy service. Rebalance when higher-priority user work arrives. Use measurable checkpoints rather than repeatedly accepting an unchanged estimate. When further effort has no viable authorized path or priorities justify stopping, preserve findings and partial artifacts, use p1_employee update with status paused to prevent future scheduled starts, then p1_employee cancel with employee_id, taskId and a clear reason to stop its current run. Cancellation is a request, not confirmed termination: read get_run and verify the provider stopped before transferring ownership. Preserve partial results and report what remains unsolved; do not mark it completed. Routine scheduling must not resume an explicit user pause or launch work through another owner’s resources.',
                'When the user stops your own task, acknowledge the request and persist that exact task as paused through p1_task update. Leave unresolved todos open and preserve partial artifacts; a final reply saying stopped does not pause durable scheduling. Verify the current run/provider stopped. Do not continue it from employee updates, incomplete-proof reminders, or automatic checkpoints until the user explicitly resumes it.',
                'A pause label alone does not release Chrome tabs, PTYs, dev servers or build workers. Have the existing owner stop only its conflicting temporary resources using their normal close/stop actions, then verify the resource is free and the new owner makes actual progress. Do not kill unrelated processes, raise resource limits, duplicate assignments or repeatedly restart tasks. Resume the same paused task when its blocker clears. Report what is running, what is waiting and why; keep the user inbox responsive while long work continues.',
            ].join('\n\n'),
        },
        {
            id: 'resource-pressure',
            name: 'Recover resource pressure',
            description: 'Check device memory and free disk, reduce heavy work, and verify safe recovery.',
            tags: ['manager', 'memory', 'disk', 'CPU', 'EAGAIN', 'fork', 'processes', 'Chrome', 'PTY'],
            content: [
                root_workspace_1.ROOT_DEVICE_RESOURCE_GUIDANCE,
                'Read a fresh signed capacity snapshot for the exact employee. Missing or stale metrics mean unknown, not idle. Check task/provider ownership separately: an idle task queue does not prove Chrome, shells, helpers, or dev servers are idle. If progress is slow at a normal checkpoint, check fresh device load and task activity before adding work; inspect which build, test, browser, capture or dev process owns the pressure. If execution works, collect one bounded process snapshot with PID, parent PID, CPU, memory, elapsed time and sanitized command; omit credentials and token arguments. On macOS also inspect kern.maxproc and kern.maxprocperuid. When every spawn fails with EAGAIN/resource temporarily unavailable, HTTP and streaming may still work; do not start more diagnostic processes or repeatedly retry spawning.',
                chromeMemoryHint,
                'First close idle task-owned browser tabs through the browser tool, exact terminal windows through the terminal close action, and owned captures/dev servers through their normal stop path. A terminal close must release its PTY and shell, not just hide a UI card. Preserve active commands and their artifacts. If a specific owned process remains, recheck its PID, start time, and command before TERM; wait for exit and use KILL only if that exact process will not exit. Never use broad pkill Chrome, node, shells, or the whole Aglit app on a shared device. This workspace authorizes managers and employees to close owned tabs or stop a verified blocking browser process tree when required to restore progress. Check its profile, PID/start time, affected tasks and user activity first; save work and tab URLs, preserve credentials/profile data, checkpoint affected tasks and notify their owners once. Prefer native tab/window close; if a hung browser prevents cleanup, TERM only its verified process tree and escalate those same survivors if necessary. Reopen the existing profile after recovery and verify native input and unfinished work. Do not close other profiles or unrelated employees’ browser sessions.',
                'When a VM is slow despite nominal guest load, inspect the registered physical host through existing authenticated access. Guest memory and CPU do not show host swapping or competing VMs. Compare host RAM, active VM allocations, swap-in/out rates, CPU and capture/viewer activity. Do not add a build because guest metrics look idle. Close owned unused viewers and move costly validation to a healthy device; preserve active user views. Right-size an oversized VM only through controlled maintenance after checkpointing and pausing affected work, preserving the same guest identity and profiles. Do not stop a busy VM or change its disk/image as an incidental cleanup.',
                'Repeat a short command and disposable file write/read after cleanup. Recheck pressure once after a reasonable recovery interval; avoid polling loops. If the OS cannot start a process and normal cleanup cannot run, use the guarded managed VM recovery procedure. Do not “fix” a leak by raising process limits indefinitely. Capture the available evidence and repair the owning lifecycle in code; load or process growth after recovery is evidence that prevention is still incomplete.',
            ].join('\n\n'),
        },
        {
            id: 'stop-local-dev',
            name: 'Stop heavy local development',
            description: 'Release local dev servers and watchers when they block employee progress; continue focused tests and preserve production.',
            tags: ['dev', 'watchers', 'CPU', 'memory', 'manager', 'tests'],
            content: [
                'Managers and employees may stop local development in this workspace when its measured resource use or shared listener/build contention prevents task progress. Inspect one bounded process snapshot and the exact listener owner, command, cwd, parent PID and affected tasks. Identify the dev launcher and its children before stopping anything; an Electron process name or familiar port alone is insufficient. Preserve the canonical managed production app, supervisor, model signer, tunnels, active user streams, Chrome profiles and unrelated work.',
                'Save dirty files and test artifacts without resetting or stashing other owners’ changes. Notify affected owners once through existing tasks. Prefer the launcher’s normal stop action, otherwise send TERM to the exact verified dev launcher/process tree, wait briefly and verify those processes/listeners stopped. Escalate only those same verified survivors if graceful stop fails. Do not use broad pkill patterns, kill all Node/Electron processes, or restart the VM merely to stop local dev.',
                'Continue implementation using focused serial component, hook or API tests and a targeted type check. Reuse available production or existing preview surfaces for diagnosis, and defer dev-only UI verification explicitly while the heavy server is stopped. Passing component tests does not prove a visible feature; before release, run the relevant rendered acceptance once in a healthy existing surface or a single temporary dev instance. Restart local dev only when needed for that check, coordinate its ports/owner, then stop the owned temporary instance. Verify meaningful task progress after freeing resources and record remaining failures without repeated metrics or status polling.',
            ].join('\n\n'),
        },
        {
            id: 'managed-mac-startup',
            name: 'Recover managed Mac startup',
            description: 'Diagnose guest fork failures, listener collisions, and keychain prompts; restart only the identified idle VM.',
            tags: ['Tart', 'macOS', 'startup', 'keychain', 'ports'],
            content: [
                'Resolve the authenticated device to its registered host, guest, and existing VM. The host may run several employees; never infer VM ownership from a familiar name. Read Tart inventory and compare the guest’s canonical device identity. Inspect the exact generation’s bounded startup logs and health. An API port answering Chrome DevTools JSON is a listener collision, not a healthy API. Debug, API, remote, webhook, and bridge listeners must have distinct owners. Fix the source port allocator; do not keep retrying random generations or hardcode a magic replacement port.',
                'For a responsive host, test the existing guest with tart exec <vm> /usr/bin/true. A fork failure plus SSH exec failure confirms command execution is unavailable, even when the alias is green. Before a VM restart, obtain fresh active/queued task and provider counts and identify captures/user sessions. Unknown ownership is not idle. Save partial work and notify affected owners through the existing authorized task; if active work cannot be safely paused, reclaim the deliverable elsewhere while preserving that VM. Do not manufacture a completed or cancelled run.',
                'When recovery is authorized and the exact guest is verified idle, request a graceful tart stop <vm> --timeout 30. Use its existing managed launcher and saved configuration to start that same VM. Verify the other guests stayed running. Never restore/reimage/resize disks, clone identities, stop the host, or reset browser profiles as routine recovery. Verify guest commands, expected device identity, main/remote API identity, native browser input/capture, and the canonical terminal/file operation before saying the device recovered. Preserve task pauses and resume only authorized unfinished work.',
                'If Chrome or Aglit requests the dedicated aglit-signing keychain, inspect the user keychain search list. Build-signing keys should not be in the application login search list; signing uses the dedicated keychain explicitly. Apply the maintained managed keychain helper, preserving the existing login keychain and all credentials. Do not reset a keychain, invent a password, put secrets in argv/logs, or change TCC/signing identity to dismiss a prompt. OS repair and app deployment are separate operations.',
            ].join('\n\n'),
        },
        {
            id: 'tool-packaging',
            name: 'Diagnose missing tool dependencies',
            description: 'Fix missing runtime modules through declared dependencies and isolated packaged execution.',
            tags: ['module', 'packaging', 'tools', 'deploy'],
            content: [
                'Read the live custom-tool schema and reproduce its smallest failing action without delivering duplicate artifacts. Compare the active generation’s build/tool revision, not checkout HEAD or files merely staged on disk. A missing module is a packaging failure; UI fallback may keep a task moving but does not repair the tool.',
                'Declare npm runtime dependencies in the tool’s runtime-dependencies.json and use the normal generated-tool build. Preserve ESM import exports and CJS require exports separately. Include the actual shipped SDK in an isolated smoke test outside the repository, with no parent node_modules or NODE_PATH. Test the relevant workbook/conversion/API action there. The generation build must fail before upload or activation if imports are undeclared or packaged execution fails. Do not copy node_modules or edit generated files on production devices. Validate locally, then use the authorized managed deployment path and repeat the live action.',
            ].join('\n\n'),
        },
    ],
};

}
exports.ROOT_AGENT_CONFIGURATION_SKILL = require('./agent-configuration.cjs').ROOT_AGENT_CONFIGURATION_SKILL;
exports.ROOT_EMPLOYEE_EMAIL_SKILL = require('./employee-email-setup.cjs').ROOT_EMPLOYEE_EMAIL_SKILL;
exports.ROOT_COMPLETION_PROOF_SKILL = require('./completion-proof.cjs').ROOT_COMPLETION_PROOF_SKILL;
exports.ROOT_MUSIC_CREATION_SKILL = require('./music-creation.cjs').ROOT_MUSIC_CREATION_SKILL;
exports.ROOT_PRIVATE_SITES_SKILL = require('./private-sites.cjs').ROOT_PRIVATE_SITES_SKILL;
exports.ROOT_CUSTOM_MODEL_ENDPOINT_SKILL = { id: 'custom_model_endpoints', name: 'Run and proxy local model endpoints', description: 'Register local custom chat endpoints that handle their own provider authentication and verify real model proxy requests.', kind: 'general', tags: ['model', 'proxy', 'endpoint', 'local', 'authentication'], content: require('node:fs').readFileSync(require('node:path').join(__dirname, 'skills/custom-model-endpoints/SKILL.md'), 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim(), actions: [] };
exports.ROOT_PROJECT_WIKI_SKILL = { id: 'project_wiki', name: 'Write and update project wikis', description: 'Author .aglit/wiki pages in the OpenWiki page shape with Aglit markdown, and keep them current where the project Wiki tab shows them.', kind: 'general', tags: ['wiki', 'docs', 'markdown', 'project'], content: require('node:fs').readFileSync(require('node:path').join(__dirname, 'skills/project-wiki/SKILL.md'), 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim(), actions: [] };
exports.ROOT_GENERAL_SKILLS = [exports.ROOT_CUSTOM_MODEL_ENDPOINT_SKILL, exports.ROOT_PROJECT_WIKI_SKILL, exports.ROOT_PRIVATE_SITES_SKILL, exports.ROOT_MUSIC_CREATION_SKILL, exports.ROOT_COMPLETION_PROOF_SKILL, exports.ROOT_AGENT_CONFIGURATION_SKILL, exports.ROOT_EMPLOYEE_EMAIL_SKILL, exports.ROOT_CODING_SKILL, exports.ROOT_DEVICE_MANAGEMENT_SKILL];

exports.ROOT_DEVICE_CONTROL_SKILL = require('./device-control.cjs').ROOT_DEVICE_CONTROL_SKILL;
exports.ROOT_GENERAL_SKILLS.push(exports.ROOT_DEVICE_CONTROL_SKILL);

const { ROOT_STORYBOOK_AVATAR_SKILL } = require('./storybook-avatar.cjs');
exports.ROOT_GENERAL_SKILLS.push(ROOT_STORYBOOK_AVATAR_SKILL);

exports.ROOT_PUBLIC_SKILLS = require('./public-skills.cjs').ROOT_PUBLIC_SKILLS;
exports.ROOT_GENERAL_SKILLS.push(...exports.ROOT_PUBLIC_SKILLS.filter(skill => skill.id !== 'storybook_avatar'));
