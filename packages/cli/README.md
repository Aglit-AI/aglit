# Aglit Computer Use

Connect your devices to Aglit so AI can work across them. Start with a laptop
or desktop, then connect phones and use compatible integrations to control
equipment such as 3D printers and robots.

## Initialize a device

### Install Aglit

**Apple silicon Mac**

```sh
curl -fsSL https://aglit.ai/install.sh | sh
```

**Windows x64, in PowerShell**

```powershell
irm -UseBasicParsing https://aglit.ai/install.ps1 | iex
```

Use the installer once per computer. It puts the `aglit` command on your
account and starts guided setup. If the terminal cannot find `aglit` after
installation, open a new terminal. Aglit checks for updates automatically
while Desktop is running.

### Set up or edit this computer

```sh
aglit init
```

Run `aglit init` to start or resume setup and edit settings such as the
computer name and AI provider. Running `aglit` opens the same flow. Before
sign-in, keep the account server for this CLI environment or enter your company’s
self-hosted HTTPS origin. Follow the prompts to grant local permissions. Aglit
installs Desktop if needed and opens it when setup finishes. An Aglit account
is optional for local use. Sign in and approve Anywhere Access on this device
to control it from another computer.

### Set up with an AI agent

Give your agent this prompt:

```text
Help me set up Aglit on this computer. Read https://aglit.ai/docs/index.md. Run aglit if it is already installed. Otherwise, use the installer for my operating system. Let me handle account sign-in, provider selection, and permission prompts. Leave the Anywhere Access setting as it is unless I ask to change it. When setup is complete, run aglit status --json and summarize what is configured.
```

## Command reference

Run the examples individually. Replace uppercase IDs and paths with your own
values. `aglit --help` shows this guide in your terminal.
`aglit server --help` shows the self-hosting section.

### Local app

```sh
aglit ui
aglit status
aglit status --json
aglit uninstall
```

- `aglit ui` opens the Desktop window.
- `aglit status` checks whether Desktop is installed and running on this
  computer. When running, it reports the computer name, Desktop version,
  sign-in, provider, permissions, and Anywhere Access state. Use `--json`
  for scripts and agents.
- `aglit uninstall` removes this installation and its local history.

### Browser

```sh
aglit browser setup
aglit browser status --json
```

Browser setup installs or connects the Chrome extension.

### Console

```sh
aglit console
aglit console --device DEVICE_ID
aglit console --employee EMPLOYEE_ID
aglit console --employee EMPLOYEE_ID --device DEVICE_ID
```

`aglit console` opens your browser with device verification using the account
signed in to Desktop. Enable Anywhere Access on this computer first.

With no flags it opens this computer. Use `--device` for an enrolled computer,
`--employee` for an employee’s default device view, or both flags for a
specific device assigned to that employee. The usual device access checks
apply to the selected target.

### Access

```sh
aglit access status --json
aglit access enable
aglit access disable
```

Anywhere Access controls whether other devices can reach this computer.
Enabling it requires sign-in and local approval.

### Desktop

```sh
aglit desktop status --json
aglit desktop setup
aglit desktop capture > screen.jpg
```

Check or grant screen-control permissions with `status` and `setup`.
`capture` writes a JPEG from the running Desktop to standard output.

### SSH

```sh
aglit ssh status
aglit ssh list
aglit ssh DEVICE_ID
aglit ssh DEVICE_ID --command "hostname"
```

Use SSH only for computers you’re authorized to access.

### Devices

```sh
aglit devices list
aglit devices list --employee EMPLOYEE_ID --json
aglit devices discover
aglit devices attached
aglit devices interfaces
aglit devices register --file device.json
aglit devices register DEVICE_ID
aglit devices attach DEVICE_ID
aglit devices detach DEVICE_ID
```

`devices list` shows enrolled computers. Add `--employee` to list devices
assigned to one employee, including peripherals. Add `--json` for structured
output. `devices discover` finds local phones and virtual devices. Register from a
device descriptor or attach an existing device by its ID.

### Teams

```sh
aglit teams list
aglit teams init --name "Operations"
aglit teams invite EMAIL --team TEAM_ID
aglit teams enroll --team TEAM_ID
aglit teams enroll --team TEAM_ID --codes-file team-codes.json
```

For enrollment, request a security code, then save the selected computer ID
and its code in a private JSON file.

### Repos

```sh
aglit repos list --team TEAM_ID
aglit repos init --name "Website"
aglit repos register ./website --team TEAM_ID
aglit repos rename ./website --name "Company website"
aglit repos remove ./website
```

Register a folder for sync. Removing a registration preserves the local files.

### Pipelines

```sh
aglit pipelines list
aglit pipelines devices
aglit pipelines init
aglit pipelines init --repo https://github.com/example/project.git --branch main
aglit pipelines promote PIPELINE_ID --to production --run RUN_ID --source FULL_COMMIT
```

