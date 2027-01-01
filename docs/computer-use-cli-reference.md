# Aglit Computer Use CLI reference

See the [quick start and feature guide](../packages/cli/README.md).

## Reserve model usage for individual work

Run these commands on each computer hosting accounts in the team pool.
Use `aglit-staging` for Staging. The reserve defaults to **off** per Desktop profile.

```sh
aglit models pool-reserve 15
aglit models pool-reserve status --json
aglit models pool-reserve off
```

The reserve applies to every provider on this host. **Providers without
percentage readings are excluded while the reserve is on.** Currently Codex
supplies these readings. An early or unscheduled reset takes effect on the
next fresh reading, subject to provider availability and retry delays.

Set a whole percentage from 1 through 99. At 15, new pooled requests skip a
login once any usage window has 15% or less remaining. A login with missing
or stale readings waits for fresh data. It returns when every reported window
is above the reserve and the provider permits use. No saved membership changes.

Desktop checks when selecting accounts and when refreshing team catalogs
(about every five minutes during sync). Allow up to ten minutes for previously
issued offline grants to expire. Individual chats pinned to an account, work
already running and other clients can still spend usage. Choose a reserve
larger than the amount you expect to use during that delay. The status command
shows the configured threshold, not a guarantee of available quota.

## Setup options

Choosing Aglit sign-in opens its login in the browser. Provider setup
detects existing Codex/Claude logins, and uses a configured authenticated provider
or the sole available provider. Multiple usable providers prompt for a choice.
Provider login detection is not an inference acceptance check. Original provider
accounts remain owned by the user; uninstall does not delete their original login.

Setup saves the computer name and AI provider, requests the required OS
permissions, and offers the Aglit AI Chrome extension. It reuses a valid saved
Aglit account. If you choose Remote Control, approve it in local user settings
with Touch ID or Windows Hello. You can also enable it later from those settings.
Setup keeps the computer's existing team assignment. New computers start in Personal Team.
To create a team, move a computer, or invite someone, sign in on your own device and open Teams in the web or mobile app.
Use `aglit teams list` to inspect memberships and `aglit pipelines list` to inspect the
encrypted pipeline viewer. A listed device does not prove its pipelines are connected.

For unattended setup, use `aglit init --json --name "Office Mac" --provider codex
--account YOUR_EMAIL` when account sign-in is wanted; omit `--account` for local
setup. `--account` checks the actual signed-in
account before configuration or remote access is enabled; it never selects or
impersonates an account. JSON mode and redirected input skip interactive prompts.
Provide an explicit `--provider` when detection
cannot select a single provider. Initial account login and OS consent still need
the user. On macOS, Screen Recording and Accessibility must be granted before
local setup completes. The native tray offers status, enable/disable, Console and
quit while the application shell stays hidden. Login-item registration starts
the same private profile on the next user login.

Setup requests native screen-capture and Accessibility consent one at a time,
waiting up to 110 seconds for each grant before continuing. If macOS previously
denied access, enable the application in the opened System Settings pane. An
unapproved permission stops setup with remote access disabled; rerun `aglit init`
to resume. macOS may require an application restart after a screen-capture grant.
Setup with Remote Control enabled prints the direct employee link at
`https://console.aglit.ai/desktop?deviceId=<device-id>` and includes it as `employeeUrl`
in JSON output.

## Commands after setup

Run `aglit --help` to see all commands. Use `aglit ui` to reopen Desktop with
the same profile. Closing the window leaves Aglit running in the background.
Use its tray or menu bar icon to quit.

```sh
aglit ui
aglit status
aglit access disable
aglit access enable
aglit uninstall
aglit models accounts
aglit rename --name "Office Mac"
aglit console
aglit teams --open
aglit pipelines --open
```

`aglit invite EMAIL --team TEAM_ID` uses the existing backend invitation scope. It does not grant team
members access to a separately registered personal computer. The backend requires
current accepted membership/admin authority for its operations; a pending
invitation is not access. Shared computer enrollment needs an authoritative team
device binding, which this CLI does not create from a caller-supplied team ID.

`aglit teams enroll --team TEAM_ID` requests approval on reachable trusted team
computers. Enter one Remote Control code from any of them. Submit one entry with `--codes-file PRIVATE_JSON_FILE`
(`{"computer-id":"123456"}`); the file must be private to your OS account.
One approval is broadcast through the encrypted team channel. Offline computers
accept the signed enrollment when they reconnect; they do not need separate codes.
This reuses existing decentralized team trust and does not create trust from a
server-provided device list.

