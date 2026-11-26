# Aglit Computer Use

Connect your devices to Aglit so SI (Super Intelligence) can work across them.
Start with a laptop or desktop, then connect phones and use compatible
integrations to control equipment such as 3D printers and robots.

The CLI is distributed under the [Aglit License](./LICENSE). Use of Aglit customer applications and services is also subject to the [Aglit Terms of Service](https://aglit.ai/terms/).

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
computer name and SI provider. Running `aglit` opens the same flow. Before
sign-in, keep the account server for this CLI environment or enter your company’s
self-hosted HTTPS origin. Follow the prompts to grant local permissions. Aglit
installs Desktop if needed and opens it when setup finishes. An Aglit account
is optional for local use. Sign in and approve Anywhere Access on this device
to control it from another computer.

### Set up with an SI agent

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

### Repair an existing computer

```sh
aglit init --repair
aglit init --repair --json
```

Repair checks the running original installation and preserves its account/server,
employee/device identity, team, name, model/provider/account selection and Anywhere
Access setting. Use it for missing desktop or browser control prerequisites.
It does not update, restart, enroll, sign in, change model choices or enable access.
The selected native runtime must support the repair capability; an older or stopped
runtime is reported as a blocker.

Interactive repair asks before opening the supported permission/setup flow.
macOS grants and protected prompts retain their normal user consent. JSON repair
only reads status and reports exact blockers; it opens no permission screens.

The result is scoped to desktop/browser control. Check `controls.complete` or
`repair.complete`; model availability and inference remain `not-checked`.
These are status-based prerequisite checks. Verify actual harmless desktop and
browser actions before claiming end-to-end control. An incomplete control result
exits unsuccessfully; success does not establish model inference or every
onboarding step.

### Browser

```sh
aglit browser setup
aglit browser status --json
```

Browser setup first verifies Computer Use screen capture and input permissions,
then installs or connects the Chrome extension. The browser connection does not
need Chrome profile access, so no Files & Folders permission for Google Chrome is
required. Setup finishes once the extension is installed, enabled, and connected.

Detecting an extension that is not connected yet, and first registration, still
read Chrome's profile. When macOS blocks that read, `aglit browser status --json`
reports `errorCode: "BROWSER_PROFILE_ACCESS_DENIED"` with
`permissionRequired: "chrome-profile-access"` instead of a missing extension. A
person grants it in System Settings → Privacy & Security → Files & Folders
(Google Chrome, for the Aglit app or helper macOS names). Unattended setup reports
the missing permission with steps to resume; it does not open a permission screen.

### Console

```sh
aglit console
aglit console --device DEVICE_ID
aglit console --employee EMPLOYEE_ID
aglit console --employee EMPLOYEE_ID --device DEVICE_ID
```

`aglit console` opens your browser with device verification using the account
signed in to Desktop. Enable Anywhere Access on this computer first. This
computer supplies the device verification itself, so no code is typed. The
result reports `signed_in` once the browser profile is ready and `browser`:
`default` for your system browser or `automation` for the Chrome profile
connected by `aglit browser setup`. An agent's terminal uses the automation
profile, so tabs the agent opens afterwards are already signed in. Set
`AGLIT_CONSOLE_BROWSER=automation` or `default` to choose.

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
aglit ssh DEVICE_ID --smb-port 1445 --smb-share SHARE --smb-user USER
aglit repos mount PROJECT_ID
```

Use SSH only for computers you’re authorized to access. On macOS, the SMB command
mounts an existing share on the enrolled computer through its private tunnel.
macOS prompts for the share password and requires session encryption. The
command prints the new mount directory. Keep it running while using the share
and eject the volume to close the tunnel. For an enrolled project, use
`aglit repos mount PROJECT_ID` on the receiving Mac. The app resolves its
original computer, checks project membership, and starts a private share for
that session. Complete Remote Access verification when prompted.

### Devices

```sh
aglit devices list
aglit devices list --employee EMPLOYEE_ID --json
aglit devices health --json
aglit devices verify DEVICE_ID
aglit devices verify DEVICE_ID --challenge CHALLENGE_ID --code CODE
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
output. `devices health` reads fleet health through the installed runtime's
signed device connections and reports unavailable devices without dropping them.
`devices verify` re-verifies this computer's connection to one enrolled computer.
Use it when that computer revoked this computer's earlier access: the first run
shows the code on the target computer, and the second run with `--challenge`
and `--code` pairs a fresh connection key that later sessions reuse.
`devices discover` finds local phones and virtual devices. Register from a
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
aglit repos list --json
aglit repos init ./website --name "Website"
aglit repos register ./website --team TEAM_ID
aglit repos rename ./website --name "Company website"
aglit repos remove ./website
```

**Aglit Drive** uses `~/aglit-ai/` in Production, `~/aglit-ai-dev/` in Dev, and
`~/aglit-ai-staging/` in Staging. Register an existing folder on its host
with `aglit repos register DIRECTORY`, or use `aglit repos init` to create
one. Both commands use the current directory if you omit the path. Use
`--team TEAM_ID` to choose the team, and sign in on participating devices.

Other devices open the original project over encrypted SMB. There are no
replicas to synchronize: edits and deletions affect the host's files, and
Git uses the same working tree, index, refs, and lock files on every device.
Keep the host online while clients use the project. Removing a registration
does not delete the host's files.

**SMB access rules** go at the project root. Git ignore rules do not hide
files from SMB clients. Use `.aglitignore` with Git ignore syntax to hide
local secrets such as `/.env` before sharing. Existing per-OS exclusions in
`.aglit-config` under `sync.platforms` also restrict what the SMB client can
access. Do not exclude Git's index or lock files if clients need to commit.

To keep a registered folder out of project pickers (for example a deploy
credentials bundle), add `"project": { "kind": "credentials" }` to its
`.aglit-config`. The folder stays registered.

### Pipelines

Commit a `.aglit/pipelines.yaml` file at the repository root, or at each
package root in a monorepo. Aglit reads those files from the registered Git
branch and runs the version at the selected commit. The device controller’s
default state and run history live under `~/.aglit-ai/pipelines/device/`.
Keep that directory on the controller. Supply credentials through the
authorized runner’s environment and keep them out of the repository.

**A minimal pipeline** prints the Node version, then waits for approval
before running the final command. Replace the commands with your own build
and release steps.

```yaml
version: 1
name: Website
stages:
  - id: verify
    name: Verify Node
    command: node --version
  - id: approval-check
    name: Approval check
    manualApproval: true
    command: echo "Release approved"
```

**Pipeline YAML v1**

- Top-level fields are `version: 1`, `name`, and `stages`. Optional fields
  are `description` and `watch`. Use literal package-relative paths in
  `watch` to limit which subsequent changes start a run.
- Every stage has an `id` and one execution field. Use a shell `command`,
  or a `task` with `employeeId` and `message`. Tasks can also specify
  `model` with `provider`, `model`, and `reasoningEffort`, and
  `timeoutMinutes` (1–1440, default 5). A task that has not reported an
  outcome by then is cancelled and its step fails.
- Commands run from the package directory by default. Set `workingDirectory`
  to a path relative to the repository root and `employeeId` to target a
  registered employee for a command. Use `retry: automatic` to opt into
  automatic retries.
- Stages run in order. A `parallel` item maps branch names to stage lists.
  The following stage waits for all branches. A stage’s `workflows`
  start after that stage and all finish before the next stage starts.
- Use `manualApproval: true` for a per-run approval gate and
  `enabledByDefault: false` to start a stage disabled. A disabled terminal
  stage can use `needs` to depend on earlier stages in its branch.
- Display fields include `name`, `text`, `url`, and `metadata`. A
  metadata item has a `label` and `text` or an HTTPS `url`. Task stages
  can use an `acceptance` policy for CLI or native-runtime qualification.

Register the repository after pushing its definition. Run each init
example independently.

```sh
aglit pipelines init --branch main
aglit pipelines init --repo https://github.com/example/project.git --branch main
aglit pipelines list
aglit pipelines devices
aglit pipelines promote PIPELINE_ID --to approval-check --run RUN_ID --source FULL_COMMIT
aglit pipelines candidates PIPELINE_ID --to production
aglit pipelines promote PIPELINE_ID --to production --source FULL_COMMIT
aglit pipelines deploy PIPELINE_ID --to staging --source FULL_COMMIT
aglit pipelines cancel PIPELINE_ID --to windows/build --source FULL_COMMIT
aglit pipelines retry PIPELINE_ID --to windows/build --run RUN_ID
```

`pipelines init` uses the current Git repository’s `origin` when you omit
`--repo`, and defaults to the `master` branch when you omit `--branch`.
Promote a specific run using its stage ID or `branch/stage` path. If the
outcome is uncertain, retry with the same printed request ID via
`--request-id UUID`. An authenticated CLI command confirms that promotion and preserves the saved progression gates. The device records the receipt on the run.

A stage waiting for approval never blocks newer commits: they keep building and
become new candidates. Each stage keeps a list of candidates (commit ID and
message). `pipelines candidates` lists them, and `pipelines promote --source`
deploys or redeploys one to that stage; for a manual-approval stage this is
the approval. Add `--rebuild` to rerun the stages before it first. To deploy a
commit the workflow never reached, add `--bypass --reason TEXT`; the device
records who did it and why.

Every stage can also be deployed, cancelled or retried by candidate.
`pipelines deploy` deploys a stage's candidate (the newest one when you
omit `--source`). `pipelines cancel` stops a stage's running or waiting
step, and `pipelines retry` reruns its last attempt. Select the run with
`--source FULL_COMMIT` or `--run RUN_ID`; without either, the active run
is used. When a stage ID exists in more than one branch, use
`branch/stage`. Omit `--to` on `cancel` to cancel the whole run.

### Models

```sh
aglit models setup
aglit models list --json
aglit models accounts
```

Use `models setup` to choose the provider account and model for this
computer’s assistant. To add an account or API key, follow the setup
prompt to Desktop’s AI Models settings. `models list` shows model
connections, including those available through enrolled devices, and the local
employee’s configured `default_chat_model` and `default_vision_model`. A `null`
value means no model is explicitly configured for that role.
`models accounts` shows the connected local accounts. On the original computer, use the account’s local connection ID and the enrolled recipient’s device ID and SHA-256 key fingerprint to grant or revoke use on that computer.

```sh
aglit models grant LOCAL_CONNECTION_ID --device DEVICE_ID --fingerprint SHA256
aglit models revoke LOCAL_CONNECTION_ID --device DEVICE_ID --fingerprint SHA256
```

A connected recipient picks up changes on its next folder sync. Offline access lasts up to ten minutes and expires sooner if the provider token expires. The original computer owns OAuth refresh. After replacing an API key, grant the replacement explicitly.

Aglit discovers a signed-in Codex account from the usual local Codex home.

**Account pools**

```sh
```

Use the local connection IDs from `aglit models accounts`. Pool members
must use the same provider. To use a pool for an employee, select the pool
as the model connection in that employee’s AI Model settings. Aglit
distributes requests among eligible accounts and keeps related requests
on the same account when possible.

**Custom chat endpoints**

In Desktop, open **Model proxying → Custom models → Add endpoint**. Enter
the base URL of a service running on that computer, such as
`http://127.0.0.1:8000`. Desktop accepts HTTP or HTTPS with
`localhost`, `127.0.0.1`, or `[::1]`. You can include a path prefix and
an optional trailing `/v1`. Keep credentials, query strings, and
fragments out of the URL. The local service handles upstream credentials.

- **Discovery (optional)** · `GET /v1/models` returns JSON with unique,
  nonempty model IDs of up to 128 characters. Return an OpenAI-style
  catalog such as `{"object":"list","data":[{"id":"example"}]}` or an Aglit
  catalog such as `{"models":{"chat":[{"id":"example","displayName":"Example"}]}}`.
  Select a returned ID or type one manually. Discovery has a 15-second
  deadline and a 256 KiB response limit.
- **Inference** · `POST /v1/responses` accepts an OpenAI Responses JSON
  request with the saved `model` ID. Return a Responses object for
  non-streaming requests and typed server-sent events with content type
  `text/event-stream` when `stream: true`. For text streaming, implement
  `response.created`, `response.output_text.delta`, and `response.completed`.
  Agent tool use also needs Responses function-call items and matching
  `function_call_output` inputs. Serve both routes directly. A Chat
  Completions server needs a Responses-compatible adapter.
  [Responses streaming events](https://developers.openai.com/api/reference/resources/responses/streaming-events).
  [Responses function calling](https://developers.openai.com/api/docs/guides/function-calling).

Check the service from the original computer before saving the endpoint.
Replace `example` with your server’s model ID.

```sh
curl -fsS http://127.0.0.1:8000/v1/models
curl -fsSN http://127.0.0.1:8000/v1/responses \
  -H 'Content-Type: application/json' \
  -d '{"model":"example","input":"Say hello.","stream":true,"store":false}'
```

**Optional Codex terminal** · `aglit codex` launches standalone Codex
with shared memories. It requires a signed-in Aglit profile with its
native Codex memory harness installed. Model setup and Aglit chats use
their configured harness automatically.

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
```

Tasks default to this computer. Create a draft with `--name` and one of
`--message` or `--file`. Pass `--status active` to create an active
task. Creating an employee task uses the enrolled device and the app’s
delegation checks. Use `--search` to filter and pass the returned `--cursor`
with the same filters for the next page.

### Chats

```sh
aglit chats list --employee EMPLOYEE_ID --limit 20
aglit chats get CHAT_ID --employee EMPLOYEE_ID --last 3 --json
aglit chats wait CHAT_ID --employee EMPLOYEE_ID --timeout 120 --json
aglit chats wait --any --timeout 120 --json
aglit chats wait --any --employee EMPLOYEE_ID --employee OTHER_EMPLOYEE_ID
aglit chats wait --any --all-employees
aglit chats send --employee EMPLOYEE_ID --model MODEL_ID --message "Summarize this week’s activity."
aglit chats send --employee EMPLOYEE_ID --message "Summarize this week’s activity."
aglit chats send --employee EMPLOYEE_ID --chat CHAT_ID --file follow-up.md
```

`chats list` includes the saved chat model and, when available, the latest tool
error as a short one-line summary. For a new chat, `--model`
selects a model from the target employee's active connection. Use `aglit models list`
on the target to see available models. Follow-ups use the existing chat's model.

`chats get` shows the newest visible assistant replies (one by default), execution
status, and todo summary. Use `--last N` for up to 100 replies and `--json` for
structured output. Omit `--employee` to read a chat on the local employee.

`chats wait CHAT_ID [--employee EMPLOYEE_ID] [--timeout SECONDS] [--json]`
listens for execution status changes without sending a message. The timeout
defaults to 300 seconds. Exit codes: `0` completed, `2` blocked, interrupted, or
failed, `124` timed out, and `1` for a CLI or connection error.

`chats wait --any [--employee EMPLOYEE_ID ... | --all-employees]`
returns when a scoped chat is waiting on a question or tool approval, or has
stopped with open todos. It also returns attention already present when invoked.
The output includes `sessionId` (chat ID), `title`, `employeeId`, `kind`
(`question`, `approval`, or `stopped`), and `text`. Without a scope it watches
this computer's employee. Repeat `--employee` to watch selected employees;
`--all-employees` discovers the current authorized roster. Other computers use
the existing private SSH connection and need a CLI supporting `--any`.
Execution-status events and the todo-attention change feed wake the command;
it does not poll chat lists. `--timeout` defaults to 300 seconds, and `--json`
prints one structured result. Exit codes are `0` for attention, `124` for a
timeout, and `1` for an unavailable employee, connection, or CLI error. A failure
in any selected employee's watcher fails the command instead of silently
watching a smaller scope.

Omit `--chat` to create a chat and send its first message. Use an exact chat
ID to send a follow-up. Chat sends return a queued acknowledgement. Keep the
printed request ID and use `--request-id UUID` to retry the same message after
an uncertain response. A chat on another computer requires the latest CLI
there and an existing authorized private SSH connection. Omit `--employee`
to use the employee installed on this computer.

### Approvals

```sh
aglit approvals list --chat CHAT_ID
aglit approvals approve APPROVAL_ID --chat CHAT_ID
aglit approvals approve APPROVAL_ID --chat CHAT_ID --choice CHOICE_ID
aglit approvals reject APPROVAL_ID --chat CHAT_ID --reason "Use the staging branch instead."
```

`approvals list` shows a chat's pending tool approvals and questions with their
IDs. CLI approval changes are unavailable: its profile-wide SDK credential does
not establish the originating agent chat or prove a human decision. Use the
original Console approval UI, or the native `p1_approvals` tool with its genuine
caller context. Native self-approval and any required authentication still apply;
a caller-supplied chat ID or environment variable is not approval authority.

### Passwords

```sh
aglit passwords list
aglit passwords list --query google
aglit passwords fill --tab TAB_ID --selector 'input[type=password]' --origin https://accounts.google.com
aglit passwords fill --app APP_ID --window WINDOW_ID --website SITE --account NAME
aglit passwords fill --prompt
```

`aglit passwords fill` asks this computer to enter a saved password into one
exact target: a browser tab's password field, a Mac app window, or a waiting
macOS password prompt. The command names the account and the target. Desktop
reads the saved value and enters it. The command prints only success or a
reason; it never prints, receives or stores the password. `passwords list`
shows saved account names, never values.

Without `--account`, the one saved account for the site is used; if several
are saved, the command lists their names and stops. A browser fill works only
on the site the credential was saved for. Pass `--chat CHAT_ID` for the chat
that owns the browser tab; an agent's terminal supplies it automatically.

A caller that is not a person may be held for approval. The approval appears
in the Aglit app on this computer and is answered there. The command waits up
to `--timeout` seconds (120 by default), then reports that it is still
waiting. Sign-ins that have no password, such as an emailed code, are not
covered.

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

`messages send` queues a follow-up on an existing task.
Use `--file` in place of `--message` for multiline follow-ups. Agents can
pass their original `--source-session UUID` for audit context.

## Self hosting

### One deployment configuration (preview)

A deployment describes the API host pool, its public address and its storage
owner. It does not initialize a company or change this computer's account server.
Keep the topology in one file, for example `aglit.deploy.json`:

```json
{
  "version": 1,
  "origin": "https://aglit.example.com",
  "hosts": ["api-a.example.com", "api-b.example.com"],
  "storage": "api-a.example.com"
}
```

The host list is the desired API capacity. The storage host is explicit so
reordering the list cannot silently move the database. The deployment layer is
responsible for deriving OpenOrange client settings, proxy membership and the
blue-green rollout policy internally; engine tokens, client identifiers and
security switches are not topology fields.
Tailscale DNS names identify local-network hosts. HTTPS origins can describe
existing cloud hosts using the same topology format.

```sh
aglit server validate --config ./aglit.deploy.json
aglit server deploy --config ./aglit.deploy.json
```

**These commands currently validate and preview the topology only.** Their output
reports `applySupported: false`; `deploy --apply` refuses to change any hosts.
Automatic trusted-host provisioning, credential management, cloud adapters and
live blue-green execution are unfinished. OpenOrange portability does not by
itself provision infrastructure on every cloud. No `server init company` step is
needed to describe or preview a deployment.

### Existing single-server setup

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

The wizard offers the standalone server and OpenOrange. It configures one OIDC
provider per run with experimental tsidp, Google or custom OIDC presets. Existing additional
providers remain unchanged. Google fills its issuer automatically but requires
your own registered Web OAuth client and secret.

For local Tailscale login, the default **managed** option downloads a pinned,
checksum-verified tsidp release, creates a dedicated private identity, and prints
its first-time Tailscale enrollment link. Your tailnet administrator must permit
client registration from the setup computer to that identity. The CLI never
edits tailnet policy. It registers the OIDC client automatically and stores its
credentials and persistent node state in the owner-only environment directory.
`server start` supervises that identity alongside the server, reusing its state
on restart. Choose **existing** to supply your own tsidp issuer and client.
Neither option enables Funnel or creates a public endpoint. tsidp is an
experimental BSD-licensed community project; Tailscale account plan limits apply.
Users must sign in from a user-owned Tailscale device: tagged server/controller
nodes have no user identity and tsidp rejects their account login. tsidp 0.0.20
also omits `email_verified`. Aglit requires that signed claim; keep this check
enabled. A tailnet administrator must explicitly map `extraClaims.email_verified`
to `true` only for identities whose email the trusted upstream provider verifies,
scoped to the dedicated tsidp node. Do not assert it for arbitrary tailnet members
or email-like GitHub/passkey identities. First-time setup therefore includes a
small admin policy step; it is not an unattended zero-touch login service.

For `local`, setup selects Tailscale first and fills its HTTPS hostname when the
local client is connected. Existing HTTPS/VPN proxies and development-only
loopback are also available. Login selects the experimental `tsidp` preset first
for a new provider; Google and custom OIDC remain available. Existing ingress choices are retained when editing the same target.
OpenOrange suggests existing HTTPS. Tailscale ingress and OIDC login are separate.
The setup wizard preserves existing Serve routes and tailnet access policy.

```dotenv
AGLIT_TARGET=local
AGLIT_INGRESS=tailscale
AGLIT_APP_ORIGIN=https://<your-tailscale-https-hostname>
AGLIT_PORT=59090
AUTH_PROVIDERS='[{"id":"work","type":"oidc","displayName":"Work","issuer":"https://login.example.com","clientId":"aglit","clientSecret":""}]'
```

The profile defaults to the built-in Anywhere Access relay. Desktop connects
outbound over WSS using its enrolled device key.

The origin is the exact URL clients use, including the scheme. The server
listens on loopback. For Tailscale, use the HTTPS hostname shown by Tailscale
Serve and forward it to the loopback listener.

With a custom HTTPS domain, set `AGLIT_INGRESS=existing-https` and point your
existing reverse proxy or load balancer at the listener. The proxy must support
WebSocket upgrades and streaming responses. Use `loopback` for HTTP development
on the same computer.

### Run Aglit with OpenOrange

Install OpenOrange on the server host and ensure the `orange` executable is on
its PATH. Use OpenOrange 1.0.3 for the locally exercised setup.

```sh
aglit server init company
aglit server validate company
aglit server start company
```

Select `open-orange` in the setup wizard. The wizard asks for direct device routing:
choose `tailscale` and enter your registered device tailnet DNS domain, or choose
`public` and enter your private HTTPS device-origin template containing `{deviceId}`.
It saves the server options in the private `.env` profile. For example:

```dotenv
AGLIT_TARGET=open-orange
AGLIT_SERVER_OPTIONS='{"deviceTransport":"tailscale","tailscaleDomain":"tail12345.ts.net"}'
```

In that example, the runner needs access to the desktops' registered HTTPS
listeners on the tailnet. For a company VPN with managed device DNS, select the
`public` transport and set `deviceApiOrigin` to your private HTTPS device hostname
template. The built-in outbound relay requires the standalone server.
For native Apple push, the OpenOrange runner starts a local HTTP/2 adapter.

For local evaluation, choose local storage in the wizard and leave `RIVET_ENDPOINT`
unset. OpenOrange starts a local Rivet Engine in the Aglit state directory.
This mode does not need the shared-engine JSON file or its token file.

#### Shared storage across multiple computers

Shared-engine setup currently requires operator provisioning. The CLI does not
yet create the engine, provision credentials automatically, join additional API
hosts, or perform a live data migration. The steps below describe that current
operator flow, not an automatic multi-computer installation.

Security is required. Shared-engine connections must use authenticated HTTPS
with valid certificates; there is no insecure mode. The CLI refuses an inherited
`NODE_TLS_REJECT_UNAUTHORIZED=0`, requires owner-only configuration and credential
files, and keeps engine credentials out of installer commands. Automatic secure
credential provisioning remains unfinished; do not treat the manual token-file
step below as the intended finished setup experience.

For multiple API devices sharing one storage device, choose shared storage in
`aglit server init company`. Each Unix API host needs OpenOrange and the installed,
pinned `aglit-server` runtime. Provision a private Rivet Engine on the storage host
first; the wizard connects to an existing engine and does not install or manage it.
The engine can run on your own computer. `tokenFile` is the credential for that
self-hosted engine, not a requirement to use Rivet Cloud or obtain a cloud account.
Clients on other computers still need an authenticated connection to the engine.
Set `AGLIT_OPEN_ORANGE_CONFIG_FILE` in each private profile to an absolute JSON
configuration path. The wizard also prompts for this path:

```dotenv
AGLIT_TARGET=open-orange
AGLIT_OPEN_ORANGE_CONFIG_FILE=/absolute/private/open-orange.json
```

```json
{
  "version": 1,
  "endpoint": "https://storage.example.com",
  "namespace": "company",
  "tokenFile": "/absolute/private/rivet-token"
}
```

The optional `pool` selects an existing engine pool. Keep both files owned by the
server account, mode `0600`, outside source checkouts and without symlinks or hard links. `tokenFile` contains
only the engine token; keep it out of shell arguments, source, logs and shared
configuration examples. The CLI validates the files and passes engine credentials
only to the installed server process. If the profile pins `AGLIT_SERVER_VERSION`,
install that version separately and pass `--runtime-bin /absolute/path/aglit-server`;
the CLI does not give engine credentials to an npm installer.

Every API host must use the same endpoint, namespace, pool, installation keys,
OIDC settings and server version. Provision the common installation identity at
`<state-dir>/installation-keys.json` through your existing protected secret
management before starting additional clients. The CLI refuses to invent a new
identity when a shared-engine profile is selected. Do not share complete state
directories between running processes. Use one public API origin and an existing
HTTPS ingress/load balancer, with the same registered OAuth callbacks.

```sh
aglit server validate company --probe-auth --runtime-bin /absolute/path/aglit-server
aglit server start company --runtime-bin /absolute/path/aglit-server
```

Shared storage requires authenticated HTTPS with valid certificates. It can use
Tailscale, a company VPN, or another correctly secured network; Tailscale is not
required by the engine connection. Keep the engine private with firewall/access
policy and restrict its token to the intended deployment. Aglit does not configure
those policies. API ingress, device transport and OIDC login are separate choices.

HTTPS encrypts the API-to-engine link. This is not whole-database end-to-end
encryption: existing device-encrypted envelopes retain their application
protection, while the API/storage hosts can read server-side account, session and
routing metadata. Treat all API/storage hosts as trusted infrastructure. Configure
disk and backup encryption on the storage host, restrict administrator access,
protect installation keys and rotate compromised engine credentials. One storage
device remains a single point of failure. Verify authenticated cross-client
reads/writes and authorization before directing users to a multi-device setup.

Use a fresh state directory for OpenOrange. Migration from a standalone
installation or an existing local OpenOrange engine is a separate operation.
Shared profiles reject legacy path-dependent Worker identities rather than
silently selecting a different store. See the
[OpenOrange deployment guide](https://openorange.dev/docs/deploy/#self-host)
for provisioning a private Rivet Engine. An isolated two-computer OpenOrange
qualification verified shared reads/writes, authorization rejection and persistence
through one client restart using authenticated SSH loopback forwards. This does not
qualify the final HTTPS ingress, complete Aglit application journeys or a live data
migration. Cloud deployment and live desktop streaming require validation.

### Check or connect to your server

```sh
aglit server check local --probe-auth
aglit server validate --config /path/to/server.json
aglit init --server https://aglit.example.com --auth-provider work
```

`check --probe-auth` checks the local configuration and probes OIDC discovery.
Use `--config /path/to/env.config` for an explicit dotenv profile or pass an
existing `server.json` with its adjacent `auth.env`. Local validation, checks, and starts accept `--state-dir`,
`--secrets-file`, `--license`, and `--runtime-bin`. Choose this server’s
HTTPS origin and sign-in provider in guided setup. To reset a saved company
server, choose the CLI environment default during `aglit init`.

[Aglit AI Terms of Service](https://aglit.ai/terms/)
