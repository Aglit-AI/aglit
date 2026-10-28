# Aglit host app

The ordinary customer Host supports multiple local mini computers on Windows
and Mac through **Mini computers → New mini computer…**. Each opens independent
setup and keeps its own VM, accounts, configuration and native custody. The
original computer is preserved. Existing managed-only packages retain their
administrative existing-VM scope. See [Host VM controls](../../docs/architecture/host-vm-controls.md).

The shared setup step includes platform license documents and an unchecked
acceptance checkbox. Windows downloads and verifies Microsoft's installer when
needed, reuses its verified cache for another mini computer, and offers a verified
local-ISO fallback if Microsoft requires a browser download. Mac retains the
verified Tart vendor-image flow. An installer download supplies no Windows license.

For local development, run `pnpm --filter @aglit-ai/host-app dev`; add
`--compile-only` for a bounded main/preload/setup-renderer compilation without
launching Electron. Install the Host's development dependency closure in the
owned worktree first. The launcher also supports its private `.dev/tooling`
dependency installation, without sharing another checkout's writable dependencies.
Development profiles and generated assets stay in this checkout's `.dev/`.
For bounded diagnosis, append `--bounded --duration-ms 45000
--capture-setup`. The Host remains visible, captures only its
local setup renderer without input, and requests normal shutdown after
the bounded duration. It does not open administrative employee VMs. Without an
explicit setup operation it does not connect to a guest. Captures and the native preflight stay inside
the private development profile. A failed native shutdown remains a blocker.
`--resources <absolute-directory>` supplies the native helper/release resources
needed for the full platform setup; Windows copies only the reviewed unattended
setup templates automatically. Guest release descriptors, trust resources and
archives still require their normal admission. Compilation alone proves neither
VM boot nor Desktop/browser readiness. `--managed` remains an explicit Mac-only
attachment to its original administrative VM; fresh Windows development does
not adopt an employee VM.

For an explicitly approved Windows development installation, `--bounded`
also accepts `--set-up-computer=<base64url-JSON>`. The decoded input is the same
closed `{accepted:true,termsVersion,media}` contract as the first-party setup
button; the current platform license version must be accepted for this VM.
The command invokes the actual preload/IPC from the visible setup page and writes
a private `development-operation-*.json` progress record. `media:"downloaded"`
uses `.dev/resources/Windows11-26H2-English-x64.iso`, with ordinary native digest
verification and custody. Its desktop appears through the visible Host stream. Select another existing development mini computer with the normal
`--aglit-mini-computer=<owned UUID>` flag. Ordinary launches do not perform setup.

[Release privacy](RELEASE-PRIVACY.md) defines the host-only payload, distribution
checks and compatibility with the established installers.

`@aglit-ai/host-app` owns the native controller entry points and VM maintenance tooling. The controller sets up and displays the local mini computer; AI and browser execution run inside the VM. Native setup, controller lifecycle and host packaging live in `packages/host-app/electron` and this package’s build scripts/configs. `@aglit-ai/host-setup-shared` contains only setup UI, native protocols and the small shared account/hardware primitives. The guest desktop retains compatibility re-exports; the host compiler rejects desktop-package source. Product chat, tasks and controllable-stream UI remain the existing guest/Console product, rather than a second host dashboard.

Model choices in native setup come from the connected account rather than the
bundled provider list. Codex reads the authenticated ChatGPT model catalog;
Grok, Claude and Muse use the protected OAuth helper's account-scoped catalog.
Defaults must be members of that catalog. Free ChatGPT accounts prefer
`gpt-6-luna` when offered, otherwise the catalog's priority selects the default.
Other providers use their preferred available model or the first admitted model.
Saving and guest inference recheck availability; catalog failures never authorize
bundled model guesses. Existing valid explicit choices stay selected. Antigravity
remains unavailable, and Windows setup continues to support Codex only.

