# Embedded mobile OAuth proxy

This native library reuses the desktop-pinned CLIProxyAPI 8.0.39 source
(`ceb045a129d43f805e93a5e4aef3a59b108f34f7`). It contains the actual SDK
OAuth, account refresh and Responses translation. It does not launch a CLI,
enroll a device, expose credentials to JavaScript, or implement a new OAuth
client. Existing mobile Rust Codex remains independent.

## Build

Use a task-local official Go 1.26.10 darwin-arm64 toolchain and the source archive
from `https://codeload.github.com/router-for-me/CLIProxyAPI/tar.gz/ceb045a129d43f805e93a5e4aef3a59b108f34f7`.
`build.py` verifies the source archive hash, applies two scoped native adapter
hooks, and compiles with the installed Apple SDK or Android NDK. Outputs and caches stay outside
Git. It runs no service, user login, inference, tests or formatting.

```sh
python3 scripts/mobile/cli-proxy-embed/build.py \
  --source-archive /absolute/task-tooling/cliproxyapi.tar.gz \
  --go /absolute/task-tooling/go/bin/go \
  --output /absolute/task-tooling/native-build \
  --cache-root /absolute/task-tooling \
  --target simulator
```

Android reuses an output directory only when it carries this builder's matching source ownership marker. Apple targets require a fresh output directory. The simulator target uses
`arm64-apple-ios15.1-simulator`; `device` selects the iPhoneOS SDK. Link the archive
with Foundation, CoreFoundation, Security and libresolv. The generated C header
defines the ABI. The integrating Swift module may use `AGLIT_PROXY_EMBEDDED` to
make the dependency explicit; this source does not change app build settings.

For Android, pass `--target android --android-abi arm64-v8a --android-ndk /absolute/ndk` (also supports `armeabi-v7a`, `x86`, `x86_64`). The output is `libaglit_mobile_proxy.so` with a fixed SONAME and 16KiB page alignment. Android uses Go's `c-shared` mode. The pinned `anet` Android dependency requires its documented `-ldflags=-checklinkname=0` option with current Go versions. The app's CMake target imports this library and exposes the same C ABI through its private JNI bridge.

Two upstream adaptations are applied with exact-source checks:

* `api.WithListener` transfers an already-bound `127.0.0.1:0` listener into the
  SDK. The returned port belongs to the actual retained listener; there is no
  reserve-close race or binding to other network interfaces.
* `api.WithNativeOAuthSaveGuard` holds the native lifecycle barrier around the
  entire management credential save and runtime synchronization. This is needed
  because upstream OAuth polling uses background contexts. Stop cancels owned
  OAuth states and waits an in-flight save; late poll completions cannot save
  credentials after native account handoff.

OAuth client details, callback URI, token exchanges, provider executors and
Responses translation are unchanged. This is an owned pinned-source adapter,
not an upstream mobile release.

## Native ABI and custody

The Model Account Pool uses a separate, nonce-bound loopback listener. Only an
authorized streaming `POST /v1/responses` reaches its dispatcher. Native code
retains the nonce and lease; React Native relays the request through the verified
team device channel without downloading or storing the pool's credentials.
The listener stops with the native provider lease.

Run its transport tests without the upstream SDK or a mobile SDK:

```sh
CGO_ENABLED=1 go test -race scripts/mobile/cli-proxy-embed/pool_loopback.go \
  scripts/mobile/cli-proxy-embed/pool_loopback_test.go
```

```c
char *aglit_proxy_start(char *accountDir, char *provider, char *nonceHex64);
char *aglit_proxy_stop(char *handle);
void aglit_proxy_free(char *json);
```

Calls belong on a native worker queue. Free every returned JSON string with
`aglit_proxy_free`. `provider` is exactly `claude`, `grok` or `muse`. The native
authenticated account owner derives a separate private directory for each
account namespace and provider, outside the mini computer filesystem. It must
never accept the directory, nonce, handle or provider transport from a webpage.
The native caller generates a fresh cryptographic 64-character lowercase hex
nonce. This ephemeral bearer capability protects loopback transport; it is not a
user-supplied provider API key.

Start returns `{ok:true,handle,port}`. A failed start returns `{ok:false,error}`;
the startup timeout also returns its `handle`, which the caller must retain and
stop. Start waits at most 15 seconds. Only one proxy instance is admitted because
the upstream SDK maintains process-wide registries. A fresh token-store object
is created per instance, so a cancelled old refresh cannot observe a later
account's credential directory.

Stop returns `{ok:true}` only after the SDK service and credential-save barrier
finish. Its 35-second timeout returns `{ok:false,error}` and retains ownership;
retry the same handle before starting another account. A stale handle cannot
stop a newer instance. Upstream background OAuth waiters have no join API: their
states are cancelled and further credential commits are denied, rather than
claiming all such goroutines were joined. State capture also handles cancellation
before the native caller receives the login response.

The app must stop its owned instance when changing account, cancelling login,
backgrounding or disposing the native host. No background execution entitlement
or external server is introduced. Private configuration is mode 0600 inside the
protected account directory and removed after service teardown; OAuth files stay
in its private `auth` subdirectory for the same account's next connection.

## Native HTTP adapter

Keep `port`, `handle` and `nonce` inside Swift. Send
`Authorization: Bearer <nonce>` to the exact `http://127.0.0.1:<port>` authority.
The middleware rejects non-loopback requests, browser Origin/Referer headers,
unknown paths, methods, duplicate/unknown selectors, other provider login routes
and configuration mutations. Request bodies are bounded to 4MiB.

The allowlisted native routes mirror desktop composition:

* `GET /v0/management/anthropic-auth-url?is_webui=false` for Claude;
  `xai-auth-url?is_webui=true` for Grok; `meta-auth-url?is_webui=true` for Muse.
  Successful upstream responses contain `url`, `state` and optionally
  `user_code`. Native code must validate provider HTTPS issuer allowlists before
  opening the URL. This does not open a browser itself.
* `GET /v0/management/get-auth-status?state=...` returns upstream `wait`/`ok`/error.
  `DELETE /v0/management/oauth-session?state=...` cancels one owned attempt.
* Claude retains `http://localhost:54545/callback`. Native browser handoff must
  validate the expected state and forward only code/state/error to the protected
  `GET /anthropic/callback` on the actual proxy port. The upstream public WebUI
  callback forwarder is deliberately disabled.
* `GET /v0/management/auth-files`, `auth-files/models?name=...`,
  `model-definitions/<provider-channel>` and `GET /v1/models` support native
  account-specific model admission. Channels are `claude`, `xai` and `meta`.
* Grok's `POST /v0/management/api-call` accepts only the desktop's fixed model
  catalog request to `https://cli-chat-proxy.grok.com/v1/models` with the exact
  `$TOKEN$` substitution headers. It cannot forward arbitrary URLs or methods.
* `POST /v1/responses` exposes actual SDK streaming translation to the existing
  Codex harness. Configure the custom provider with Responses wire format and
  `supports_websockets=false`; this bridge admits HTTP Responses only.

The Swift adapter must reuse the desktop's account/model intersection from
`packages/model-proxy-service/src/oauth-proxy-library.ts`: one active matching
account, account models intersect offered models, text-only modality definitions,
and Grok's live account catalog. OAuth completion or a saved file alone is not
inference readiness. Verify an actual selected-model Codex harness turn before
marking a provider ready. No non-Codex provider login or inference has yet been
validated by this build work. Gemini is not part of this pinned Host adapter;
Antigravity remains explicitly unsupported by the shared product contract.
