# Overview

Every tool lives under `<user-data>/tools/<tool-id>/` and contains a `main.sh` script that
implements the tool logic. Custom tools can invoke any other tool via the execute API.

> The `<user-data>` path varies by platform: `~/Library/Application Support/Aglit AI/` on macOS,
> `~/.config/aglit-ai/` on Linux, or `%APPDATA%\Aglit AI\` on Windows.

> **OpenAPI Reference:** `packages/types/schema/tools-api.openapi.yaml`
>
> The OpenAPI 3.1 spec is the source of truth for all tool APIs, schemas, and documentation.

## Common Concepts

- **Versioning** – The tool directory is a git repository. Each save commits a version so you can
  inspect or roll back via the Versions tab. The commit SHA is attached to tool executions.
- **Schemas** – The Input/Output tabs capture JSON Schema definitions that inform parameter prompts
  inside the Tool Test modal and downstream agents. See `ToolInputSchema` and `ToolOutputSchema`
  in the OpenAPI spec.
- **Execution boundary** – Terminal scripts run through Codex in the managed VM.
  Tool access, approvals and task ownership remain enforced; nested container profiles are retired.
- **File Access** – UI edits are proxied through `/system/write-tool-file` to guarantee writes stay
  inside the tool directory.
- **Execution API** – All tools ultimately execute through
  `POST http://127.0.0.1:${SERVER_PORT}/agents/<employee-id>/tools/execute`. Use `SERVER_PORT` (defaults
  to `49217`) for dev and production parity. See `executeTool` operation in the OpenAPI spec.