On macOS, an older full-runtime profile can start a separate controller store only
after a visible native confirmation and read-only proof that every fixed setup
namespace has no records. The original SQLite database and account files stay in
place. Existing guest directories, legacy setup JSON, database sidecars, another
database owner, saved setup records or an unknown database layout block this
preparation. A durable private admission marker binds the unchanged database and
indexed proof before the controller writes its first record. Standby generations
never prompt to prepare an absent store.

## Windows secure storage diagnosis

For a Windows secure-storage failure, run this bounded native diagnostic under
the same Windows user and session as Host:

```powershell
powershell.exe -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File packages/host-app/scripts/diagnose-windows-encryption.ps1
```

It reports whether a fresh user-scoped DPAPI encryption/decryption round trip
succeeds. It never reads stored credentials or key bytes, prints ciphertext, or
changes the user's key store. A nonzero exit reports encryption unavailable;
ordinary customer setup can continue using its private Windows profile.

New ordinary customer setup records use an explicit versioned envelope. DPAPI is
used when available; otherwise the data is stored unencrypted under the private
Windows user/SYSTEM directory ACL. This applies to choices, VM provisioning
credentials and explicitly imported AI accounts. The native host/user checks,
VM enrollment and account-copy consent still apply. Existing encrypted records
are never treated as plaintext or overwritten when decryption fails. Historical
`.dpapi` filenames remain for compatibility; the envelope identifies the actual
encoding. Administrative restore/factory callers retain their DPAPI-only policy.

## Local Mac development

After installing this package's development dependencies, run
`pnpm --filter @aglit-ai/host-app dev`. This compiles the shipping setup renderer,
preload and native VM engine into ignored `.dev/` outputs and launches unpackaged
Electron. Default development uses a persistent private `Aglit Host Development`
profile and a separate VM. It never adopts the installed Host's managed VM.
Subsequent runs reuse that development profile and VM rather than downloading a
new image for each test. The official image currently requires at least 2 CPUs
and 4 GB RAM; its disk is sparse, not a tiny macOS installation.

Install official Homebrew Tart on this Mac. Supply the genuine signed
`customer-vendor-bootstrap`, `customer-vendor-bootstrap.json` and
`customer-restore-image` resources in `.dev/resources/`, or use
`dev --resources /absolute/helper-directory`. Native helper signatures remain
checked. Full guest runtime setup additionally requires the real published
`customer-native-guest.json` baseline descriptor and matching public GitHub
archive. Missing release inputs are blockers, not simulated readiness.

`pnpm --filter @aglit-ai/host-app dev --managed` explicitly attaches the existing
managed VM using a separate `Aglit Host Development Managed` viewer profile.
Closing that viewer detaches its connection; it does not stop the managed VM or
its existing work. Normal dev owns and stops only its own VM on exit.

```mermaid
flowchart LR
  Dev[dev] --> Profile[Private development profile]
  Profile --> Separate[Separate vendor VM: 2 CPUs / 4 GB minimum]
  Managed[dev --managed] --> Viewer[Separate viewer profile]
  Viewer --> Existing[Original managed VM]
```

Local validation has exercised separate image download, interrupted-download
resume and headless launch at the minimum resources, plus actual managed desktop
attachment and cold reopen without restarting the managed VM. Fresh setup still
fails while waiting for the vendor guest agent. Native bootstrap, Codex inference
and public-installer acceptance remain outstanding.

Build with `pnpm --filter @aglit-ai/host-app run build` (optionally append an absolute output directory). The entry point selects production compilation and native priority 19; the frozen compiler verifies actual invocation ownership and source. Package Mac releases with `package:mac` through the required signing gates. The packaged application contains only the explicit compiled host closure.

