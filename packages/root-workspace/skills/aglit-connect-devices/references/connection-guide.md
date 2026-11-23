# Aglit device connection guide

Start with [setup readiness](setup-readiness.md) for first-time setup or missing desktop/browser control. Preserve existing enrollment and model choices during repair.


## Self-hosted account server and private networking

Use the company Aglit HTTPS address in **Account server** on Desktop or **Use a company server** on Mobile. A saved choice overrides the app's environment default. Use the same server on the computers and phones that should share an account.

For most cloud, VPC, and VPN deployments, leave the server on its default outbound relay. Put one HTTPS reverse proxy or load balancer in front of the server's loopback listener. Desktops connect to that endpoint after the user enables Anywhere Access and completes OS approval. Phones connect to the same endpoint. There are no per-computer DNS records or inbound listeners in relay mode.

On a server release with transport discovery, operators can set `AGLIT_APP_ORIGIN=https://aglit.example.com` and `AGLIT_DEVICE_TRANSPORT_PROVIDER=relay|cloudflare|tailscale|custom`. Cloudflare and custom VPN/VPC deployments use an operator-configured device HTTPS hostname template. The network operator can publish a private CNAME to a reachable hostname, or an A/AAAA record for an address. The HTTPS certificate must cover the hostname the Aglit server actually uses.

For Tailscale device transport, enable MagicDNS and HTTPS certificates for the tailnet. Set `AGLIT_TAILSCALE_DOMAIN` to the tailnet's actual `.ts.net` suffix. Sign in to Tailscale on the server and each participating desktop using the normal installation flow. Allow the Aglit server to reach the desktops on the advertised Serve port. On a compatible Desktop, enable Anywhere Access. The app configures a private Serve listener, registers its address with the server, and refreshes it automatically. An incompatible listener on the same port or missing local Serve permission appears as a setup error.

