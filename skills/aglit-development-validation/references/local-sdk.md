# Local desktop SDK execution

- For local desktop tool execution, seeding, and smoke checks, use the typed SDK over localhost HTTP. The stable supervisor endpoint is preferred; use the token from `<userData>/ipc/sdk-ipc.json` only as the localhost HTTP authorization credential, not as a reason to select IPC transport.
- In desktop dev, `/agents/:agentId/tools/execute` is localhost-HTTP-first. IPC is a compatibility fallback only when explicitly requested with `AGLIT_SDK_TRANSPORT=ipc`; do not silently fall back to IPC after an HTTP failure.
