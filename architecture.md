# Aglit Architecture

This document pulls the architecture-relevant rules out of [AGENTS.md](/Users/allen/Projects/aglit-ai/AGENTS.md) and ties them to the current remote-access and email-trigger implementation in the codebase.

## System model

Aglit separates the control plane from the device plane:

- The backend is the source of truth for workspace metadata, tool presentation metadata, device registration, and user-global APIs.
- The UI is a presentation layer. It should render metadata returned by backend systems rather than re-deriving provider or routing state on the client.
- Public and runtime APIs are intentionally split:
  - user-global APIs stay on the public API surface
  - device-scoped APIs go through `/remote-access/api/...`
- OpenAPI is the contract for surfacable HTTP APIs. Generated clients and generated types are the intended integration path.

## Device and network model

The intended enterprise deployment model is customer-custodied compute with Aglit-managed software:

- The computer is owned by the customer or procured on the customer’s behalf.
- The machine runs inside a customer-controlled environment and is expected to sit behind Tailscale-based network access.
- Aglit’s managed-device model is device-centric. A stable `deviceId` and device keypair identify the runtime target.
- The stable external route is the device alias endpoint. Tunnel hostnames are transport details, not trust anchors.

Operationally, Tailscale ACLs are a major layer of defense. The app code does not replace them. The repo’s rollout and registry model assumes only approved Aglit operators can reach update and administration paths for customer-custodied devices.

## Layers of defense

The system is designed as multiple stacked controls rather than one perimeter:

1. Customer-owned or customer-approved hardware limits where workloads run.
2. Tailscale limits which identities and hosts can reach the managed device.
3. Managed-device registration binds each runtime to a specific `deviceId` and keypair.
4. Public edge routing resolves through the latest registered device identity instead of trusting raw tunnel URLs.
5. Remote requests use signed identity headers, nonces, timestamps, and replay protection.
6. Session traffic can be end-to-end encrypted on top of transport encryption.
7. Public chat and demo paths can require registered-company email checks before work is accepted.

## Device identity and registration

The desktop app persists an app-level RSA keypair and fingerprint and uses that keypair for device registration:

- `packages/desktop-app/api/src/services/remote/remote-access-service.ts`
- `packages/desktop-app/api/src/services/remote/rsa-key-manager-service.ts`

Key points:

- The desktop app generates a 4096-bit RSA keypair when needed.
- The public key fingerprint is derived and stored with the registration.
- Managed-device records in `packages/public-api/src/worker/managed-device-registry.json` bind:
  - `deviceId`
  - platform and rollout metadata
  - allowed workspace/email scopes
  - the device public key fingerprint
- Managed-device identity is expected to match the seeded runtime private key on the machine. The repo explicitly treats mismatch between registry public key, local private key, and runtime app private key as a security/integrity problem.

This is important because trust is attached to the registered device identity, not to whichever ephemeral tunnel URL happened to be active last.

## Remote access authentication paths

There are two important remote-access auth families in the current implementation.

### User-authenticated remote sessions

For full user sessions, the system supports OAuth-backed access and device sessions. The desktop security middleware can accept:

- a verified Google OAuth token
- an established remote session token
- or a signed device-session request

Relevant code:

- `packages/desktop-app/api/src/middleware/remote-api-access-security-middleware.ts`
- `packages/desktop-app/api/src/services/remote/remote-session-service.ts`

For signed device-session requests, the desktop validates:

- nonce
- timestamp where applicable
- signature
- session binding
- replay state

The URL-signature path signs `path:nonce:timestamp` and rejects reused nonces and expired timestamps.

### Public or scoped remote chat sessions

For public/scoped chat, the desktop supports API-key and email-authenticated sessions:

- `createPublicChatSession(...)` stores an API-key-backed session
- `createPublicChatEmailSession(...)` stores an email-authenticated session

Relevant code:

- `packages/desktop-app/api/src/services/remote/remote-access-service.ts`
- `packages/desktop-app/api/src/routers/remote-access-public-auth.ts`

This lets Aglit expose tightly scoped access for demo or customer-facing flows without granting the same access shape as a full employee OAuth session.

## Encryption model

The session crypto abstraction lives in:

- `packages/desktop-app/api/src/services/remote/session-crypto.ts`

It supports two modes.

### Asymmetric mode

Used for user chats with richer authentication:

- Ed25519 is used for request signing/verification.
- ECDH on P-256 is used to derive a shared secret.
- The shared secret is hashed into a 32-byte AES key.
- Payloads are encrypted with AES-256-GCM using a 12-byte nonce and 16-byte auth tag.

