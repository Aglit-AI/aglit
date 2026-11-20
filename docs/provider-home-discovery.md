# Provider homes on customer and managed devices

`PathManager.getProviderHomes()` resolves the provider directories from the
runtime's OS user and app data root before a provider receives a session-specific
HOME. Discovery checks only standard directory names; it never searches
the disk, histories, or account contents.

| Provider | Explicit environment | User directory | App-owned directory |
| --- | --- | --- | --- |
| Claude | `CLAUDE_CONFIG_DIR` | `~/.claude` | `<userData>/claude` |
| Codex | `CODEX_HOME` | `~/.codex` | `<userData>/codex-home/.codex` |
| Grok | `GROK_HOME` | `~/.grok` | `<userData>/grok-home` |

Empty overrides
fall back normally. Nonempty overrides must be absolute or start with `~/` (or
`~\` on Windows); relative paths and drive-relative Windows paths are rejected.
Without an override, an existing standard user directory wins; otherwise the
app-owned directory is selected. Injected discovery contexts require both an
absolute user home and an absolute app runtime root.

Managed runtime/device flags, managed device identity environment, and local guest
mode force app-owned homes without probing the physical user's directories. This
keeps managed identity and guest credential-custody boundaries intact.

## Runtime consumers

Claude and Grok app directory getters create private configuration directories. Existing app logins stay in those directories. Native login discovery inspects the selected provider home in place. Looking up a path does not copy a refresh token into a second home.

Codex uses the discovered directory for its existing selected cache/skill seeding.
It does **not** import `auth.json` or remove the Aglit proxy authentication guard.
Grok session preparation uses the discovered home instead of hardcoding `~/.grok`;
its proxy selection and session credential-removal guards remain authoritative.
Provider account discovery alone does not establish customer inference authority,
fresh 2FA, guest activation, or installer acceptance.