`status` distinguishes the local enabled setting from a connected tunnel. It also
reports permissions and the selected provider. Neither status means video/input,
inference or end-to-end cryptographic acceptance has been verified.

`uninstall` purges by default. It disables this installation, revokes viewer
sessions, confirms deletion of its cloud registration, removes its login item,
signs out, waits for its process to exit and deletes its private runtime/profile.
This includes bundled plugins/helpers, copied provider state, keys, settings,
history and logs inside that installation. Mini Computer, VMs, shared browser
profiles, existing provider accounts and other applications are outside that
ownership. A failed cloud revocation preserves credentials for retry; local
access is disabled. Interrupted native-file cleanup can be resumed with the same
command. The package-manager-installed CLI wrapper itself can be removed with
`pnpm remove -g @aglit-ai/cli` after runtime uninstall.

The installer supports the existing Apple silicon macOS and Windows x64 release
formats. It verifies the platform pointer against the immutable version receipt,
asset size and SHA-256/SHA-512, contained archive paths/links, OS publisher admission,
the exact source commit, obfuscation marker and native CLI protocol version before
launch. Unsigned Windows releases require explicit acceptance; older Desktop releases are rejected.
Computer Use starts with Remote Control disabled and a new per-install device
identity. It never adopts a managed guest's key or changes its registration.

See [architecture and acceptance](computer-use.md). The source CLI can
be inspected without installation using `node packages/cli/bin/aglit.cjs --help`.

## Updates

The CLI is the supported Desktop install and update path: use `aglit install`
and `aglit update`. Standalone Desktop installers and legacy managed source
deployment are retired. A CLI release pins qualified Desktop runtimes built from
the same source; publication waits until those runtimes are available. Updates
verify and adopt the paired runtime while preserving the account and device.
macOS runtimes require the Aglit Developer ID signature. Host/Store products have
separate policies.

One CLI installation includes the correct verified Desktop runtime for this
computer. The runtime assets are bundled internally through npm; no separate
runtime package installation is needed.
Downloads verify the npm package integrities, every runtime part, the complete
Desktop archive and the native publisher before launch. GitHub delta downloads
are not used by this installation.

Automatic update checks run at startup and every 15 minutes while Desktop is active.
Busy runtimes defer adoption and retry after one minute. Checks preserve the computer's
account, device identity and profile, and wait for an idle runtime before a native
restart. Use `aglit update --check` to inspect available updates, `aglit update`
to apply one, and `aglit updates off` or `aglit updates on` to change automatic
checks. Enable the existing installation's updater once with `aglit updates on`;
it keeps its selected channel. A separate staging installation uses
`aglit --environment staging updates on` and follows `staging` by default.
The CLI adopts published pairs itself; Pipelines has no separate update workflow.
New ordinary installations follow `latest`; staging installations follow `staging`.
Saved legacy canary settings migrate to the environment default on startup; an
existing manual update pause is preserved.

## Current coexistence limitation

Computer Use currently selects the same local ports as ordinary Aglit Desktop.
When Desktop already owns those ports, browser sign-in can reach that existing
app instead of Computer Use. Concurrent browser-login setup remains unqualified.

A separate Computer Use port range requires registering
`http://localhost:49127/oauth/google/callback` on the existing Google OAuth client.
Google currently rejects this proposed callback with `redirect_uri_mismatch`.
No port change has shipped; provider registration and native acceptance remain
required before qualifying coexistence.

Remote Control requires a one-time security code and this requirement cannot be disabled. Incoming connection requests display the code in a native window without opening the full app. This requires a logged-in graphical desktop session; an SSH-only/server environment cannot display the prompt. Codes are not printed to the terminal.

After computer-use permissions, setup enables Remote Control before offering
the Aglit AI Chrome extension. Browser setup failures do not undo computer
registration. Run `aglit browser setup` to retry, or `aglit browser status --json`
to inspect it separately. Interactive browser setup waits for installation;
unattended setup returns the current browser status without waiting for a person.
It never changes a disabled extension setting or browser policy. Installation
detection is separate from browser-control connectivity.

This CLI supports Apple silicon Macs and Windows x64. Installation and updates require the qualified Desktop runtime paired with the CLI release.

Run `aglit init` again to edit setup with the saved account, computer name, and AI provider preselected. Choose a different account in the account step to switch; cloud access is revoked before the previous account signs out.

Repository registration starts eligible Pipeline stages as soon as the native controller admits them. Stage gates and required approvals still apply. Source development supports Console and Pipeline discovery and registration in its isolated profile.

