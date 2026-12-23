# Aglit World · isolated Staging host

See [ingress and public cost](ROUTING.md) and [character replies](REPLIES.md).
The optional echo fixture accepts only short masked unfragmented
frames up to 125 bytes. Never publish it or use it for authenticated play.

## Placement

Brian had no managed guests or Tart entries, 20 GiB free, load 2.87 on eight
cores, 74% reported free memory. Reserve one virtual CPU and 512 MiB. Runtime
used 109 MiB disk before a second 30 MiB rollback image. No additional spend.
Miki (47 GiB, 1.57) has a demo guest and two EFTO-429 entries. Milly (31 GiB,
2.20) runs CLI-E2E-Mac and Staging. Mike (18 GiB, 20.23) controls pipelines.
Agle (93 GiB, 8.81) owns Git. No demo VM or simulator lifecycle changes.

## Operator steps

On Brian use the private ~/.aglit-world-staging runtime. Set SOURCE to this
directory in the synced monorepo. Host Node 22 starts bridge.mjs via the
ai.aglit.world-staging user LaunchAgent with WorkingDirectory set to the
runtime, KeepAlive and RunAtLoad true. It starts at login after host reboot.
Linux boots directly into init and starts the game on every guest boot.
Only the serial bridge carries traffic. There is no virtual NIC, shared
folder, host disk or vsock. The supervisor owns the console and launches
Node with UID/GID 1001 and only PORT in its environment. Guest memory and
CPU are hard VM limits. The game heap limit is 160 MiB. Lifecycle events
rotate at 512 KiB with one backup. Child stdout and stderr are discarded.

Run from the runtime directory. Keep kernel and host launcher fixed during
game updates. Reserve a shutdown window because rooms live only in memory.

```sh
curl -fsS http://127.0.0.1:58182/health
bash "$SOURCE/deploy.sh" /absolute/path/to/reviewed-distribution
bash "$SOURCE/deploy.sh" rollback
```

The distribution needs server/index.mjs, static assets, no symlinks,
credentials or development files, no runtime downloads and no writable
storage. Listen on 127.0.0.1:8080 with GET /health, GET / and /ws. The
game team must support host-authenticated identity and written fallback.
No argument deploys the echo fixture. First write the exact external HTTPS
origin (including port, no trailing slash) to game-origin in the private
runtime directory. Keep this value stable in the project surface. The game
must omit X-Frame-Options, use frame-ancestors 'self' https://staging.aglit.ai
on Staging, and accept only its own exact HTTPS Origin on /ws. Production
needs a separate policy with only its own Console origin. Failed readiness restores the last
image. Only deploy trusted builds. No public release until sign-in, real
game load, update integrity and host security review pass.

For rebuild details see [runtime](RUNTIME.md).

## Bridge rollout and capacity

Save the host bridge and image together. Install the host bridge in the
private runtime and rebuild the guest from that same source. On the first
protocol migration deploy echo first so the next game release can roll back
to a compatible image. Restore both files if that first migration fails.

Each direction allows 64 KiB outstanding per stream. Write callbacks return
credit. Ready streams alternate in 8 KiB turns and respect serial backpressure.
The 128 stream cap includes HTTP and health checks. Guest events sample RSS,
available memory and CPU every three seconds. Compare idle and total deltas.

Keep preview private. The host proxy must answer /auth/status, handle
/auth/login and preserve validated Host on upgrades. Strip credentials before
forwarding. Repack without preview before switching to authenticated play.
