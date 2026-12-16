# Current runtime tools and chat continuity

This is the operational contract for prompt and documentation authors.

## Reuse relevant work

Before creating a chat or task for follow-up work, search authorized existing chats/tasks using the tools advertised by the current harness. Read the best match and verify objective, owner, status and exact chat binding. Continue related questions, corrections, recovery, validation and actionable dependency handoffs in that original chat, including after a turn completes. Create a separate task/chat for a distinct outcome or when no suitable match exists. Preserve explicit stops/pauses, queued-send identity and authorization. A mailbox receipt proves acceptance, not execution.

Desktop currently supplies chat discovery/messaging through `p1_chat`, local task discovery/continuation through `p1_task`, and teammate task operations through `p1_employee`. These names are platform capabilities, not universal mobile requirements. If the current harness lacks discovery or continuation, report that concrete limitation; do not invent a tool or create a replacement for a known task.

The common instructions live in `packages/runtime-api/provider/prompt.cjs` and enter desktop and mobile through `buildEmployeeSystemPrompt`. Platform adapters supply capabilities rather than duplicate workflow prompts.

## Current replacements

| Retired path | Current path |
| --- | --- |
| `p1_system speak`, `respond_to_user`, separate response/speech tools | Native assistant commentary and final answers; original Codex realtime harness for Voice |
| `p1_browser`, `p1_desktop` | Advertised native browser/computer controls; Desktop uses `p1_browser_use` and `p1_computer_use`; read returned API documentation before acting |
| Browser-only website wrappers in `RETIRED_WEBSITE_TOOL_IDS` | Native browser interaction; available API-backed integrations and user-authored tools remain separate capabilities |
| `p1_code` and its legacy aliases | Current chat and its available code tools |
| Legacy VM wrappers | Host controls or the advertised `p1_system host_vm_control` action |
| `p1_system execute_tools` | Direct tool calls or the harness's supported orchestration facility |
| `p1_office` | Available API-backed document and mail integrations, native browser/computer controls, or `p1_system transcribe_audio` for transcription |

The current registry, generated action schema and execution policy determine availability. Saved agent selections, old schemas and historical audit cards never re-enable a retired tool. Do not retry under an alias or reconstruct a removed wrapper. Retained `p1_file` and `p1_terminal` compatibility interfaces are not retired merely because native file/shell tools exist.

Use inspected images for visual claims and recordings when sequence matters. Evidence supports the outcome; native final answers do not require a separate response-tool call or an unrelated screenshot. Keep authentication, approval, task lifecycle and proof ownership in their canonical stores.

## Private narration

Use `p1_system` action `narrate` for an authorized private WAV. Supply a single
spoken passage in `text` (1–2000 characters). The result identifies the provider,
voice, duration and authenticated session asset. It never plays on the speakers
and never switches engines after failure. Keep chat replies on native Voice.

- Omit `provider` or choose `selected` to use the same account as device speech.
- Choose `claude`, `gemini` or `grok` to request a connected voice account for
  one take. This leaves the saved selection intact. Select the intended account
  in Voice first if several match. Text-only connections do not qualify.
- Omit `voice` for the account default. Fixed consumer accounts keep their voice.
  Use punctuation for pacing on native transports.
- Choose `local` explicitly for device speech synthesis without a network request.
- `codex` currently has no standalone narration transport. Report this limitation
  for Codex-only work. Do not record conversations or silently substitute a voice.

Check authorization for the intended media use and any provider fees before
sending the script. Listen to the private take and compare it to the script.
Model and transcript fields are optional because some transports supply only PCM.
Disclose AI narration to listeners and preserve publishing approvals.

### Separate paid OpenAI API route

Only an explicit `provider: openai_api` request can use this route. No-spend
tasks must skip it. To opt in, an operator must set `AGLIT_ENABLE_OPENAI_NARRATION=1`
and bind all three nonsecret identifiers in the Desktop host environment.

- `AGLIT_OPENAI_NARRATION_OWNER_ID` selects the signed-in Aglit user ID.
- `AGLIT_OPENAI_NARRATION_EMPLOYEE_ID` selects the executing employee ID.
- `AGLIT_OPENAI_NARRATION_ENDPOINT_ID` selects a dedicated saved custom endpoint
  with the `tts` capability at `https://api.openai.com/v1`. Its sole header must
  be a secret Authorization bearer header for an OpenAI API project. Keep the
  key outside prompts, tool arguments, logs, source and shared configuration.

Leave the enable flag unset to disable this route. It takes
`voice: marin` (default) or `voice: cedar`, `text` and optional `direction`. It requests one
`gpt-realtime-2.1-mini` take, with a two-minute output limit. No fallback or
automatic retries. A failed or cancelled request can still incur provider fees.

## Maintenance and acceptance

When retiring a capability, update prompt guidance, the PRD, skills and active runbooks together. Keep old acceptance evidence in Git history. Check discovery and dispatch rather than inferring availability from source files alone.

Verify that both prompt compositions include chat continuity, related work reuses the original chat, distinct outcomes can create separate work, and missing tools produce a concrete limitation. Syntax and prompt-composition checks establish source behavior only; actual desktop/mobile agent execution and installed configuration adoption require separate product acceptance.