`pipelines init` uses the current repository when you omit `--repo`.
A promotion applies to one candidate and may require native approval.
Use an exact stage ID, name, or `branch/stage` path. Keep the printed
request ID so you can retry the same request with `--request-id UUID` if
its outcome is uncertain. The saved progression gates keep their settings.

### Models

```sh
aglit models list --json
aglit models accounts
aglit models setup
aglit models choose
aglit models import codex --home "/absolute/path/to/codex-home" --name "Work"
aglit models import grok --home "/absolute/path/to/grok-home" --name "Work Grok"
aglit models login copilot
aglit models login-status copilot --attempt ATTEMPT_ID
aglit models test --model MODEL_ID --connection CONNECTION_ID
aglit models proxying on
aglit models proxying off
aglit models register --device DEVICE_ID --fingerprint SHA256 --name "Office"
aglit models prefer CONNECTION_ID
aglit models prefer auto
aglit models pool work --name "Work accounts" --connections local:ACCOUNT_A,local:ACCOUNT_B
aglit models publish --connection local:ACCOUNT_ID --model MODEL_ID
aglit models unpublish --connection local:ACCOUNT_ID --model MODEL_ID
aglit models remove remote:CONNECTION_ID
aglit models unserve
aglit codex
```

Use model and connection IDs from `aglit models list`.
`models setup` and `models choose` open the same selection flow.
Use `models login copilot --reauth` to replace a Copilot login and
`models test --harness --model MODEL_ID` to test through the provider harness.
`models register` can ask for a pairing code. Provide `--challenge` and
`--code` together when completing it from the CLI.
`models unserve` unpublishes all shared models on this device.
Pass Codex arguments after `aglit codex` to run Codex with shared memories.

### Employees

```sh
aglit employees list
aglit employees list --capacity --json
```

Use the employee ID in the result with Console, device, task, and chat
commands.

### Tasks

```sh
aglit tasks create --employee EMPLOYEE_ID --name "Review the release" --file task.md
aglit tasks list --employee EMPLOYEE_ID --status active --limit 20 --json
aglit tasks get TASK_ID --employee EMPLOYEE_ID --json
aglit tasks send TASK_ID --employee EMPLOYEE_ID --message "Please review the saved result."
```

Tasks default to this computer. Create a draft with `--name` and one of
`--message` or `--file`. Pass `--status active` to create an active
task. Creating an employee task uses the enrolled device and the app’s
delegation checks. Use `--search` to filter and pass the returned `--cursor`
with the same filters for the next page.

### Chats

```sh
aglit chats list --employee EMPLOYEE_ID --limit 20
aglit chats send --employee EMPLOYEE_ID --message "Summarize this week’s activity."
aglit chats send --employee EMPLOYEE_ID --chat CHAT_ID --file follow-up.md
```

Omit `--chat` to create a chat and send its first message. Use an exact chat
ID to send a follow-up. Chat sends return a queued acknowledgement. Keep the
printed request ID and use `--request-id UUID` to retry the same message after
an uncertain response. A chat on another computer requires the latest CLI
there and an existing authorized private SSH connection. Omit `--employee`
to use the employee installed on this computer.

### Soul

```sh
aglit soul get > soul.md
aglit soul set --file soul.md
```

An employee’s soul is its saved system prompt. `soul get` writes the exact
text. `soul set` accepts a regular UTF-8 file up to 16,000 characters.

### Messages

```sh
aglit messages send --employee EMPLOYEE_ID --task TASK_ID --message "Please review the saved result."
```

`messages send` and `tasks send` queue a follow-up on an existing task.
Use `--file` in place of `--message` for multiline follow-ups. Agents can
pass their original `--source-session UUID` for audit context.

## Self hosting

### Start a server on this computer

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

The origin is the exact URL clients use, including the scheme. The server
listens on loopback. For Tailscale, use the HTTPS hostname shown by Tailscale
Serve and forward it to the loopback listener.

With a custom HTTPS domain, set `AGLIT_INGRESS=existing-https` and point your
existing reverse proxy or load balancer at the listener. The proxy must support
WebSocket upgrades and streaming responses. Use `loopback` for HTTP development
on the same computer.

### Deploy a named environment

```sh
aglit server init company
aglit server validate company
aglit server deploy company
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
  `tokenEnv`.

### Check or connect to your server

```sh
aglit server check local --probe-auth
aglit server validate --config /path/to/server.json
aglit init --server https://aglit.example.com --auth-provider work
```

`check --probe-auth` checks the local configuration and probes OIDC discovery.
`--config` also accepts an existing server JSON file and its adjacent
`auth.env`. Local validation, checks, and starts accept `--state-dir`,
`--secrets-file`, `--license`, and `--runtime-bin`. Choose this server’s
HTTPS origin and sign-in provider in guided setup. To reset a saved company
server, choose the CLI environment default during `aglit init`.

[Aglit AI Terms of Service](https://aglit.ai/terms/)