This provides confidentiality plus integrity on the payload itself, not just on the outer HTTPS/TLS channel.

### Symmetric mode

Used for public chat sessions backed by an API key:

- The raw API key is not repeatedly sent after session establishment.
- HKDF-SHA256 derives separate keys from `(apiKey, sessionId)`:
  - one 32-byte key for HMAC-SHA256 signing
  - one 32-byte key for AES-256-GCM encryption
- A key hint is derived from the first 8 hex chars of `SHA-256(apiKey)` so the server can identify the intended key material without exposing the key itself.

This means the session gets per-session signing and encryption keys even though the underlying auth secret started as one API key.

## Signed proxy flow at the public edge

The public edge worker is not supposed to blindly forward browser auth state to the device.

Relevant code:

- `packages/public-api/src/worker/remote-access-api-worker.ts`
- `packages/desktop-app/api/src/utils/remote-worker-identity.ts`

What happens in practice:

- The worker can suppress user OAuth headers when it is attaching its own remote-worker identity.
- It forwards the remote user email separately.
- It strips stale signing/encryption headers on cross-device switch paths.
- It attaches signed worker-identity headers including:
  - signature
  - timestamp
  - nonce
  - algorithm/version
  - optional signed path
- The signed payload includes method, path, email, user id, auth mode, timestamp, nonce, and a body hash.

On the desktop side, `verifyRemoteWorkerIdentity(...)` validates:

- the worker public key
- timestamp freshness
- nonce replay prevention
- path binding
- body hash binding
- RSA-SHA256 signature validity

That is the precise version of “remove OAuth and sign requests” in the current code: some device-scoped requests intentionally drop direct user OAuth headers and rely on a signed worker identity plus session/device validation instead.

## Email-trigger security model

Email-trigger tasks are Gmail-backed and can be limited by:

- mailbox alias
- allowed recipient patterns
- allowed sender patterns
- registered-company policy
- denied-action reply templates
- consume-once semantics

Relevant code:

- `packages/desktop-app/api/src/services/task/task-email-relay-service.ts`
- `packages/desktop-app/api/src/services/task/task-scheduler-service.ts`

The scheduler:

- polls Gmail for matching messages
- evaluates sender/company access policy
- binds inbound messages to the right chat session
- prevents replay with processed and consumed message tracking

For demo or customer-facing mailboxes, this gives Aglit another defense layer beyond transport auth: the sender must still fit the task’s access policy before the agent acts.

## Practical security posture

The strongest concise description of the current architecture is:

- customer-custodied device
- Tailscale-restricted network reachability
- device-centric identity rooted in registered keypairs
- signed and replay-protected remote requests
- end-to-end encrypted session payloads where enabled
- explicit separation between public control-plane APIs and device-scoped runtime APIs

That combination matters more than any single feature. The system does not trust only the tunnel, only the browser session, only the API key, or only the desktop machine. It composes all of them.

## Agent Settings metadata flow

Agent Settings presents backend-owned agent configuration and live account capacity without inventing scoped metadata in the renderer.

- `p1_agent get` remains the consolidated read boundary for agent configuration. Agent Settings hydrates that fast configuration without waiting for optional capacity data.
- Agent Settings makes a separate, one-shot `includeTeamEnergy` read when the dialog opens. The desktop backend resolves its existing model-proxy identity, reads `/status`, and returns a normalized summary without exposing credentials or unbounded provider payloads.
- Device-backed model-proxy tokens remain signed with the single configured worker key and carry `deviceId` through authentication. ModelsWorker resolves the canonical `device:<deviceId>` allowlist entry directly; routing identifiers are never converted into proof of authorization.
- Agent `designArtifacts` are code-owned configuration. The renderer only presents their titles, descriptions, URLs, and inline diagram content.
- Access cards are derived from resolved browser, terminal, desktop-app, and tool profiles. Equipment is limited to physical-device entries and physical device capabilities.

```mermaid
sequenceDiagram
  participant UI as Agent Settings
  participant Agent as p1_agent
  participant Auth as Model proxy token resolver
  participant Proxy as Public model proxy

  UI->>Agent: get(employeeId)
  Agent-->>UI: agent config
  par Optional one-shot capacity read
    UI->>Agent: get(employeeId, includeTeamEnergy=true)
    Agent->>Auth: resolve existing device/user token
    Auth-->>Agent: scoped token or bounded error
    Agent->>Proxy: GET /status
    Proxy-->>Agent: pooled account usage
    Agent-->>UI: normalized Team Energy or bounded diagnostic
  end
  UI->>UI: render Access, Equipment, and clickable Designs
```
