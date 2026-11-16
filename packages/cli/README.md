# Aglit Computer Use

Connect your devices to Aglit so AI can work across them. Start with a laptop
or desktop, then connect phones and use compatible integrations to control
equipment such as 3D printers and robots.

## Quick start

On an Apple silicon Mac, run:

```sh
curl -fsSL https://aglit.ai/install.sh | sh
```

On Windows x64, open PowerShell and run:

```powershell
irm -UseBasicParsing https://aglit.ai/install.ps1 | iex
```

Both commands install Aglit for the current user and start guided setup. If you
already use Node.js 22 or later and npm, `npm install -g @aglit-ai/cli && aglit init` is also available.

For staging, install the separate `aglit-staging` command and profile:

```sh
curl -fsSL https://staging.aglit.ai/install.sh | sh -s -- staging
```

```powershell
& ([scriptblock]::Create((irm -UseBasicParsing https://staging.aglit.ai/install.ps1))) staging
```

Follow the setup prompts to name the computer, choose an AI provider, and grant
local permissions. An Aglit account is optional for local use.

## Control this computer with AI

Use Aglit Desktop to let your AI provider work with apps on this computer.
Run `aglit ui` to reopen Desktop or `aglit browser setup` to set up the Chrome
extension for browser control.

## Open the web Console and control other devices

Run `aglit web` to open Aglit in your browser using your signed-in Desktop
account. This shortcut requires a registered computer and locally approved
Anywhere Access. In Console, use the device selector to open and control
another computer you’re authorized to access.

To make another supported computer available remotely, run `aglit init` on
that computer, sign in, and approve Anywhere Access there.

## Share projects and run pipelines

- Use `aglit projects init` to register the current folder and sync it across your devices.
- Use `aglit teams list` to see your teams. Invite a teammate with `aglit teams invite EMAIL --team TEAM_ID`.
- Use `aglit pipelines list` to see pipelines and `aglit pipelines devices` to see their available computers.
- Use `aglit pipelines promote PIPELINE_ID --to production` to approve the active candidate once. `--to` selects an exact stage ID, configured stage name, or `branch/stage` path; `prod` is shorthand for `production`. For example, `--to staging-mac/production` selects only the Mac branch. Prerequisites must have succeeded, native admission still applies, and saved progression gates stay unchanged. `--run RUN_ID --source FULL_COMMIT` pins the inspected candidate. Retain the printed `--request-id UUID` to inspect/retry the same approval after an uncertain response; it never grants a later run permission. `--environment` continues selecting the local account profile, for example `aglit --environment staging pipelines promote PIPELINE_ID --to production`.

## Host an Aglit server

```sh
aglit server init local
aglit server validate local
aglit server start local
```

Use `aglit server init ENV` to create or edit an environment. The CLI keeps its
settings in a private `~/.config/aglit/server/ENV/.env` file. Fill in the OAuth
secrets it prompts for in that file. The CLI prints the callback URLs to use when
registering OAuth applications. For one local environment you can run
`aglit server start` directly. The server requires Unix and Node 24. It uses an
installed `aglit-server` or the exact version in `AGLIT_SERVER_VERSION`.

```dotenv
AGLIT_TARGET=local
AGLIT_INGRESS=tailscale
AGLIT_APP_ORIGIN=https://<your-tailscale-https-hostname>
AGLIT_PORT=59090
AUTH_PROVIDERS='[{"id":"work","type":"oidc","displayName":"Work","issuer":"https://login.example.com","clientId":"aglit","clientSecret":""}]'
```

The origin is the exact URL clients use, including the scheme. For Tailscale,
replace the placeholder with the HTTPS hostname shown by Tailscale Serve and
forward it to the loopback listener.
With a custom HTTPS domain, set `AGLIT_INGRESS=existing-https` and point your
existing reverse proxy or load balancer at the listener. The proxy must support
WebSocket upgrades and streaming responses. Use `loopback` for HTTP development
on the same computer.

