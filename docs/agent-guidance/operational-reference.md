
Detailed runbooks live in versioned skill folders under `codex-skills/`. Use these instead of growing this file with long procedural notes:

- `codex-skills/aglit-remote-qa/SKILL.md`: web/mobile/demo/canary QA with existing browser/extension state for web checks, CUA for simulator checks, screenshots, chat/task/stream/terminal validation.
- `codex-skills/aglit-managed-device-setup/SKILL.md`: managed-device bootstrap, Tailscale/SSH reachability, keep-awake policy, host/guest separation, and identity setup.
- `codex-skills/aglit-managed-mac-rollout/SKILL.md`: managed macOS/Tart rollout, host/guest identity, deploy, and Mac validation.
- `codex-skills/aglit-managed-windows-rollout/SKILL.md`: managed Windows/Hyper-V rollout, packaging, host safety, and Windows validation.
- `codex-skills/aglit-remote-auth-debug/SKILL.md`: email-code auth, public API auth, remote bootstrap, 401 loops, and mobile auth restore.
- `codex-skills/aglit-webrtc-debug/SKILL.md`: WebRTC offer/answer, ICE, decoded frames, concurrent viewers, latency, and remote input.
- `codex-skills/aglit-model-proxy-rollout/SKILL.md`: trusted model proxy deploy, health checks, single-key trust, missing chat responses, proving a device is on the public proxy rather than grok.com, and refreshing Mike Grok `auth.json`. Contract: `docs/model-proxy-inference-routing.md`.

Keep only durable invariants in this file. When an operational procedure becomes longer than a short invariant, move it into a skill and leave a pointer here.


## Voice STT Defaults

- Default model: `turbo`.
- Do not use `tiny`.
- Denoising is off by default.
- Silero VAD preprocessing is enabled in Python pipeline.
- Tunables:
  - `AGLIT_STT_MODEL`
  - `AGLIT_STT_BEAM_SIZE`
  - `AGLIT_STT_BEST_OF`
  - `AGLIT_VAD_MAX_DURATION_S`

## Data Paths

Durable source files, scripts, templates, and deployable tooling must live in this repo, not under `~/.aglit-ai`. Use `~/.aglit-ai` only for runtime state, caches, secrets, local config pointers, and symlinks back to repo-tracked files.

User data locations:

- macOS dev: `~/Library/Application Support/Aglit AI (Dev)`
- macOS prod: `~/Library/Application Support/Aglit AI`
- Windows dev: `%APPDATA%/Aglit AI (Dev)`
- Windows prod: `%APPDATA%/Aglit AI`
- Linux dev: `~/.config/Aglit AI (Dev)`
- Linux prod: `~/.config/Aglit AI`

Common contents:

- `agents/`
- `remote-access/mappings.json`
- `browser-profiles.json`
- `terminal-profiles.json`
- `tools/`
- `security/`
- `learning/proposals.json`

## Agent Learning Proposals

- Learning produces proposals (not auto-applied changes).
- Stored in `learning/proposals.json`.
- Visible in Memory dialog under `Proposals` with manual refresh.
