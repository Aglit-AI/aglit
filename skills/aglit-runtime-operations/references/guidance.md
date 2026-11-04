
- `skills/aglit-standup-progress/SKILL.md`: recurring team standups, bounded backlog dispatch, versioned prompt experiments and evidence-driven skill improvements.

Detailed runbooks live in versioned skill folders under `skills/`. Use these instead of growing this file with long procedural notes:

The shared root workspace device-health skill includes **Restart an unresponsive employee VM** for every workspace role. Use its `restart-managed-vm` procedure and `p1_employee action="restart_vm"` for an enrolled same-team guest that cannot run tools. See `docs/agent-guidance/vm-restart-recovery.md` for the minute-polling transport, existing device auth, host scheduler, idempotency and verification contract. Queued and restart_started are not proof that the agent recovered. Preserve normal tool approvals and explicit task pauses.

- `skills/aglit-remote-qa/SKILL.md`: web/mobile/demo/canary QA with existing browser/extension state for web checks, CUA for authorized physical-device checks, screenshots, chat/task/stream/terminal validation.
- `skills/aglit-managed-device-setup/SKILL.md`: managed-device bootstrap, Tailscale/SSH reachability, keep-awake policy, host/guest separation, and identity setup.
- `skills/aglit-managed-mac-rollout/SKILL.md`: managed macOS/Tart rollout, host/guest identity, deploy, and Mac validation.
- `skills/aglit-managed-windows-rollout/SKILL.md`: managed Windows/Hyper-V rollout, packaging, host safety, and Windows validation.
- `skills/aglit-remote-auth-debug/SKILL.md`: email-code auth, public API auth, remote bootstrap, 401 loops, and mobile auth restore.
- `skills/aglit-webrtc-debug/SKILL.md`: WebRTC offer/answer, ICE, decoded frames, concurrent viewers, latency, and remote input.
- `skills/aglit-model-proxy-rollout/SKILL.md`: trusted model proxy deploy, health checks, single-key trust, missing chat responses, proving a device is on the public proxy rather than grok.com, and refreshing Mike Grok `auth.json`. Contract: `docs/model-proxy-inference-routing.md`.

Keep only durable invariants in this file. When an operational procedure becomes longer than a short invariant, move it into a skill and leave a pointer here.


## Voice STT Defaults

Speech transcription defaults to Cartesia Ink Whisper, with an explicitly configured custom STT endpoint supported through provider settings. Audio activity checks and silence trimming remain in the Desktop API; browser capture retains its native noise suppression. The optional DeepFilterNet Python subprocess and its environment flag have been retired. Transcripts are passed through without the retired agent-specific word-substitution dictionary.

## Skills

Codex discovers standard `SKILL.md` packages. Aglit preserves the bridge that exposes saved employee and global workflows as native Codex skill packages. Custom `*.skills.md` validation-file scanning and generated `aglit-cuj-*` wrappers have been retired.

## Memory and agent configuration

Memory search uses lexical scoring across the selected stored memory and session sources. It does not download embedding models or accept `semanticRerank`. Create agent API keys through `p1_agent action="create_api_key"`; the duplicate system action has been retired. Grok's authoritative definition lives in `packages/root-workspace/src/agents/grok.ts` and is delivered through managed agent configuration, as with the other managed system agents.

## Data Paths

Durable source files, scripts, templates, and deployable tooling must live in this repo, not under `~/.aglit-ai`. Use `~/.aglit-ai` only for runtime state, caches, secrets, local config pointers, and symlinks back to repo-tracked files.

User data locations:

- macOS dev: `~/Library/Application Support/Aglit AI (Dev)`
- macOS prod: `~/Library/Application Support/Aglit AI`
- Windows dev: `%APPDATA%/Aglit AI (Dev)`
- Windows prod: `%APPDATA%/Aglit AI`
- Linux dev: `~/.config/Aglit AI (Dev)`
- Linux prod: `~/.config/Aglit AI`

These paths are defaults. Resolve a custom `AGLIT_USER_DATA_PATH` from the intended runtime’s supported diagnostics/configuration. Shell-inherited environment alone does not prove the live state root; do not search the whole user profile to guess it.

## Windows operations and cleanup

Use [the cleanup skill](../../aglit-computer-cleanup/SKILL.md) and the supported generation collector. A merged commit does not prove the loaded collector or local skill catalog has adopted it.

- Measure direct free bytes on the actual volume before and after each bounded serial batch, for example through `Get-CimInstance Win32_LogicalDisk`. Keep net free-space change distinct from logical payload size and background allocations.
- Read current, rollback, session/provider/peer and lease pins from the intended runtime’s canonical `storage-v2.sqlite` supervisor state: namespace `deploy`, key `runtime-generations`, non-deleted row. Unknown roots, unavailable SQLite support or changing selections defer cleanup; absent legacy JSON does not prove empty pins.
- Account for platform temporary storage and the legacy `TMPDIR || /tmp` launcher lease. Use the reviewed native compatibility probe and verify executable, creation time, launcher and controller paths. The observed Windows launcher uses three positional arguments. Unknown metadata or PID reuse stays protected; do not rewrite leases or restart owners to enable cleanup.
- Command lines and delete-access probes alone do not prove inactivity. Require the supported native guard covering exclusive access, Restart Manager mapped-image owners, shell working directories, junctions and embedded runtime data. Keep a retained/removed/deferred ledger and fresh pin checks; do not manually delete generations or terminate unrelated processes.
- Use `git --no-pager` for bounded inspection when `less` is unavailable. Preserve overlapping live edits and report a refused integration rather than hiding edits or rewriting shared history.

Windows PowerShell’s legacy native argument passing can alter raw multiline JavaScript passed to `node -e`. An Eglit parse-only diagnostic reproduced this before SDK dispatch. Use the existing reviewed encoded bootstrap and verify its decoded bytes; an argument-transport failure is not proof of bad credentials or a failed SDK call. Inspect the original execution ID before considering another action.

## Common runtime contents

- `agents/`
- `remote-access/mappings.json`
- `browser-profiles.json`
- `terminal-profiles.json`
- `tools/`
- `security/`

## Retired agent learning and proactive recording

Agent learning, automatic tool-failure proposals, proactive desktop recording and
their settings and proposal UI are retired. Do not start a learning queue or
recommend enabling an old saved opt-in. Existing learning data is preserved as
legacy data; explicit agent/app/website memory tools remain available.