```sh
aglit server init staging
aglit server validate staging
aglit server deploy staging
```

`deploy` previews the destination and asks before applying. For unattended
use, `--apply` authorizes application after the preview. The destination
comes from the environment file:

- For `aws` (EKS), `gcp` (GKE), `azure` (AKS), or `kubernetes`, put
  `context`, `namespace`, `storageClassName`, `image`, `proxyImage`,
  `configMap`, and `authSecret` in the `AGLIT_DEPLOYMENT` JSON object. Use
  digest-pinned images, an existing private ingress, and a retained disk class.
  When you use a `.env` profile, the CLI writes its server settings and
  OAuth secrets into the selected ConfigMap and Secret. For legacy JSON
  profiles, provide those resources yourself with `server.json` on port
  59090 and `auth.env`. The runtime uses one replica and retains its disk
  when it restarts.
- For `cloudflare`, put `accountId`, `worker`, and the existing `versionId`
  in `AGLIT_DEPLOYMENT`. The command promotes that version of an existing Worker
  using the scoped token from `CLOUDFLARE_API_TOKEN` or the variable named by
  `tokenEnv`. The managed Aglit Public API profiles use the same CLI command
  from the Aglit monorepo and keep the existing release recipes and approval gates.

For an existing server setup, `--config /path/to/server.json` still accepts the
server JSON and its adjacent `auth.env`. `aglit server check --probe-auth ENV`
also checks OIDC discovery for a local configuration.

## Manage this installation

### Access, employees, souls, and tasks

An employee’s **soul** is its saved system prompt: the standing instructions that guide its behavior.

These commands use the selected installation and its running authenticated Desktop runtime. Use `aglit-staging` for Staging, `aglit-dev` for source Dev, or the supported `--environment` selector. Check installed `--help`; older published CLI/runtime versions may need their normal update.

```sh
aglit access status --json
aglit access enable
aglit access disable
aglit employees list --json
aglit tasks list --limit 20 --json
aglit tasks list --employee EMPLOYEE_ID --status active --json
aglit tasks get TASK_ID --employee EMPLOYEE_ID --json
aglit soul get > soul.md
aglit soul set --file soul.md
aglit messages send --employee EMPLOYEE_ID --task TASK_ID --message 'Please review the saved result.' --json
```

`enable` and `disable` remain aliases for local Anywhere Access. Enabling retains sign-in and OS-permission requirements. Employee discovery includes the current employee, teammates, and explicit unavailable-device results; `--capacity` requests fresh capacity snapshots. Tasks default to this computer; use the exact employee ID for another owner. Follow returned pagination cursors with the same filters, and retain partial/offline results.

`soul get` writes the saved agent prompt as exact text; `--json` includes its employee ID. `soul set` replaces only that prompt from a regular UTF-8 file, verifies persisted readback, and accepts at most 16,000 characters. An empty file clears it. `--employee` selects a locally configured agent; changing another computer’s prompt requires running its matching CLI there through an existing authorized connection. This edits the saved agent prompt, not repository instructions or a running provider’s complete composed prompt.

Messages follow up in an existing exact task on the selected employee. Use `--file` instead of `--message` for multiline text (at most 20,000 characters). The canonical task channel preserves sender identity, existing pauses, approvals, and device trust. `queued: true` means accepted for delivery, not a completed reply. Agents should pass their real caller-owned `--source-session`; when omitted, the runtime creates a background audit chat and returns its ID. No message is retried automatically after an uncertain connection outcome.

- `aglit status` shows the local installation and connection status.
- `aglit update` installs an available update without closing active chats or screen capture. A running Desktop keeps its current version until its next normal launch; the CLI updates immediately.
- `aglit uninstall` removes the runtime and its local Aglit profile, including its history. Run `npm uninstall -g @aglit-ai/cli` afterward to remove the CLI.
- `aglit --help` lists all commands and options.

[Aglit AI Terms of Service](https://aglit.ai/terms/)