Manage repositories with `aglit pipelines init --repo GIT_URL --branch master`, inspect local definitions with `aglit pipelines list`, and list accessible computers with `aglit pipelines devices`. Use `aglit teams list` to inspect memberships.

Use `aglit models setup` to choose a provider account and model for the root assistant. `aglit models accounts` lists connected local accounts. Detected accounts are automatically available for proxying through authorized Remote Control.

Aglit discovers signed-in Codex accounts at `CODEX_HOME` and `~/.codex` on supported Desktop builds. Connect an additional existing private home with `aglit models import codex --home /absolute/path/to/codex-home --name Work`. Aglit associates the original home with its provider account ID and refreshes the credential there. To add a custom endpoint, open Desktop’s **Model proxying → Custom models → Add endpoint**.

Use `aglit models pool POOL_ID --name NAME --connections local:ACCOUNT_A,local:ACCOUNT_B` to group local connections from the same provider. Select that pool in the employee’s AI Model settings to use it. `aglit models prefer CONNECTION_ID` sets the account owner’s default model connection. `aglit models prefer auto` clears that preference so the runtime can select an eligible connection. Agent-specific selections are saved separately.

For a host that needs manual pairing, run `aglit models register --device DEVICE_ID --fingerprint SHA256`. The CLI verifies the pinned device through Remote Control and can prompt for that device’s security code. Combine `--challenge` and `--code` to complete an existing challenge. Use `aglit models remove remote:CONNECTION_ID` to remove a saved remote connection. Native account setup and repository operations require a compatible updated runtime.

### Windows unsigned release acceptance

Windows x64 releases may use the explicit `unsigned-user-accepted` policy. Guided
`aglit` / `aglit init` and `aglit install` ask before installing an unsigned
release, with No selected initially. Unattended installation still requires
`--accept-unsigned-windows`. Accepting does not override Smart App Control; Windows
may still reject the executable. The CLI still
checks the company npm publisher, immutable package integrity, every archive part,
the full archive hash, native signing status and exact build identity. It records
the accepted archive's complete file-tree digest and checks it before launch and
update activation. Modified or added files and links are rejected. Automatic
updates retain this explicit installation policy; signed installations cannot
automatically downgrade to unsigned code. Store signing of Host does not admit
a downloaded Desktop runtime.

## Private SSH (source implementation; native release required)

**Remote Control** controls private SSH on supported personal Macs. Enable it in
local user settings on both Macs with the existing OS approval; there is no
separate SSH prompt or switch. Disabling Remote Control closes SSH sessions.
Use `aglit ssh list` to select a registered device, then connect with
`aglit ssh DEVICE_ID`. The native command resolves its verified public key
from the current account Personal enrollment; no manual fingerprint is needed.

Standard OpenSSH runs over the existing authenticated private Cloudflare WebSocket
route. No public SSH hostname, public tunnel ingress, LAN SSH listener or router
forwarding is added. The Worker requires private transport and current personal
ownership; the destination verifies a one-use signed viewer session and Remote Control.
Host verification stays strict and forwarding is disabled. System Remote Login
and existing SSH keys/configuration are untouched. Existing Remote Control
security-code preferences still apply.

This source version qualifies macOS only; Windows SSH is not enabled. A compatible
native/CLI release and a real two-device private-path acceptance run are still
required. See [architecture and validation](development/private-ssh-tunnel.md).

### Company account server

Use `aglit account-server --server https://aglit.company.com`, then `aglit account-server --auth-provider work` to open company sign-in. The provider ID comes from your server configuration and is separate from an AI model provider. `aglit account-server --json` reports the selected origin and login status without credentials. Sign out before switching servers. An updated native runtime is required; Remote Control retains its local OS-authentication requirement.

## Staging prereleases

Explicitly install staging with `pnpm add -g @aglit-ai/cli@staging`.
It uses the same commands as the normal CLI. Staging publication does not establish
production device acceptance or promote production.

Maintainers use `pnpm deploy:staging` from this package at the current pushed dev
revision. Capture that actual pushed revision before native builds, and keep
`AGLIT_CLI_STAGING_SOURCE_COMMIT` set to it when dev advances during the build.
Keep the original private source selection made while that revision is the
pushed dev tip. Native publication checks that snapshot predates the original
selected build operation and holds both records unchanged. It remains valid for
24 hours across a dev history reconciliation. Publisher tooling must match the
current pushed dev revision; this tooling update never relabels native bytes. Runtime versions default to the Desktop version derived from that
source. To select explicitly, set `AGLIT_CLI_STAGING_RUNTIME_VERSIONS` to a JSON
object with exact runtime versions for the selected platforms (`mac` and `win` by
default). Every selected runtime requires public company-published parts and
qualifications bound to that same source revision. Missing or unrelated runtimes
stop publication. Runtime channel tags are never changed by this command.

