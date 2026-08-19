# Codex native session lifecycle

An Aglit chat session and a Codex native thread are related but distinct identities:

- `sessionId` identifies the durable Aglit chat, timeline, tasks, tools, and UI route.
- The Codex `thread_id` identifies the provider-native conversation used by `codex exec resume`.

The first Codex turn starts with `codex exec`. The provider's `thread.started` event is persisted in
the session's `codex-cli.log`. Every later `p1_system_chat` follow-up for that Aglit session resolves
the latest usable native thread and invokes `codex exec resume <thread_id>`. The follow-up sends the
new user message and attachment context only; Codex retains the earlier conversation in its thread.

Provider workspace artifacts may still use a legacy global session directory, but MCP tool requests
must persist their timeline and tool-use records to the existing agent-scoped chat directory. The
MCP bridge therefore treats an explicit legacy path as a workspace hint, not chat ownership, when
`agents/<agentId>/sessions/<sessionId>` already exists. This keeps live tool cards, backend-provided
tool reasons, completed results, and later chat hydration on one durable timeline.

Codex continuations always resume the recorded native thread from that agent-scoped session home.
A missing rollout is surfaced as a recovery error instead of silently starting a replacement thread
or replaying a synthesized transcript. Other providers may use timeline context when they do not
expose an equivalent native resume mechanism.

```mermaid
sequenceDiagram
    participant User
    participant Chat as p1_system_chat
    participant Log as session codex-cli.log
    participant Timeline as agent-scoped timeline
    participant Codex

    User->>Chat: Follow up with Aglit sessionId
    Chat->>Timeline: Persist messages and MCP tool records
    Chat->>Log: Resolve latest usable thread_id
    alt Native thread exists
        Chat->>Codex: codex exec resume thread_id + new message
    else Native thread unavailable
        Chat->>Chat: Build bounded timeline replay prompt
        Chat->>Codex: codex exec + replay prompt
    end
```

Provider subprocess exit after a completed turn does not terminate the native conversation. The
thread remains resumable until its provider state is removed or becomes unavailable.

## Native file execution with Aglit previews

Codex uses its native `apply_patch` tool when the session has writable `p1_file` access. Set
`AGLIT_ENABLE_CODEX_NATIVE_EDIT_TOOLS=0` as an emergency kill switch. The edit executes inside Codex
rather than round-tripping through an MCP file call. Completed Codex `file_change` events are mirrored
asynchronously through the existing Aglit file-view path so desktop, web, and mobile receive the
same session file-activity preview. The mirror is presentation/audit work after the native edit; it
is not fed back into the model as another tool decision. Mirrored tool executions retain the
canonical agent-scoped session path so the persisted preview is read by the same production chat
timeline as the provider invocation. Completed file-view previews remain attached to the collapsed
final assistant card, while ordinary completed tool pills keep their existing hidden-on-final
behavior.

```mermaid
sequenceDiagram
    participant Codex
    participant Workspace
    participant Adapter as Codex adapter
    participant Preview as Aglit file activity
    Codex->>Workspace: native apply_patch
    Codex-->>Adapter: completed file_change(path, kind)
    Adapter->>Preview: asynchronous mirrored file view
    Preview-->>Adapter: persisted file frame / preview
```

## Guarded native repository search

Sessions with authorized `p1_file` search access expose Codex's native command tool through a
deny-by-default `PreToolUse` boundary. The boundary accepts only one direct `rg` invocation, rejects
shell composition and non-allowlisted flags (including `--pre`), requires concrete search roots to
resolve inside the authorized workspace, and rewrites approved calls to the trusted absolute
`rg` binary. Codex stays in its read-only or workspace-write sandbox with network disabled; native
search never enables the approvals-and-sandbox bypass. Set
`AGLIT_ENABLE_CODEX_NATIVE_SEARCH_TOOLS=0` as an emergency kill switch.

Background task sessions with `autoApproveTools` keep that sandbox and set the generated Aglit MCP
server's `default_tools_approval_mode` to `approve`. Codex otherwise rejects MCP tools carrying
write/destructive annotations under global `approval_policy = "never"` as a cancelled call before
the request reaches Aglit's server. Aglit's session-scoped approval middleware remains the source of
truth; this server setting only prevents a second provider-owned approval boundary from cancelling
calls that Aglit has already authorized.

The authorized search workspace is propagated separately from the provider process cwd. Explicit
session project paths are preferred. When `p1_file` search is authorized without an explicit
project, the user's home directory is the conservative native-search root; packaged
application-generation directories are never accepted as workspaces. The adapter realpaths the selected directory before
generating the hook and removes any stale hook when the root is missing or invalid, so native
command execution fails closed.

Completed `command_execution` search events are parsed into the canonical generated `p1_file`
`search_content` or `search_paths` input and mirrored asynchronously. The mirror supplies backend
presentation metadata and persists the normal Aglit search preview; it does not put another search
decision into the model loop. File-search previews remain attached to the collapsed final assistant
card just like completed file-view previews.

`p1_code` Codex launches use the same contract. Their required explicit `projectPath` becomes the
guard root, the generated session-scoped Codex home contains the same hook, and completed one-shot
JSONL command events are decoded and replayed through the same preview mirror into the caller's
canonical agent/session scope. `p1_code` awaits that mirror before reporting completion and resolves
relative native-search roots against the actual coding command working directory, rather than the
packaged app process directory. The coding subprocess does not gain arbitrary shell access from
this feature.

```mermaid
sequenceDiagram
    participant Codex
    participant Guard as PreToolUse search guard
    participant RG as trusted rg binary
    participant Adapter as Codex adapter
    participant Preview as p1_file search preview
    Codex->>Guard: Bash(command)
    alt direct allowlisted rg inside workspace
        Guard-->>Codex: allow + rewritten trusted command
        Codex->>RG: sandboxed repository search
        RG-->>Codex: search output
        Codex-->>Adapter: completed command_execution
        Adapter->>Preview: asynchronous canonical search mirror
    else any other command or unsafe option
        Guard-->>Codex: deny before side effects
    end
```
