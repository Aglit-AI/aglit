# Current runtime tools and chat continuity

Current as of November 4, 2026. This is the operational contract for prompt and documentation authors. Older investigation reports retain historical tool calls as evidence, not runnable instructions.

## Reuse relevant work

Before creating a chat or task for follow-up work, search authorized existing chats/tasks using the tools advertised by the current harness. Read the best match and verify objective, owner, status and exact chat binding. Continue related questions, corrections, recovery, validation and actionable dependency handoffs in that original chat, including after a turn completes. Create a separate task/chat for a distinct outcome or when no suitable match exists. Preserve explicit stops/pauses, queued-send identity and authorization. A mailbox receipt proves acceptance, not execution.

Desktop currently supplies chat discovery/messaging through `p1_chat`, local task discovery/continuation through `p1_task`, and teammate task operations through `p1_employee`. These names are platform capabilities, not universal mobile requirements. If the current harness lacks discovery or continuation, report that concrete limitation; do not invent a tool or create a replacement for a known task.

The common instructions live in `packages/runtime-api/provider/prompt.cjs` and enter desktop and mobile through `buildEmployeeSystemPrompt`. Platform adapters supply capabilities rather than duplicate workflow prompts.

## Current replacements

| Retired path | Current path |
| --- | --- |
| `p1_system speak`, `respond_to_user`, separate response/speech tools | Native assistant commentary and final answers; original Codex realtime harness for Voice |
| `p1_browser`, `p1_desktop` | Advertised native browser/computer controls; Desktop uses `p1_codex_browser` and `p1_codex_computer`; read returned API documentation before acting |
| Browser-only website wrappers in `RETIRED_WEBSITE_TOOL_IDS` | Native browser interaction; available API-backed integrations and user-authored tools remain separate capabilities |
| `p1_code` and its legacy aliases | Current chat and its available code tools |
| Legacy VM wrappers | Host controls or the advertised `p1_system host_vm_control` action |
| `p1_system execute_tools` | Direct tool calls or the harness's supported orchestration facility |

The current registry, generated action schema and execution policy determine availability. Saved agent selections, old schemas and historical audit cards never re-enable a retired tool. Do not retry under an alias or reconstruct a removed wrapper. Retained `p1_file` and `p1_terminal` compatibility interfaces are not retired merely because native file/shell tools exist.

Use inspected images for visual claims and recordings when sequence matters. Evidence supports the outcome; native final answers do not require a separate response-tool call or an unrelated screenshot. Keep authentication, approval, task lifecycle and proof ownership in their canonical stores.

## Maintenance and acceptance

When retiring a capability, update common and platform prompt guidance, the PRD, operational skills and active runbooks together. Preserve dated evidence and historical records with an explicit supersession notice. Check registry/discovery and dispatch rather than inferring availability from source files alone.

Verify that both prompt compositions include chat continuity, related work reuses the original chat, distinct outcomes can create separate work, and missing tools produce a concrete limitation. Syntax and prompt-composition checks establish source behavior only; actual desktop/mobile agent execution and installed configuration adoption require separate product acceptance.