Fresh setup opens the app's bundled copy of the same `CustomerSetupEntry` used by
Console. Its separate browser bundle contains React, React DOM and the shared
setup components; Tailwind produces static CSS during compilation. Both bundles
retain frozen input custody and closed, separate source allowlists. The setup
renderer has no Node/Electron imports, external modules, network requests or guest
runtime. Its eight packaged file names and existing loopback-only CSP stay fixed.
The exact native window/main-frame checks, original host owner, native account
consent and fixed action validation still gate every setup operation. After VM
readiness, the existing Console/guest product UI opens as before. A web visitor
without the native bridge still receives the normal open/download-app guidance.

```mermaid
flowchart LR
  App[Signed installed Host] --> Setup[Bundled shared setup UI]
  Setup --> Bridge[Fixed native bridge and original-owner checks]
  Bridge --> VM[Local mini computer]
  VM --> Product[Existing Console or authenticated guest UI]
```

For an already enrolled managed host, `pnpm run build:managed` builds the signed
Host component and `pnpm run deploy:managed-local` installs that prebuilt artifact
on this same physical host. The local stage reads only the device selector from
the existing canonical `host-vm-enrollment.json`: under `/Library/Application Support/Aglit AI/managed`
on Mac, or the native Windows CommonApplicationData `Aglit AI Host Controller/managed`
directory. Missing enrollment fails; the stage accepts no device-ID override.
The existing registry, signature, artifact digest, native enrollment custody,
original host/user/VM and public-key checks still gate installation. For an
explicit selector, `deploy:managed -- --device-id <registered-id>` remains available.
Both stages accept an optional absolute `--manifest` for the same committed build.
Neither stage creates enrollment, changes VM identity or performs remote rollout.

Mac deployments may append `--launch` to request ordinary LaunchServices startup
only after the sealed installer admits the installed source and preserves the
original enrollment and VM. For example, `pnpm run deploy:managed-local --
--manifest /absolute/customer-installer.json --launch` uses the same committed
artifact and source checks. The flag is optional; installation otherwise leaves
the Host closed. Windows, verification-only and factory handoff reject this flag.

The same optional `--launch` on `install-shared-host-controller.sh` supports the
existing enrolled physical-host delivery path without Node or a source checkout
on that host. It does not create a second app instance, override the private
profile's canary/stable preference, restart the VM, or change guest runtime/work.
An existing target process blocks the launch request. A successful LaunchServices
request is not readiness: verify the actual new Host owner/source, original VM,
guest identity, active work and native controls separately. Failed startup leaves
the installed app and prior installation receipts available for review. A newer
CLI still requires its prebuilt artifact's source to equal its own committed
checkout HEAD; this option does not relabel or admit an older staged artifact.

[VM maintenance](VM-MAINTENANCE.md) documents operator backup, restore, download and clearing commands. Fleet-specific metadata stays in Pipeline and is never included in the customer host application. These commands require explicit device-operation authorization; installing the app never triggers a backup, restore or clearing operation.

The current rollout installs a pinned, publisher-verified desktop application archive into the VM. Public source repositories and Git-based guest updates are not prerequisites. The Mac archive descriptor `aglit-customer-native-guest-archive-v2` binds the app version, source revision, fingerprint, archive size and SHA-256, and Apple publisher identity without requiring a Git executable or release feed. Windows uses `aglit-customer-windows-native-archive-v2` with the same archive-only approach, retaining the exact Electron, native helper, Chrome extension and Codex executable file hashes. Legacy v1 descriptors remain readable for existing installations.

Team migration must adopt each existing VM on its registered physical host and preserve its device identity, accounts, profiles and active work. Fresh customer provisioning and adoption of an existing managed VM are separate operations; the fresh-guest installer must never overwrite a managed profile.

The native window keeps a white toolbar during setup, connection recovery and
normal use. Chat and Tasks have an 8 px top inset; their surrounding shell padding
and header gaps drag the window. Buttons, menus, content and desktop input remain
interactive. Fullscreen desktop views retain their edge-to-edge layout.

