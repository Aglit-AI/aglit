# Host VM Capture Agent

Host-only bridge for managed VM display capture and VM-scoped input.

The guest Aglit app remains the source of truth for `deviceId`, auth, tools, chat state,
audit logs, and tunnel registration. This package only captures and controls the VM
console surface owned by the physical host.

## Run

```sh
pnpm --filter @aglit-ai/host-vm-capture-agent run build
AGLIT_HOST_VM_CAPTURE_TOKEN=... \
AGLIT_HOST_VM_CAPTURE_ADAPTER=auto \
AGLIT_HOST_VM_CAPTURE_VM_NAME=tahoe-base \
pnpm --filter @aglit-ai/host-vm-capture-agent run start
```

Defaults:

- bind: `127.0.0.1`
- port: `51874`
- adapter: `auto`

## API

- `GET /health`
- `GET /frame`
- `POST /input`

Every request except `/health` requires `Authorization: Bearer <token>` or
`x-aglit-host-vm-capture-token: <token>` when `AGLIT_HOST_VM_CAPTURE_TOKEN` is set.

Input coordinates are normalized to the captured VM console window, not the physical host.
