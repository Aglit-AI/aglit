# Local mobile employees

One isolated, persistent employee per physical phone. This is an opt-in local
development entry point; it does not enroll employees, alter the production
roster, change an existing employee's device assignment, or deploy anything.
This runtime advertises only `p1_codex_computer`, with the current `execute`
(`code`, `title`), `capture` (`target_variable`), and `close` action shapes. The
mobile profile exposes only the assigned iPhone through its returned cua API.

```mermaid
flowchart LR
  Operator[Local authenticated operator] --> Launcher[Host launcher]
  Launcher <-->|Private stdin/stdout| Worker[Networkless employee container]
  Worker --> State[Private named state volume]
  Launcher -->|Fixed inference endpoint only| Model[Existing ChatGPT account]
  Launcher -->|Validated low-level input only| Bridge[Original host phone bridge]
  Bridge --> Phone[Assigned physical phone]
```

## Start locally

Requires Node 24+, a working Podman engine, and the existing iPhone host bridge
on the original physical host.
On macOS the Podman engine uses one shared Linux VM, not one VM per employee.
Never pass phones through to that VM; their original physical host retains them.

From the repository root, generate the tool contract and build the local image:

```sh
node scripts/sync/sync-mobile-employee.cjs
podman build -t localhost/aglit-mobile-employee:dev \
  -f packages/desktop-app/scripts/mobile-employee/Containerfile \
  packages/desktop-app/scripts/mobile-employee
```

Create an operator-owned JSON binding outside Git with permissions `0600`:

```json
{
  "employee_id": "iphone-local",
  "platform": "ios",
  "device_id": "<the original host's paired iPhone UDID>",
  "bridge_url": "http://192.168.64.1:51873",
  "model": "<your existing account's configured model>"
}
```

Use a separate employee ID for each phone. `model` is optional and otherwise
uses the CLI default. Keep bridge authentication in the host's `AGLIT_HOST_IOS_BRIDGE_TOKEN` environment;
it is never forwarded to the worker.

```sh
node packages/desktop-app/scripts/mobile-employee/launch.cjs \
  --config /absolute/path/to/private-iphone-binding.json \
  --prompt 'View the phone and describe the visible screen.'
```

The original signed-in ChatGPT account is read from `~/.codex/auth.json` or an
explicit `--auth-file`. Only access to the fixed model endpoint uses it; neither
OAuth tokens nor refresh tokens enter the container. Authentication failures stop
the turn. Refresh/sign in through the original host account's supported flow;
the worker does not refresh, copy or rewrite it.

Select a nondefault Podman connection using `CONTAINER_CONNECTION=<name>` in the
operator's environment. `--engine` can select the Podman executable; no engine
command is exposed to the employee.

For a direct control diagnostic that needs no model account:

```sh
node packages/desktop-app/scripts/mobile-employee/launch.cjs \
  --config /absolute/path/to/private-iphone-binding.json \
  --control-only --control '{"action":"execute","code":"globalThis.phone = await cua.getApp(\"iPhone\");","title":"View iPhone"}'
```

Without `--prompt` or `--control`, stdin accepts JSON lines containing either
`{"kind":"prompt","text":"..."}` or
`{"kind":"control","arguments":{"action":"execute","code":"globalThis.phone = await cua.getApp(\"iPhone\");","title":"View iPhone"}}`.
Wait for `ready` before sending a command, and for completion before the next.
Closing stdin or interrupting the launcher stops its owned container. One-shot
runs stop automatically. The named volume preserves thread history for the next
invocation with that exact binding; no other phone can open it through the worker.
When the advertised tool contract changes, a fresh thread is started because
Codex restores dynamic tool definitions from stored thread metadata on resume.
The predecessor thread ID and its stored history are preserved; subsequent runs
with the same contract resume the new thread normally.

## Control contract and isolation

The mobile computer profile is defined in
`packages/types/schema/mobile-employee-computer.schema.json`. Initialize with
`execute` and code `globalThis.phone = await cua.getApp('iPhone');`, then read the
returned API documentation. Store persistent targets on `globalThis`; later
executions can call `await phone.click({x: 100, y: 200});` and the other documented
phone methods. `capture` with `target_variable: "phone"` returns original proof.
`close` clears JavaScript bindings without closing phone apps. The minimal mobile
profile rejects unsupported streaming/focus operations and low-level action names
at the public tool boundary.

The private host protocol uses
`packages/types/schema/mobile-employee-control.schema.json` for view, click,
drag, scroll, type and supported keys. It is not a separate advertised tool.
Run the generator after changing either schema. JavaScript executes inside the
networkless container; no JavaScript is forwarded to the host. Every resulting
low-level request still passes host validation. Coordinates refer to the last
screenshot's pixels; input requires a prior view. iPhone has no universal Back
key; use a visible back control.

The worker runs as a nonroot user with a read-only image, all capabilities
dropped, no-new-privileges, process/memory/CPU limits, private IPC, and
`--network=none`. Its only writable mounts are a private named state volume and
temporary memory. There are no host directory/device/socket mounts or published
ports. Even a compromised worker has no network path to the host or other phones.

The host admits phone requests over its owned container process's private stdio
pipe; there is no public gateway HTTP listener, caller-supplied identity, or
unauthenticated inventory endpoint. The frozen operator binding supplies the
phone and bridge. Every action is validated again on the host before capture or
input. Device selectors, URLs, filesystem paths, executable names, install
operations, shell commands and unknown fields are rejected. The worker never
receives the underlying bridge credential. The host relay has no shell execution interface.

Only one container can run for a given phone at a time. The gateway serializes
input and rejects overlapping/replayed request IDs, bounded to one local
invocation. It never automatically retries mutations. A transport failure is an
unknown outcome; view before further input. Audit events record the employee,
receipt, action and outcome without logging typed text or OAuth secrets.

Inference also crosses stdio: a private loopback Responses compatibility endpoint
inside the container forwards bodies to the host, which supplies authentication
and uses one fixed HTTPS destination. The worker cannot choose an upstream URL,
path, headers or credential file. Additional built-in model tools are not
advertised upstream. No generic TCP/HTTP proxy or host command executor exists.
The private endpoint and fixed upstream are defined in
`packages/types/schema/mobile-employee.openapi.json`; the same generator emits
the operation consumed by both processes.

Host bridge screenshot caches and normal phone-side effects still exist. The
employee has no API for choosing a host output path or accessing those caches.
The isolation boundary assumes the host container engine and phone bridge are
trusted; their existing broad interfaces are never passed to the worker.

## Acceptance before wider integration

Use a physical phone and the actual container path: view, harmless tap, typing
into a disposable field, a gesture, and visually inspected post-action proof.
Confirm a real model tool call and continuation after recreating the container.
Inspect the actual container's mounts, network, user and security settings; try
unauthorized paths, commands and device selectors. Verify an unknown control
causes no phone operation. Stop owned containers and any temporary engine afterward.

This entry point persists the employee's local Codex conversation. Production
Aglit task/approval scheduling, Console employee enrollment and notification
integration are not activated by this local profile. Those must use the existing
authenticated roster and canonical task path before any deployment.