Guest desktop archives are released independently from the notarized host app. Windows host packages do not bundle a guest ZIP. Private validation stages a signed selected-release envelope and admitted archive in the native private profile; the host-pinned public trust resource is `customer-guest-release-trust.json`. Guest source/version/hash may change independently from the host’s version. Legacy descriptors remain readable; a private release is never downloaded anonymously and credentials never enter the renderer.

After native VM readiness, the same host window opens the full existing Console chat, tasks and controllable-stream UI. A versioned operation-ID facade admits only authoritative local SDK operations and exact path parameter keys. It keeps all guest credentials in main, rechecks the native owner and trusted main frame, bounds responses/event streams, and revokes in-flight work on navigation or disconnect. Account/bootstrap/OAuth routes are excluded from this product facade. Cloud authentication continues through the ordinary Console flow. If Console is offline, the window displays the authenticated existing guest UI through its private connection instead. Source integration does not by itself qualify the native device/stream behavior. The connected mini-computer view stays visible; chat, tasks, terminal/file content and the running VM remain independent of the visual viewer. New customer runtime launches use Tart’s headless mode, retaining the private VNC transport used by first-desktop bootstrap. Setup-only native windows keep their existing behavior. This policy does not convert already running graphical employee VMs to headless mode, and no CPU saving is claimed without native measurement.

Managed Mac adoption uses a separate administrative enrollment at
`/Library/Application Support/Aglit AI/managed/host-vm-enrollment.json`.
The file and every parent must be root-owned, canonical and not writable by
other users. Provision it only from the current authoritative device registry
while operating on that device's original physical host. The application has no
renderer action, environment override or public endpoint that creates enrollment.
Its closed schema is:

```json
{
  "kind": "aglit-managed-mac-host-enrollment-v1",
  "uid": 501,
  "physicalHostUuid": "<native IOPlatformUUID of the assigned physical host>",
  "vmDirectory": "<canonical directory of the original registered Tart VM>",
  "vmConfigSha256": "<SHA-256 of the existing original Tart config.json>",
  "deviceId": "<registry device ID>",
  "devicePublicKey": "<registry-selected PEM RSA public key>",
  "options": {
    "vmId": "<existing registered Tart VM name>",
    "sshUser": "<existing guest user>",
    "sshIdentityFile": "<absolute host-user-owned private SSH identity path>",
    "sshKnownHostsFile": "<absolute host-user-owned private known-hosts path>",
    "guestApiPort": 49117
  }
}
```

New enrollments additionally pin `vmConfigCanonicalSha256`, the SHA-256 of the native `plutil -convert xml1` representation. Tart may reorder or reformat JSON at boot; the canonical pin preserves every configuration value while permitting those representation changes. Legacy records continue to require their original exact bytes. Install the updated host controller without launching it, add this field, then launch it normally; changing enrollment invalidates an already open viewer. `prepare-managed-mac-enrollment.mjs --upgrade-config-pin --install` permits only an additive upgrade of an unchanged legacy record, after the existing physical-host, guest identity and SDK checks. The root write compares the original record and configuration again before atomic replacement. A changed identity, VM setting or existing canonical pin requires separate reviewed enrollment and is preserved.

Values above are placeholders, not deployable enrollment. SSH trust uses the
fixed alias `aglit-guest-<vmId>` and strict host-key checking; enroll the existing
verified key through the administrative rollout rather than scanning and trusting
an unknown key. Public registry metadata is not authentication by itself: native
administrative custody, physical/config binding, SSH custody and a fresh challenge
signed by the guest's existing device key must all pass before the local viewer
can connect. An invalid enrollment fails closed instead of offering replacement
setup. The host app never copies the device private key or guest account files.

