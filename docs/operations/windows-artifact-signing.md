# Windows Artifact Signing (Smart App Control)

Windows Smart App Control (SAC) and WDAC check **every PE image Windows loads**
(exe, dll, `.node`, `.pyd`), whenever and however it reached the disk. An
unsigned Aglit Desktop runtime is blocked at its first image: on Iris (SAC On)
CodeIntegrity events 3033/3077/3118 block `Aglit Computer Use (Staging).exe`
5.0.21801, its helpers, Python and native addons, and the CLI launcher fails with
`spawn UNKNOWN`. Self-signed certificates do not satisfy SAC.

Allen chose **Azure Artifact Signing** (formerly Trusted Signing, Basic plan) on
2026-11-24. The code path is in place but turned off by default. Windows builds
stay unsigned (`unsigned-build-only`) until a runner's native input selects a
certificate profile ([Switching a lane to signed](#switching-a-lane-to-signed)).

## 1. Azure setup (Allen; human-only)

Agents cannot create accounts, buy plans or handle the secret. Do these in the
Azure portal:

1. **Paid Azure subscription.** Pay-as-you-go is fine; there is no annual
   commitment. Free and trial subscriptions are refused. Sign-up:
   <https://azure.microsoft.com/pricing/purchase-options/pay-as-you-go>.
2. **Register the resource provider.** Subscription → Resource providers →
   `Microsoft.CodeSigning` → Register.
3. **Artifact Signing account, Basic plan** (<https://portal.azure.com/#create/Microsoft.CodeSigning>).
   Basic is about $9.99/month and includes 5,000 signatures; each extra signature
   costs about $0.005. Billing starts when the account is created and stops when
   it is deleted. Pick a region; the account's **Account URI** (for example
   `https://eus.codesigning.azure.net/`) is the endpoint.
   Budget: one Desktop build signs about 90 files (see the
   [inventory](#pe-inventory)), so 5,000 signatures covers about 50 Windows builds
   a month. Check usage in the first week of continuous Staging builds.
4. **Grant yourself the `Artifact Signing Identity Verifier` role** on the account
   (Access control (IAM)). Without it the next step is greyed out.
5. **Identity validation → Public Trust → Organization** for Aglit AI, Inc.
   Microsoft verifies the legal entity and its documents. It **cannot be
   expedited**; community reports say it can take 7+ days, and Microsoft may email
   for more documents. The validated legal name becomes the certificate subject
   (`CN=Aglit AI, Inc.` or similar), and the CLI requires `CN=Aglit AI`.
6. **Certificate profile → Public Trust**, bound to that validated identity (for
   example `aglit-public`).
7. **Signer identity.** Create an app registration (service principal). On the
   *certificate profile* (or the account), grant it **Artifact Signing
   Certificate Profile Signer** (older name: *Trusted Signing Certificate Profile
   Signer*) and nothing else. Create one client secret with a short expiry and a
   reminder to rotate it.
8. **Store the credential on each Windows build runner only**: Joe by default for
   Windows releases, and whichever runner builds the Windows Desktop Staging lane.
   Use an interactive desktop session (Chrome Remote Desktop), signed in as the OS
   account that runs that runner's Staging Pipeline service, because SSH sessions
   can't write to the user's credential vault:

   ```powershell
   cmdkey /generic:Aglit/AzureArtifactSigning /user:<tenant-id>/<client-id> /pass
   ```

   `cmdkey` prompts for the client secret, so it never appears on a command line.
   Never paste the secret into chat, the repo, Pipeline inputs or logs. Follow
   [Managed-device credential lookup](../agent-guidance/standing-policies.md#managed-device-credential-lookup).
   Record only *where* it is (device, OS account, target name), never the value.
9. **Send back** (not secrets): the **endpoint** (Account URI), the **account
   name**, the **certificate profile name**, and which runner(s) and OS account(s)
   hold the credential.

## 2. Runner setup (agents, after step 9)

On each Windows build runner, as the runner's OS account:

- Install the signing module once, from an elevated PowerShell or for the current
  user: `Install-Module TrustedSigning -MinimumVersion 0.5.0 -Scope AllUsers`
  (or `-Scope CurrentUser`). Builds never download it; the signer searches the
  AllUsers and CurrentUser module folders. On first use the module fetches
  Microsoft's signing client and signtool packages into its cache, so run one
  sign by hand before the first Pipeline build to warm that cache.
- **Build runners must not run SAC in enforcement mode.** A build compiles and
  runs its own unsigned binaries before anything is signed: node-gyp and cargo
  outputs, electron-builder's own native helpers (Iris blocked
  `@electron-internal/extract-zip` `index.win32-x64-msvc.node`, `workerd.exe`,
  `aglit-openvmm-proxy.exe` and the codex-rs `target` DLLs in its build trees).
  SAC machines like Iris are where signed builds get *run and verified*, not where
  they get built.

## Switching a lane to signed

The Windows Desktop lane (`packages/cli/.aglit/pipelines.yaml` → `windows`)
builds once. That one build feeds Staging and, after the manual **Production**
approval, Production. Its signing policy comes only from the building runner's
native input, `~/.aglit-ai/pipelines/native-inputs/desktop-app/windows.json`.
Pipeline writes that file with `unsigned-build-only` only when it is missing
(`packages/pipeline-app/src/device-pipeline-local-execution.cjs`).

To turn on signing, replace that file **between runs** on the build runner:

```json
{"kind":"aglit-package-cd-windows-native-input-v1","package":"desktop-app","windowsSigningPolicy":"signed","artifactSigning":{"endpoint":"https://<region>.codesigning.azure.net/","accountName":"<account>","certificateProfileName":"<profile>"},"inputs":{}}
```

Optional `artifactSigning` fields: `publisherSubject`, which pins the exact
certificate subject after the first signed build, and `credentialTarget`, which
defaults to `Aglit/AzureArtifactSigning`.

- **Staging** flips on the next Windows Desktop build. The build's Staging check
  in `packages/desktop-app/scripts/package-commands.cjs` accepts `signed` along
  with `unsigned-build-only`. A signed build needs no unsigned publication
  acceptance.
- **Production** gets a signed runtime only when Allen approves that signed build's
  Production step. Nothing else changes: the approval gate, release holds and
  publication flow are the same.
- To roll back, restore `{"kind":"aglit-package-cd-windows-native-input-v1","package":"desktop-app","windowsSigningPolicy":"unsigned-build-only","inputs":{}}`.

Check the first signed build:

1. The build log has `[windows-artifact-signing] N PE files valid: … Aglit-signed …`.
2. On Iris (SAC On), `aglit install` / update from Staging starts the app, and the
   CodeIntegrity log shows no new 3033/3077/3118 events for the new runtime.
3. `Get-AuthenticodeSignature` on the runtime exe shows `Valid` with issuer
   `Microsoft ID Verified CS …`.

## How signing works

The code is in `packages/desktop-app/scripts/utils/windows-artifact-signing.cjs`
and `.ps1`, wired into `electron-builder.config.cjs` by `configure()`.

- **Selection.** The native input becomes `AGLIT_WINDOWS_ARTIFACT_SIGNING_ENDPOINT`,
  `_ACCOUNT`, `_PROFILE` and optionally `_PUBLISHER`/`_CREDENTIAL`
  (`scripts/deploy/package-cd-windows-native-input.cjs`). No variables means
  today's behavior. Unsigned builds refuse these variables, and a signed Windows
  Desktop release with no signer at all fails instead of shipping unsigned.
- **electron-builder pass.** A custom `signtoolOptions.sign` (SHA-256 only) signs
  what electron-builder signs itself: the main exe, `.exe` files in
  `app.asar.unpacked` and extra resources, `elevate.exe`, and the NSIS installer
  and uninstaller. Files that already carry a vendor signature are left alone.
- **Tree pass (`afterSign`).** It walks the whole `win-unpacked` tree, finds PE
  files by their MZ/PE header (not by extension), signs every unsigned one, then
  inspects every PE file. The build fails unless all of them are `Valid`, and
  every file Aglit signed must have an `Aglit AI` subject and a
  `Microsoft ID Verified CS` issuer. ZIP and NSIS are built after this pass, so
  they contain the signed bytes.
- **Credential.** Only the PowerShell signer child reads the Credential Manager
  entry. It puts the secret in its own process environment for TrustedSigning's
  environment credential, removes it afterwards, and never prints it. Node, the
  build environment and logs never see it.
- **Pinned vendor payloads.** `cli-proxy-api.exe` (OAuth proxy) and Open Computer
  Use are hash-pinned and checked again after signing. On a signed build they are
  accepted when their only difference from the pinned bytes is the Authenticode
  signature (`pe-authenticode.cjs`: CheckSum and security directory zeroed,
  certificate table removed).
- **Hashes stay correct.** The CLI computes `executableSha256` (signed policy)
  and `treeSha256` (unsigned policy) from the extracted shipped archive at install
  time (`packages/cli/src/installation.cjs` `stageRuntime`), and the archive is
  zipped after signing, so both hashes cover the signed bytes. The CLI's
  signed-runtime check and `scan-github-release.py` accept the quoted subject form
  `CN="Aglit AI, Inc."` that Artifact Signing certificates use.
- **No thumbprint pins.** Artifact Signing certificates last about 3 days and
  rotate, so this path pins publisher plus issuer, never a thumbprint. The older
  certificate-store path (`publisher.certificateThumbprint`) is unchanged.

## PE inventory

This is Desktop Staging 5.0.21801 on Iris (`…\runtimes\5.0.21801-ixU2V4\runtime`),
130 PE files. 89 are unsigned; Aglit signs those. 41 already carry a vendor
signature and are kept as they are.

| Files (relative to the runtime) | Count | How it is signed |
| --- | --- | --- |
| `Aglit Computer Use (Staging).exe` | 1 | electron-builder pass (after icon/version edit) |
| `ffmpeg.dll`, `libEGL.dll`, `libGLESv2.dll`, `vk_swiftshader.dll`, `vulkan-1.dll`, `dxcompiler.dll` (Electron) | 6 | tree pass |
| `resources\elevate.exe` (NSIS helper) | 1 | electron-builder pass |
| `resources\cli-proxy-api\cli-proxy-api.exe` (pinned OAuth proxy) | 1 | electron-builder pass; pin check allows the signature |
| `resources\open-computer-use\dist\windows\amd64\open-computer-use.exe` (pinned) | 1 | tree pass; pin check allows the signature |
| `resources\windows-system-prompt\PromptBroker.exe` | 1 | tree pass |
| `resources\python-standalone\python\` `python.exe`, `pythonw.exe`, `python3.dll`, `python312.dll`, `vcruntime140*.dll`, venv launchers, `DLLs\*.pyd` (31), `DLLs\*.dll` incl. `sqlite3.dll` (6), Tcl DLLs (3), pip `distlib` launchers (6) | 54 | tree pass |
| `app.asar.unpacked\dist-electron\desktop-app\{bin,native}\Windows*Helper.exe` (camera, audio, input, window enumeration) | 4 | electron-builder pass |
| `app.asar.unpacked\node_modules\open-computer-use\dist\windows\{amd64,arm64}\open-computer-use.exe` | 2 | electron-builder pass |
| `@ffmpeg-installer\win32-x64\ffmpeg.exe`, `@openai\codex…\codex-path\rg.exe`, `@qwen-code\…\ripgrep\x64-win32\rg.exe` | 3 | electron-builder pass |
| Native addons: robotjs (2), sharp `.node` + libvips DLLs (4), node-pty `conpty*.node` (2), qwen audio-capture, wrtc, teddyzhu clipboard, better-sqlite3 (x64, arm64), classic-level (x64, ia32) | 15 | tree pass |
| **Already vendor-signed (kept):** OpenJS `node.exe`; Anthropic `claude.exe`; OpenAI Codex exes/DLLs (30); Cloudflare `cloudflared.exe`; Google/Microsoft `gl` DLLs; Microsoft `d3dcompiler_47.dll`, `dxil.dll`, `conpty.dll`, `OpenConsole.exe`, `vcruntime140.dll` | 41 | none needed; still checked `Valid` |

The tree pass doesn't go by this list: it signs whatever PE files the build
contains, so files added later are covered too. The list is here to explain the
signature count.

To use fewer signatures, ship less instead of signing more: drop the arm64/ia32
prebuilds and the duplicate `robotjs` build, which an x64 runtime never loads
(about 6), and the pip `distlib` launchers. A PSF-signed python.org build in
place of `python-standalone` would remove about 54.

## Known gaps

- **Things the runtime downloads later.** Wheels with native `.pyd` files that
  model venvs install at runtime (for example `model-python-venvs\litellm`) are
  unsigned and SAC still blocks them. Copies of the bundled, now-signed Python keep
  their signatures. Packages a Python runtime installs on its own need either
  vendor-signed wheels or a prebuilt venv that gets signed during the build.
- **Host Windows controller**
  (`packages/host-app/electron-builder.windows-controller.config.cjs`). Its signed
  mode signs only with a certificate-store thumbprint. The thumbprint is pinned
  through the native input, the installer manifest, `install-shared-host-controller.ps1`
  and the controller update transport. Electron's DLLs are not signed, and
  `cli-proxy-api.exe` and the OpenVMM binaries are hash-pinned. The Store MSIX is
  signed by the Store, but direct NSIS/ZIP Host installs would be blocked by SAC.
  Moving Host to Artifact Signing means switching those pins from thumbprint to
  publisher plus issuer, and adding the same tree pass. That's a separate change.