For a custom **account server** hostname such as `aglit.example.com`, add an A/AAAA record in your private DNS zone pointing to the Aglit reverse proxy's tailnet address. Configure that zone's nameserver as a restricted nameserver in [Tailscale DNS](https://tailscale.com/docs/reference/dns-in-tailscale). Install a TLS certificate valid for the custom name on the proxy. Tailscale Serve's own certificate covers the MagicDNS hostname.

On the server host, run:

```sh
tailscale up
tailscale status
tailscale ip -4
```

If you use Caddy for the custom hostname, install its certificate and key on the proxy, then use a site block like this:

```caddyfile
aglit.example.com {
    tls /etc/aglit/tls/fullchain.pem /etc/aglit/tls/privkey.pem
    reverse_proxy 127.0.0.1:59090
}
```

Validate and start the proxy with `caddy validate --config /etc/caddy/Caddyfile` and `caddy run --config /etc/caddy/Caddyfile`, or reload the existing Caddy service after validation.

After setting the private DNS record and starting the HTTPS proxy, check from another enrolled tailnet device:

```sh
dig +short aglit.example.com
curl --fail https://aglit.example.com/health
```

On a desktop, `tailscale serve status` can confirm the app created the listener. Verify Anywhere Access from a second device by opening the enrolled desktop and completing its usual verification. Repeat after restarting the desktop app to confirm recovery.

## What connects to what

Install Aglit Computer Use on each supported computer you want to reach. Setup registers that computer to your signed-in Aglit account and enables Anywhere Access. Connect through Aglit Console using that account. Repeat enrollment on each additional target; use distinct names such as “Office Mac” and “Home PC”.

This guide reflects the installed CLI 1.0.17488 README, help, and SSH implementation, inspected November 6, 2026. Desktop availability is independent of CLI publication. The documented installer supports Apple silicon Macs and Windows x64; a qualified runtime release is required. Other target platforms are not established by these sources.

## Enroll a computer

Run in a terminal **on the target computer**, with Node.js 22 or later and pnpm available:

```sh
pnpm add -g @aglit-ai/cli
aglit init
```

The guided flow asks for a computer name and provider, opens Aglit's Google sign-in, requests required OS permissions, and enables Anywhere Access. It detects existing Codex/Claude logins and asks when multiple usable providers exist. A detected login is not proof that model inference works.

To supply the name and provider explicitly:

```sh
aglit init --name "Office Mac" --provider codex
```

Use `--provider claude` when that is the user's choice. On another target, choose its own name. Sign into the same owning Aglit account to collect personal computers under that account.

For non-interactive callers:

```sh
aglit init --json --name "Office Mac" --provider codex --account owner@example.com
```

Replace the example email with the user's actual account. `--account` checks the signed-in identity; it does not sign in as that address. JSON mode skips prompts but does not bypass first-time login or OS consent. On macOS, grant Screen Recording and Accessibility to the Aglit app when requested. If consent is denied, remote access stays disabled; grant it in System Settings and rerun setup. A screen-recording grant may require an app restart.

Windows releases can require explicit unsigned-release acceptance. Explain the installer result and let the user choose before using `aglit install --accept-unsigned-windows`; do not put that opt-in in the default setup command.

## Connect through Console

Successful registration returns a direct Console link as `employeeUrl` in JSON output. Use that actual URL and deployment origin rather than fabricating a domain or device/employee ID. On a signed-in controller, prefer `aglit console` below to open the owning account with device verification completed. A browser opened manually retains the normal sign-in and security-code flow.

On a configured local installation, look up the authorized employee and device IDs:

```sh
aglit employees list
aglit devices list
aglit devices list --employee EMPLOYEE_ID
```

A device appearing in these results does not establish a live desktop connection. If there are multiple similarly named computers, resolve the intended target before acting.

On the target, inspect or manage access:

```sh
aglit status --json
aglit ui
aglit enable
aglit disable
```

`status` distinguishes local access enablement from tunnel connectivity and reports permissions/provider state. Verify a desktop connection by observing the intended target's live view and, when authorized, a harmless interaction. Do not report end-to-end control merely because setup succeeded.

Closing the Desktop window leaves Aglit running in the background. Explicitly quitting from its tray/menu stops the app. A sleeping, offline, or stopped computer may require local attention.

## Open an authenticated browser from the CLI

On an already signed-in, enrolled computer with Anywhere Access enabled:

```sh
aglit console
aglit console --device DEVICE_ID
aglit console --employee EMPLOYEE_ID --device DEVICE_ID
# Local source Dev:
aglit-dev console
# Installed staging:
aglit-staging console
```

The CLI environment selects the endpoint; do not pass a server URL. The command
opens the normal browser, restores the existing Aglit account login and completes
device verification automatically. Existing Google-based native logins work even
when they predate saved browser-session cookies. First-time account login,
required passkeys, native consent and local access approval remain in force.

The enrolled computer signs a one-use encrypted handoff that expires after two
minutes. Its private device key stays on that computer. The browser creates its
own encryption/signing keys and receives the existing device-authorized enrollment
needed for E2E sessions. In Console, select another trusted enrolled device and
verify its live desktop. Use the WebRTC viewer for authorized visual control,
including the existing keyboard, pointer and device toolbar controls. Confirm a
harmless action with visible readback before claiming input works.

For programmatic work on supported Macs, run `aglit ssh list`, then
`aglit ssh DEVICE_ID --command "hostname"`. Use the registered device ID, not
the employee ID or OS hostname. The CLI resolves the target's trusted enrolled key;
do not request a fingerprint or disable host verification. Over that existing
authorized SSH connection, discover the installed Aglit SDK and employee identity,
then invoke the same canonical tool actions used by MCP. The plugin supplies
instructions; it does not add an SDK, MCP connection, device trust or permissions.

Check the installed `--help` and compatible native runtime. Package or plugin inclusion alone does not establish that an older installed runtime supports these commands. Verify the selected original computer and preserve its active work. Offline targets still need their existing service restored.

## Git on a newly enrolled device

The onboarding goal is for a newly enrolled device to receive the project
automatically and use ordinary Git in that checkout. Confirm the project has
synced, check `git --version`, and install Git through the OS if needed. Run
`git ls-remote origin HEAD` from the synced checkout to verify GitHub access
before claiming the device is ready.

Enrollment sets up project sync; it does not configure GitHub authorization.
Reuse the original computer's working GitHub login or repository-scoped Git
configuration. If the user explicitly authorizes sharing a GitHub credential
with the intended team, use `p1_passwords` through that team's private channel.
Sharing a credential does not automatically configure Pipeline Git or terminal
Git on receiving computers. Keep each computer's Git configuration scoped to
the authorized repository and credential; do not install a shared key as a
global Git identity. Keep private keys and tokens out of project sync and
repositories, and verify access to the exact repository before claiming the
computer is ready.

## Phones, simulators, and other peripherals

After enrolling the control host, use the [device integration guide](device-integration.md) for discovery and assignment, iOS simulator keyboard/idb setup, Android USB authorization, and registering a vendor app or localhost device UI. These capabilities require the corresponding installed runtime schema and adapters. They do not imply standalone iOS, Android, or IoT computer enrollment.

## Private SSH between Macs — conditional

The installed README labels this a source implementation requiring a compatible native release and a real two-device acceptance run. The CLI implementation restricts outgoing connections to macOS and documents Windows SSH as unavailable. Treat this as conditional until the actual runtime and a connection succeed.

On each Mac, after enrollment:

```sh
aglit ssh status --json
```

SSH follows the existing OS-approved Anywhere Access setting. On the controller, select an enrolled registered device:

```sh
aglit ssh list
aglit ssh DEVICE_ID
```

Replace DEVICE_ID with the exact registered device ID, not an employee ID or hostname. The command resolves and verifies its key from account Personal enrollment automatically. Missing enrollment or a key mismatch fails closed.

For an authorized, harmless identity check:

```sh
aglit ssh DEVICE_ID --command "hostname"
```

If the target requires an Anywhere Access security code, connect interactively and enter the code displayed on that target. Codes are not printed in its terminal. The prompt requires a logged-in graphical desktop session. Do not turn off two-factor access to work around a prompt.

This path uses Aglit's authenticated private transport; it does not require router port forwarding or enabling macOS System Remote Login. Preserve strict host verification. Disable Anywhere Access in local user settings, retaining its OS approval boundary, when the user requests disabling SSH.

## Reuse a remote computer with less wrapping

Delegate independent QA through `p1_employee` when another employee can work while
you continue. For a short check, reuse the selected computer's existing app or test
environment through its authorized Console or tools yourself; another provider
run is not required. Check current owners, input reservations and host capacity.

Keep the verified employee/device binding, original task/session and native
browser/app handles across related actions. Prefer a currently advertised remote
tool adapter when it supports the action. If SSH is required, discover the installed
SDK and environment once, then reuse a small task-scoped helper rather than writing
nested JSON-RPC, shell and SDK bootstrap code for every action. The SDK supplies
JSON-RPC defaults; the verified target employee and its owning session remain
explicit. Inside an authorized remote SDK script, the helper can be:

```js
const { executeTool } = require('@aglit-ai/sdk');
// employeeId and sessionId are the verified target and its existing owning chat.
const call = (name, args) => executeTool({
  employeeId,
  request: { _meta: { sessionId }, params: { name, arguments: args } },
});
const result = await call('p1_system', {
  action: 'get_system_prompt',
  x_aglit_ai_tool_reason: 'Inspect effective instructions',
  x_aglit_ai_risk_score: 0,
});
// Inspect the documented result; return relevant findings and original proof IDs.
```

Batch known related actions in one admitted SSH command where practical; keep
approvals, dependent actions and uncertain mutations sequential. Reuse an
interactive connection only when the installed CLI/runtime supports it. Do not
retain detached helpers, copy credentials, bypass approvals or build a parallel
execution service. A saved helper must not embed another task's identity.

Return relevant status, errors, execution IDs and original resource/proof links.
Keep full evidence available on the owning device and fetch it when needed;
avoid repeatedly printing full envelopes, base64 screenshots or complete logs.
Never truncate an error into success or replay an uncertain action for cleaner
output. This reduces repeated context; token savings still require measurement.

## Troubleshooting

| Observation | Next step |
|---|---|
| `aglit` is missing | Install the CLI on the intended supported computer; confirm Node.js 22+ and the package-manager binary path. |
| Unsupported platform or no qualified Desktop release | State the platform/runtime limit. Installing the CLI alone does not add support. |
| Sign-in or native permissions incomplete | Have the user complete that local step, then rerun `aglit init`. |
| Wrong signed-in account | Rerun interactive `aglit init` and use its account step. Account switching revokes the old cloud access. |
| Enabled but no connected tunnel | Inspect target runtime, network, and account status; do not call it a working session. |
| Runtime stopped | Open it with `aglit ui`, then recheck status. |
| Command missing from the runtime | Inspect `aglit update --check`; update when appropriate, then retry. CLI and native runtime releases are distinct. |
| Browser extension missing | Run `aglit browser status --json`, then `aglit browser setup` if browser control is needed. Check Computer Use readiness as well; require an actual connected browser before claiming browser control works. |
| Browser setup succeeds but control does not | Extension installation is separate from browser-control connectivity; verify an actual session. |
| SSH unavailable or unknown command | Check compatible macOS runtime support; use Console desktop access where available. |
| SSH fingerprint mismatch | Stop and verify the target's identity locally or through a trusted channel. |
| Login opens an existing ordinary Aglit Desktop | The README documents a shared-port coexistence limitation. Report it; do not invent a callback-port workaround or terminate unrelated sessions. |

## Ownership and access boundaries

Setup creates a Personal computer. Team invitations and membership do not automatically share it. `aglit teams init` and team invitations are separate workflows and do not prove an authoritative team-device access binding.

Installing this skill in ChatGPT or Claude does not install a runtime on another computer, create an authenticated MCP connection, or grant access to the user's devices. Use only tools actually configured for the selected target; do not assume an existing Aglit MCP integration points at that target.

`aglit uninstall` revokes access and purges this installation's private state. It is not ordinary connection troubleshooting. Use `aglit disable` to stop Anywhere Access when that is the requested outcome.
