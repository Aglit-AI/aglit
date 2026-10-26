# Native OAuth provider bridge

ChatGPT keeps its existing pinned Codex OAuth path. Claude, Grok and Muse use the
pinned CLIProxyAPI SDK in-process, then the same pinned Codex agent/tool harness.
Native capability advertisement is false unless the Go archive is linked.

The native registry supplies the authenticated account namespace. The Swift bridge
keeps SDK credentials under Application Support/OnDeviceProviderProxy/<namespace>/<provider>,
with complete file protection and backup exclusion. One SDK account/provider lease
may run at a time. Timed-out start/stop handles stay owned until Stop succeeds;
old bridge invalidation and old login cleanup cannot stop a newer owner's lease.

A fresh native nonce protects the ephemeral 127.0.0.1 listener. Swift retains its
handle, port and nonce; JavaScript receives only provider/model display data.
Codex thread/start and thread/resume receive a native-injected custom Responses
provider. Its config references a native environment header name, rather than
persisting the bearer value. WebSockets are disabled for the POST-only bridge.

Catalog admission mirrors model-proxy-service/src/oauth-proxy-library.ts: exactly
one active provider credential, account model registry intersected with offered
models and text-only model definitions; Grok additionally checks its account model
endpoint. A catalog or OAuth completion does not mark the phone connected. A real
hidden model turn through the Codex harness must succeed first. Setup save verifies
the chosen model again. Provider changes revoke pending connection generations.

Build the Go archive with scripts/mobile/cli-proxy-embed/build.py. Enable
AGLIT_PROXY_EMBEDDED in Swift flags and link the matching archive plus Foundation,
CoreFoundation, Security and libresolv. The iOS project registers both
MobileProviderProxyModule.swift and MobileProviderProxyModule.m. Generated QA
projects need the same source registration. Default builds without the flag retain
Codex and advertise other providers as unavailable. Device and simulator archives
are distinct; compilation and linking do not prove OAuth or tool inference.
