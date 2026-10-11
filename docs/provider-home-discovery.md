# Provider homes on customer and managed devices

`PathManager.getProviderHomes()` resolves the four provider directories from the
runtime's OS user and app data root before a provider receives a session-specific
HOME. Discovery checks only the four standard directory names; it never searches
the disk, histories, or account contents.

| Provider | Explicit environment | User directory | App-owned directory |
| --- | --- | --- | --- |
| Claude | `CLAUDE_CONFIG_DIR` | `~/.claude` | `<userData>/claude` |
| Codex | `CODEX_HOME` | `~/.codex` | `<userData>/codex-home/.codex` |
| Grok | `GROK_HOME` | `~/.grok` | `<userData>/grok-home` |
| Gemini | `GEMINI_CONFIG_DIR`, then `GEMINI_CLI_HOME` | `~/.gemini` | `<userData>/.gemini` |

`GEMINI_CLI_HOME` is a home directory, so `.gemini` is appended. Empty overrides
fall back normally. Nonempty overrides must be absolute or start with `~/` (or
`~\` on Windows); relative paths and drive-relative Windows paths are rejected.
Without an override, an existing standard user directory wins; otherwise the
app-owned directory is selected. Injected discovery contexts require both an
absolute user home and an absolute app runtime root.

Managed runtime/device flags, managed device identity environment, and local guest
mode force app-owned homes without probing the physical user's directories. This
keeps managed identity and guest credential-custody boundaries intact.

## Runtime consumers

```mermaid
sequenceDiagram
  participant Adapter as Selected provider adapter
  participant Paths as PathManager
  participant User as Existing user provider home
  participant App as Private app config
  Adapter->>Paths: Request app config directory
  Paths->>Paths: Resolve explicit / standard / runtime home
  alt Unmanaged and no existing app account
    Paths->>User: Read fixed account file, no symlinks
    Paths->>App: Publish complete private copy without replacement
  end
  Paths-->>Adapter: App-owned config directory
  Adapter->>Adapter: Generate runtime / session config
```

Claude, Gemini and Grok getters import only their fixed account file
(`.credentials.json`, `oauth_creds.json`, `auth.json`) when the app has no account.
Source files must be regular, belong to the current OS user where available,
contain a nonempty JSON object, remain unchanged during the read, and be at most
1 MiB. The destination must be a private directory owned by the current OS user
where available; symlinked custody directories and ancestors are rejected before
writing. A private staging file plus a no-replace hard link publishes a complete
copy. Existing app accounts, including concurrent login, always win. Missing,
invalid, unreadable, or unsupported imports leave normal login available. No
settings, histories, SDK files or provider credentials are copied to a VM.

Codex uses the discovered directory for its existing selected cache/skill seeding.
It does **not** import `auth.json` or remove the Aglit proxy authentication guard.
Grok session preparation uses the discovered home instead of hardcoding `~/.grok`;
its proxy selection and session credential-removal guards remain authoritative.
Provider account discovery alone does not establish customer inference authority,
fresh 2FA, guest activation, or installer acceptance.