Before the signed SSH challenge, the native main process makes one TCP connection
to port 22 at the original running VM's verified private address. The socket sends
no credentials and is destroyed on connect, error, cancellation or its 12-second
deadline. This gives the persistent app the initial local-network operation,
avoiding macOS's documented short-lived-helper alert issue
([TN3179, FB16131937](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy#macOS-considerations)).
It does not grant permission or authenticate the guest: existing strict SSH trust,
the fresh device-key signature and SDK authorization must still pass. Allow Local
Network access for Aglit AI if macOS prompts; if access was denied, change it in
System Settings > Privacy & Security > Local Network. The app's recovery polling
can retry after approval without restarting the VM. Network failures retain only
allowlisted error codes/categories; a no-route error alone cannot distinguish
privacy policy from an unavailable route or guest.

```mermaid
flowchart LR
  Enrollment[Administrative enrollment on original host] --> Native[Verify owner, physical UUID and original VM config]
  Native --> SSH[Verify existing SSH trust and live device-key challenge]
  SSH --> Viewer[Open existing guest desktop through private local connection]
  Viewer --> Detach[Close viewer and tunnel; retain employee VM and runtime]
```

Adoption requires the original VM already running and an existing signed official
Tart application in the user's Applications directory or `/Applications`.
It never installs a guest app over the managed runtime, starts a replacement VM,
changes identities, stops the original VM, or imports provider accounts. Existing
runtime authentication still applies inside the viewer. Fresh customer account
import remains in the independent first-run flow. Fleet enrollment, live viewer
compatibility and Windows managed adoption remain rollout/acceptance gates;
source implementation alone does not establish migration success.

Existing managed legacy Windows guests have separate native administrator
enrollment. `packages/host-app/scripts/managed/enroll-windows-hyperv.ps1` takes the exact reviewed
registry file/hash, registered device ID and existing local runtime user. It
requires the registry's physical-host DNS to resolve to this computer, selects
only the original named legacy VM, and binds its native GUID and this physical
computer's hardware identity. It grants no VM or guest access and carries
no password. It refuses to replace an existing enrollment.

The protected record is stored at `%ProgramData%\Aglit AI Host Controller\managed\host-vm-enrollment.json`.
SYSTEM and Administrators retain write access; the selected existing runtime
SID receives read access to this new record only. The host adapter checks that
protection, host/user binding and live original VM before opening its native
legacy viewer. Users still need their existing viewing permissions. Native inventory and
viewing require an existing Hyper-V Administrators membership or an elevated
administrator session; a filtered administrator token alone is insufficient.
The adapter diagnoses this before querying the VM and never changes membership.
The registry's SPKI public key must hash to its registered public-key fingerprint;
missing or inconsistent identity metadata blocks enrollment.
Unavailable enrollment must block adoption instead of creating a replacement VM.

```mermaid
flowchart LR
  Registry[Reviewed registry bytes] --> Admin[Native administrator enrollment]
  Host[Original physical host and legacy VM] --> Admin
  Admin --> Record[Protected host and VM binding]
  Record --> Read[Read-only native controller admission]
  Read --> Viewer[Original running VM viewer]
```

Host enrollment is not guest runtime authentication or completed migration.
The adapter returns `runtimeReady: false` and `guestTransportAvailable: false`;
no guest API or account access follows from a device ID or this enrollment.
Authenticated embedded viewing and guest runtime acceptance remain separate
integration steps. Controller or viewer detach never stops this existing VM.

Windows controller packaging requires the absolute private build input
`AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE` in addition to
`AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST` and the existing controller/entry
inputs. Use `packages/desktop-app/electron-builder.windows-controller.config.cjs`;
it includes the admitted ZIP as the sole guest-runtime resource outside the
controller ASAR. It never copies guest runtime dependencies into the host ASAR.

Admission checks the whole ZIP's exact size/hash, closed descriptor file names and
sizes, and the pinned guest build-info bytes/source/version/fingerprint before
packaging and again in copied resources. Existing native Windows directory
custody applies to both locations. Archive and descriptor mismatch stops packaging;
no signing or publication fallback is selected. ZIP64 and split ZIP archives are
currently refused explicitly. Create a supported ordinary ZIP under 4 GiB for
this bundled path. These build-only ZIP admission helpers are not shipped.
Prepare one reviewed registry-derived enrollment from a development checkout
that includes `packages/pipeline-app/data/managed-device-registry.json`:

```sh
node packages/host-app/scripts/prepare-managed-mac-enrollment.mjs \
  --device-id <registered-device-id> --host-user <original-host-user> \
  --guest-user <existing-guest-user> \
  --guest-identity-file <existing-private-host-SSH-key-path> \
  --guest-known-hosts-file <existing-private-verified-alias-file> \
  --remote-python <existing-native-python-path> \
  --output <new-absolute-private-output-file>
```

The default performs bounded read-only native checks and saves the public
prepared enrollment privately. Add `--install` only for an authorized migration;
it installs the exact artifact through existing `sudo -n` authority. It creates
only missing fixed administrative parents and refuses a differing existing
artifact. It never installs Python, starts/stops a VM, adds SSH access, trusts a
scanned key, restores identity secrets or reads/copies private SSH/device keys.
It verifies the registry public-key fingerprint, original Tailscale host name,
physical Apple Silicon hardware, original running VM/config, official Tart,
existing strict SSH alias and live guest key signature. The guest's native SDK
config supplies the actual stable loopback API port. Root-owned enrollment is
readable public metadata (0644); its native parents remain non-writable by users.

Managed viewing additionally obtains the guest's existing native SDK credential
only after the live identity proof. The host holds it exclusively in main-process
memory and injects it only for generated local-SDK-secured runtime operations on
this VM's pinned private connection. The runtime's consolidated authorization is
unchanged; unknown, OAuth and remote-access routes receive no SDK credential.
The renderer receives only the random local viewer capability. No employee or
provider OAuth account is borrowed. Closing the viewer wipes the SDK buffer;
a view expires after fifteen minutes and **Reconnect mini computer** repeats
native custody and guest identity checks. Existing renderer helpers that assume
local runtime ports are redirected into the same VM tunnel; WebSocket requests
use the same private viewer capability. Actual desktop/video/input compatibility
remains a required device acceptance check.

Administrative Mac enrollment requires an explicit `--remote-python` path to an already installed interpreter. `/usr/bin/python3` is rejected because it may be an Apple developer-tools launcher. This operator-only tool is separate from customer installation, which requires neither Python nor developer tools.

Console sign-in follows the ordinary Aglit login page in the same host window,
with its return URL pinned to the Console origin. Pipeline login preserves that
origin and its code-owned flow fragment. The sign-in page has no native guest
IPC authority; the bridge still requires the original Console main frame.

The native Console first reads the single employee from the authorized guest SDK, loads that employee’s metadata, and only then mounts the product. The new-chat identity and VM stream use that native employee instead of a persisted cloud selection or `root-agent` fallback; this is a presentation hint and does not grant access. Its name, description, examples and header/settings selection also come from that employee. Cloud device IDs are omitted from the native guest stream; the authenticated native channel binds the original guest independently. A failed identity read leaves recovery visible and retries through the native bridge. The native Console keeps its connected mini-computer view visible. There is no header switch that can hide the VM display.

If a previously connected administrative Mac viewer loses its transport or authorization, ordinary native Console state polling retries that viewer at most once every thirty seconds. Each attempt rechecks the local host owner, detaches the dead transport and repeats original enrollment, official Tart, pinned SSH, signed guest identity and SDK checks. It neither starts nor stops the employee VM. An explicit disconnect, quit or host update suppresses recovery. Diagnostic state reads stay read-only. Failed attempts preserve custody and keep the product unavailable; fresh customer setup and Windows consent are unchanged.

```mermaid
flowchart LR
  Ready[Managed viewer ready] --> Lost[Transport or authorization lost]
  Lost --> Poll[Console poll verifies native owner]
  Poll --> Detach[Detach viewer transport]
  Detach --> Proof[Reprove original host and guest]
  Proof -->|Success| Ready
  Proof -->|Failure| Retry[Unavailable; retry after 30 seconds]
  Retry --> Poll
  Poll -->|Disconnect, quit or update| Hold[Recovery suppressed]
```

Windows source development now activates a distinct per-checkout Windows development package. It uses the production manifest's full-trust desktop model, restricted capabilities, native execution level, icons, and private AppData behavior. It is not a strict AppContainer sandbox and is not a Store-signed release. Native context observations must show the actual package family and private data redirection; Electron correctly remains in source mode. The first run prepares native package metadata and may need administrator approval to enable local Developer Mode. Subsequent source edits compile and restart without rebuilding the guest Desktop archive. `--compile-only` compiles without registering, activating, or elevating a package.

Existing source records are migrated once from their original unpackaged encryption context into the canonical OS-private record encoding. Migration validates the original user/host and closed record, retains encrypted backups, preserves VM/account identity, and refuses unreadable ciphertext. Customer records do not require encryption availability; administrative encryption adapters remain unchanged. A damaged profile is preserved rather than adopted or reset.

Fresh Windows mini computers use OpenVMM. The Host and its Windows development package run with the signed-in user's normal token; the Host does not request elevation for VM lifecycle or transport. Windows may separately request administrator approval and a restart when its required virtualization feature is missing. Existing legacy VM recovery retains its original permissions and never creates a replacement VM. `--compile-only` does not register or activate a package. To reconnect an existing development mini computer through the real setup renderer and its installed Desktop, use `pnpm --dir packages/host-app run dev --bounded --resume-mini-computer --duration-ms 180000`, optionally with `--aglit-mini-computer=<owned-profile-id>`. This path reconnects to the installed guest API and compiles this checkout’s local console frontend, including canonical chat and audit routes. It does not rebuild or reinstall the guest Desktop package. Source reconnects must not fall through to the mutable public console site. Each bounded run stops its own VM on normal exit.


For a short desktop-video diagnosis without a model run, use `--inspect-desktop-ui` with a bounded resume of at least ten minutes. It observes advancing frames for up to 90 seconds after connection and captures the real Host UI and closed WebRTC stages. It does not install Desktop or change accounts.

After the full 18-minute connection hold has passed, `--inspect-product --inspect-reconnect` runs the real tools, repeated replies, a 30-second video observation and save/reopen without repeating that long hold. Its evidence explicitly omits full-hold acceptance. Use a bounded resume of at least 20 minutes, with `--refresh-development-application` only when the installed guest needs the newly prepared baseline.

Customer Hosts enter the native console at `/setup/local-employee`, where the same native connection state selects setup or the ready product. The public homepage is not this native entry. Windows source development serves the same entry from its local frontend bundle; native SDK authorization still comes from the original enrolled connection. Administrative managed-device and Pipeline navigation retain their existing destinations.

Concurrent Windows startup reads wait for private-directory initialization and complete native-helper publication before checking them. Each waiting call still verifies the live path, DACL and exact script bytes; an existing directory with unexpected permissions remains rejected.

For a bounded check of an existing configured Windows computer, append
`--inspect-product` and use a duration of at least `600000`. The workflow keeps
the enrolled account, connects through the real Host preload and guest SDK,
opens its own chat, and asks for a terminal echo, the Example Domain browser
page title and a VM desktop capture. It records private `development-product-*.json` observations, bounded tool-result
summaries and a PNG in that computer’s profile. It stops its own chat after
observation and keeps the Host visible until closed or its bounded timer expires;
normal Host exit follows the ordinary VM shutdown path. Inspect the
reported chat, tool results and decoded video-frame progression; an exited
process or an observation record alone does not establish success. It never
prints account credentials or grants.

Append `--inspect-connection-stability` with sufficient bounded time to verify
two follow-up replies, 18 minutes of advancing desktop frames, and save/reopen
with retained identity, chat history, a fresh reply and advancing reopened video.
Independent tool failures remain failures even when the transport check passes.
The audit view and captures are diagnostic evidence, not substitutes for reading
the actual tool results and inspecting the rendered images.

Windows Chrome tab focus uses the original Codex extension observations and
requires current desktop-control permission in addition to browser permission.
After verifying the browser/extension instance, tab layout and window geometry,
the fixed native adapter selects the unique matching tab through Windows UI
Automation, then verifies that the original Codex tab is active. It reads browser
chrome only, refuses ambiguous windows/tabs and shared tab groups, and does not
install or depend on the separate legacy Aglit browser extension. Mac retains
its existing native Chrome focus adapter. An actual successful focus call on
the installed guest is required to qualify either path.

The reviewed Windows browser driver emits full instance identity for page
actions but omits it from some read-only responses. Its hash-pinned adapter
retains the original native context's instance ID in those receipts, without
changing authentication or command guards. Missing or changed identity still
rejects focus; do not synthesize page input to obtain preview metadata.

Configured Windows reconnects prepare the same reviewed Codex/Chrome native assets as initial setup, without copying accounts or reinstalling Desktop. A Store update can move Codex even when model inference and desktop video remain healthy; verify browser and computer tools separately. For a cold-start diagnostic, place `{"action":"inspect-cold-start-runtime"}` in the selected private profile’s `development-command.json`, then use the same bounded `--resume-mini-computer` command. This fixed development-only action records current public vendor facts and startup failures, then shuts down its original VM in `finally`.

For browser-focus diagnosis, the fixed development command `{"action":"inspect-native-controls"}` resumes only the selected original mini computer, reads bounded extension/bridge metadata and process-session IDs, and saves the VM in `finally`. It exports neither OAuth/bridge secrets nor Chrome page/history content. This diagnoses capability availability; only an actual successful browser focus operation establishes behavior.

Local development and product checks always show the Host window, including bounded runs. The legacy `--background` spelling remains accepted only as an alias for `--bounded`; it no longer hides the Host or selects offscreen rendering. VM desktop activity is visible through the Host stream. Shell helpers retain their normal noninteractive launches.

Configured reconnect must also be verified through the setup renderer without directly invoking activation from an operator. A stopped guest can have a native locked account/model selection while its live model catalogue is empty. The renderer reconnects that unchanged saved selection; new or edited choices still require the live catalogue and ordinary native validation. An installed checkpoint alone must not hide account-review controls behind an idle progress spinner.

Creation uses the setup page's license acceptance and **Set up mini computer**
action without a second creation confirmation. Advanced settings recommend a
quarter of CPU cores, currently available RAM and remaining disk space, with
minimums of 2 cores, 4 GiB RAM and a 64 GB disk. Native admission rechecks capacity
before creation and leaves at least 2 GiB of available RAM and 20 GB of disk free
for the host. Insufficient capacity blocks creation rather than offering resources
the physical computer cannot supply. Existing computers keep their allocations.

Windows viewer renewal must extend the same native transport and guest relay,
not just the Host's HTTP proxy. Fresh native SDK authorization precedes a closed
`renew-lease` control frame; the original guest rechecks enrollment and acknowledges
it before the Host extends its lease. Normal traffic does not renew the helper,
and loss of the native pipe or enrollment still closes it. Managed VBox's signed
renewal remains a separate prerequisite. Verify streaming past 15 minutes with
the same session before claiming this renewal works; the bounded development
stability check observes 18 minutes and retains independent tool failures.

The PowerShell Direct bridge uses the public asynchronous `Pipeline` input/output
streams, with at most 128 queued input frames and 256 pending output frames.
Consumed input leaves the FIFO; neither cumulative polling count nor cumulative
traffic is a session lifetime limit. Each frame remains bounded to 65,536
characters and a saturated queue fails closed. Pipe EOF closes input, joins the
pipeline and disposes its owned runspace before the original native VM session
is released. Runtime qualification must still exercise real guest traffic and
cleanup; parsing this program does not prove PowerShell Direct behavior.
