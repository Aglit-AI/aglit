# Saved skills and Codex discovery
> Readable guide: [Skills](../.aglit/wiki/product/skills.md). This file remains the working note.


The existing agent Skills settings remain the source of truth. `p1_agent get_skills`,
`update_skills`, and `clear_skills` read and edit the same per-agent record shown in
the Memory/Skills dialog. Shared skill assignments continue to use the global skills
service and its agent assignment rules.

Before each Codex provider invocation, including task-backed invocations and resumed
chats, the adapter refreshes session-local `aglit-saved-*` packages from those records.
Codex discovers their names/descriptions and reads full SKILL.md instructions on demand.
One-time provider preparation does not suppress this refresh. Edits, clearing skills,
and shared-skill unassignment take effect on the next invocation, without restarting
the app. An already-running model turn may retain instructions it already read.

```mermaid
flowchart LR
  A[Agent Skills settings / p1_agent] --> B[Existing saved skills service]
  C[Assigned shared skills] --> B
  B --> D[Session-local SKILL.md projection]
  D --> E[Native Codex skill discovery]
  E --> F[Fresh or resumed task]
```

Freeform agent skills use one top-level `# Workflow name` heading per independent
recipe. The first paragraph explains when to use it; nested headings contain steps,
checks, and recovery. Fenced code and nested headings stay together. Shared actions
are separate relative reference files so they load only when needed.

Agents should verify a learned workflow on a second distinct input before saving it,
preserve existing skills when updating text, and record methods rather than credentials,
private sample values, old results, or ephemeral tab IDs. Fresh tasks for the same agent
inherit the saved method. Other agents must receive an explicit skill assignment or
supported transfer; local skill persistence does not imply cross-device replication or
an off-device backup. Existing learning proposals still require their existing review.

Derived skill folders are not an editable second store. Refresh touches only the
`aglit-saved-*` namespace and preserves native/system/project skills. Existing explicit
model/tool permissions remain unchanged; saving a skill does not grant capabilities.

Validation: focused materializer tests cover recipe boundaries, fresh-session reuse,
updates, unassignment, native-skill preservation, and symlink handling. The adapter test
covers refresh after the preparation marker and reuse in a fresh child session.
The live acceptance check is an Agle task saving a proven method through p1_agent,
followed by an independent task loading it from native discovery and producing the
expected output, with saved provider settings and user-visible chat/Skills evidence.

## Live acceptance (2026-09-29)

In isolated Agle development, AGLI-25 saved a website recipe through the existing
agent skill store. Fresh AGLI-26 invocations read its projected native SKILL.md
before fetching a different example-domain page. Recorded provider settings confirm
GPT-6 Astra/low for the final run (07:04:31.896–07:05:39.408 UTC, 68 seconds).
The preceding Astra/medium run took 50 seconds. These single-page checks prove
discovery and reuse, not tax-task speed or a general low-versus-medium advantage.
The existing task complexity setting explicitly overrides employee reasoning defaults.