For independent platform staging, set `AGLIT_CLI_STAGING_PLATFORM=mac` or `win`.
The candidate then supports only that platform and requires only its same-source
qualified runtime. Its immutable version also ends in `.darwin-arm64` or
`.win32-x64`; install the exact printed version on the device being tested. These
candidates use `staging-darwin-arm64` and `staging-win32-x64` tags and preserve the
shared `staging` tag. If explicit runtime versions are supplied, the object must
contain only that selected platform. The universal candidate remains the default;
it advances `staging` only after both same-source runtimes are qualified, so
`npm install -g @aglit-ai/cli@staging` works on both supported platforms.

`pnpm deploy:staging-check` packs and scans the source/runtime pairing without
publishing; `pnpm deploy:staging-verify` checks public integrity and publisher.
Immutable versions include a staging discriminator and source hash. Publication
changes only its selected Staging dist-tag; `latest`, `canary` and production
acceptance retain their existing behavior.

The native runtime publisher accepts an explicit `--channel staging` for a clean
frozen pushed-dev projection built by the normal native package producer. It
retains full native inspection, privacy checks, company publishing and Windows
unsigned-byte consent. This operator route creates no Pipeline authority and
moves no runtime latest/canary selector. Qualification packages describe actual
inspected bytes; they do not grant production acceptance.

Before preparing native inputs, run the native runtime helper with
`--select-staging-source --owner CHAT_ID` from the source checkout. It verifies
the actual pushed dev tip and records a private source snapshot. Transfer that
unchanged snapshot to each native runner before its build. Its native file birth
time must predate the original build operation. The source snapshot grants no
Pipeline identity, production acceptance, signing result or unsigned-byte consent.

For an independent operator build, set `AGLIT_CLI_STAGING_OWNER` to the same chat
ID before selecting source and retain it on both native runners and during
Staging publication. Its immutable selection and source projection live under
`~/.aglit-ai/pipelines/npm-cli-staging/operators/<chat-id>/`. Transfer the unchanged
selection to that runner's `custody/selection.json` before building on Windows.
This preserves another operator's active default selection and grants no Pipeline
or publication authority. Omitting the variable retains the existing default.

Staging runtime aliases include `.staging.<source>` in their immutable npm
versions. They use separate private publication state and cannot satisfy a
production runtime selector. Ordinary stable/canary runtime versions and tags
retain their existing form.

For an original local signed macOS Desktop build, `aglit update --build /absolute/path/to/built-package-receipt.json --json` activates the completed build through the same idle handoff, identity continuity acknowledgement and rollback transaction. It verifies the archive checksums, company signature, environment and source/version metadata, preserves the existing CLI and profile, and publishes nothing. Pass the immutable receipt from the build operation under `~/.aglit-ai/pipelines/release-artifacts/.package-operations-desktop-app/`.

For a completed original signed macOS build that has not been paired into a published CLI yet, use `aglit --environment staging install --build /absolute/path/to/built-package-receipt.json --migrate-existing-profile --json` after quitting the original app normally. This explicit local installation publishes nothing and does not waive npm publication gates. It verifies the original operation/receipt binding, archive checksums, exact selected environment, company signature and native CLI bootstrap support before moving the stopped profile. Omit `--migrate-existing-profile` for a new local installation; `--build` cannot be combined with `--channel`. The same local receipt checks apply to `update --build` in production or staging. Automatic npm updates still require a compatible published paired CLI.

## Migrate a standalone staging installation

Use the same npm CLI and update channel as an ordinary installation. A scoped
Staging runtime must first be published and qualified for the current platform;
the CLI rejects a production runtime or an incomplete pair.

Quit the original Staging app normally, preserving any active work. Then run:

```sh
npm install --global @aglit-ai/cli@staging
aglit --environment staging install --channel staging --migrate-existing-profile
aglit --environment staging ui
aglit --environment staging updates on
aglit --environment staging updates status --json
```

On Windows, add `--accept-unsigned-windows` to the install command. This accepts
only the company-published, checksum-verified unsigned runtime; it does not change
Smart App Control or any OS security setting. Mac installation verifies the
company signature and does not require notarization.

Migration atomically moves the current user's existing `Aglit AI (Staging)`
profile into the CLI installation after the new npm runtime passes qualification.
It preserves account, enrollment, device, session and folder-sync data. A running
standalone process, live profile connection, changed profile or existing target
stops the migration without replacing either profile. A production or source
profile cannot use this option. Keep the old standalone app until the CLI launch,
reconnect and automatic update have been observed with the same device identity;
then retire only that old software and its standalone launch registration.

### Projects

Copy a project folder into `~/aglit-ai` to register it and sync it across your
authorized devices automatically. Sign in for account sync; team projects retain
team enrollment requirements.

`aglit repos init [DIRECTORY] [--name NAME] [--team TEAM_ID]` creates the directory
when needed and registers it. `register` is an alias for `init`. Omitting DIRECTORY
registers the current directory; `--name` sets its shared project name. Explicit
initialization enables sync, including when resuming a paused project. Selecting
a project in the UI preserves its existing pause setting.

```sh
aglit repos register
aglit repos register . --name "My project"
cd ~/aglit-ai
aglit repos init NewProject
aglit repos rename NewProject --name RenamedProject
aglit repos remove /absolute/path/to/project
```

`aglit repos list [--team TEAM_ID] --json` lists shared projects and their local
paths. Each UI remembers its own last project and chooses its first available
project when it has no saved selection.

`aglit repos rename DIRECTORY --name NAME [--team TEAM_ID]` changes the shared
name and the flat `aglit-ai` folder entry across devices while preserving the
group ID and files. A linked project's original directory outside the drive
stays in its original location.

Default employees expose `p1_system` actions with `employee_id`:
`initialize_project` accepts `name`, an absolute `path`, or both. A name without
a path creates the folder in the computer's `aglit-ai` drive; a path without a
name uses the folder name. `rename_project` requires an absolute `path` and the
new `name`, preserving the same group ID. Use `get_team_projects` to list shared
projects and local paths. Normal account, device and tool approval boundaries
apply to MCP calls.

## Codex with shared native memories

Use the selected Aglit profile's native Codex entry:

```sh
aglit codex --help
aglit codex memories share
aglit codex
```

Start that Aglit profile and sign in first. The first `memories share` action
binds the original global Codex memory home to the signed-in account. New
standalone sessions enable native memory retrieval and learning; ordinary
upstream idle, quota and opt-out rules still apply. Existing user `CODEX_HOME`,
working directory and provider authentication are preserved.

Codex arguments after `codex` pass through directly, including `--help`, model
options and commands. Select another installation before the command with
`aglit --environment dev codex ...`. The command requires that profile's
accepted complete native harness and uses its private memory backend.

Explicit project removal

Use `aglit repos remove DIRECTORY` or the project’s **Remove project** action to remove its account registration on all devices. Local files and recovery copies are retained. MCP clients use `p1_system` action `remove_project` with the stable `project_id` (or its exact local `path`) and optional `team_id`. Removing a filesystem directory while it is unavailable does not implicitly delete the account project.

### Open authenticated Aglit web

Run `aglit console` to open the CLI environment website using the signed-in local Computer Use owner. `aglit-dev console` selects Dev; `aglit-staging console` selects staging. Source-profile bin directories also provide `aglit-dev` after the normal CLI snapshot refresh. A source profile must use https://dev.aglit.ai. No server argument is accepted.

Use `aglit employees list` for employee IDs, `aglit devices list` for enrolled computer IDs, and `aglit devices list --employee EMPLOYEE_ID` for assigned device IDs. Use `aglit console --device DEVICE_ID` to open an enrolled computer or `aglit console --employee EMPLOYEE_ID [--device DEVICE_ID]` for an employee’s device view.

Requires an existing login, registered device and locally approved Remote Control. A two-minute, one-use encrypted handoff restores the website session and completes existing PAKE verification. The private desktop device key stays on desktop. Browser keys stay non-extractable in the browser. Use Console’s device selector to reach another trusted enrolled computer with its existing E2E authorization. Use the WebRTC UI proxy for visual control, or `aglit ssh DEVICE_ID` on supported Macs and the installed SDK for programmatic tool access. The target is a registered device ID, not an employee ID or hostname.

Existing native Google-based Aglit logins are supported even without a saved browser cookie; the command completes the ordinary account sign-in exchange automatically. Required passkeys and native access approvals remain in force. First-time sign-in is still required.
