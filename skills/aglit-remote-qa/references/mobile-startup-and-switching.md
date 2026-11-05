# Mobile startup and employee switching

Use for credential/encryption changes, App Review loading failures, and startup or cross-employee performance. Test the actual submitted native build with the intended hosted revision; a diagnostic bundle establishes a cause, not release acceptance.

## Credential states

Cover existing credentials, no credentials, and partial/stale credentials. Ordinary iOS uninstall and sign-out may preserve encryption/signing keys in Keychain. Purge only the app's verified access groups on an explicitly authorized QA device, verify no matching items remain without reading secret values, remove any purge helper, and reinstall the original candidate. Never wipe a user's whole Keychain or revoke unrelated sessions. Verify login, selected employee, rendered chat and first desktop frame; a successful login or document HTTP 200 is insufficient.

When native shows Opening chat or a timeout, inspect the underlying WebView as well as the native overlay. Record bridge readiness and the presence (booleans only) of device-scoped keys, session token, shared auth readiness and mounted route. Missing material must initiate the existing scoped native repair; neither side may wait forever for the other to initiate it. Preserve the authentication gate until verified material arrives. A manual canonical repair that mounts the UI is causal evidence; repeat normal login without manual intervention after deploying the fix.

## Account login return continuity

Aglit account login (Apple, Google, email, or another supported method) is separate from connecting a local computer's AI provider. Before invoking account login, record the originating app page, selected employee/device/chat and any harmless draft, plus a screenshot. Complete the ordinary native account flow, then inspect the settled destination without navigating there manually. Pass only when the intended authenticated page and its safe presentation state return; fail an unsolicited Choose an AI provider, Connect OpenAI, new-employee setup, wrong chat, lost draft or loading loop. A browser callback, stored token or authenticated flag alone cannot pass this journey.

Cover the reported failure with an account whose default local computer is absent or unconfigured. Login must not create/open that default or enter provider setup. Also cover an already configured account, warm reauthentication of an existing page, cold restoration of saved authentication, and a permitted account switch. Preserve account isolation: another account's private computer or transcript must never be restored. For an explicit incoming chat/deep link or notification during login, verify that exact authorized target takes precedence over the ordinary return page.

Keep local setup as a separate control: signed-out native startup can open its device-local computer, and an explicit signed-in local-computer selection can open that computer's existing setup. Do not connect an AI provider, accept new terms, reset credentials, uninstall, or create a replacement computer merely to make the account-login check pass. Use existing authorized QA accounts and devices; unavailable login authority, candidate adoption or exclusive phone ownership is Blocked.

Record before-login and settled after-login screenshots, original device actions, account/target identity, installed build and hosted revision. For simulator QA, first qualify the matching native client with `python3 scripts/mobile/verify-ios-simulator-client.py <built.app>`, then exercise the actual account-login return sequence. The artifact check verifies packaging, not authentication or page continuity. Stop at a wrong destination and retain the failure evidence before restoring the original screen through supported navigation.

## Opening and reopening

Measure from the user's tap or foreground action to visible shell, correct chat header, transcript and usable composer. Separate cold process launch, warm foreground, first cross-employee open and repeated open. Record exact build, hosted revision, account and target scope. Capture network and timing evidence for public auth, native material, document/assets, scoped authentication and history. Endpoint latency alone cannot establish total handshake or UI latency.

Switch between two permitted employees and back, opening an observed existing Recent chat on each. Confirm its canonical session, employee and timeline rather than only the selected row. Small screens must show a full-size chat. Check drafts, deep-link precedence, scroll restoration, back navigation and no flicker/reload loop. Use stable observed identities because recent rows reorder. Do not alter live tasks or approvals for a speed test.

When a Recent tap closes the list but returns to new chat, capture the canonical push/replace history transition and any thrown browser exception. Repeated same-URL bridge writes can exhaust WebKit’s history quota and make `pushState` throw before route notification. Confirm repeated bridge refreshes do not write unchanged history scope, then repeat a saved-chat tap after the app has remained open; an immediate cold-launch tap alone can miss the quota failure.

Persistent snapshots are performance hints, never authorization. Test exact account/device/agent/session isolation, permission revocation, logout, account change, credential rotation and expired/missing cache. Protected transcripts require a current successful scoped permission read before mounting. Cache failure must fall back promptly to the normal path. Do not persist pending approvals, full tool data, live stream objects or reusable secrets in plaintext. Reopen should preserve safe presentation state and reuse valid scoped material without repeating repairs or serial history requests.

## Saved local sessions after an upgrade

A combined “missing or exceeds the mobile limit” error does not prove a large file. Inspect only the exact app container’s session-file metadata before reading contents or changing limits. The November 2 production check found six files with a maximum of 56,956 bytes. Distinguish a missing committed slot, an oversized snapshot, invalid JSON and an account/device mismatch; preserve both snapshots and never reset history to hide the failure. When recovering the alternate slot, commit that pointer before the next write and verify that a failed commit followed by process restart still reopens the recovered data.

When both snapshot files are absent but Keychain settings survive, startup must remain usable. Preserve the existing employee identity and configuration, establish an empty committed baseline so a failed next save cannot resurrect an uncommitted slot, and show a dismissible missing-data notice. Reproduce this with the actual persistence/store path and verify new-chat creation plus restart; healthy-device cold launch alone does not cover a different phone after reinstall. Do not claim missing histories were recovered.

Verify that explicit local-employee selection persists as that account’s startup default. Cold-launch the upgraded app without uninstalling and inspect the configured employee, desktop and composer; a successful installation or a persistence unit check alone does not establish phone acceptance. Keep signed-out device-local and authenticated account storage separate.

## Evidence and release

Treat a physical app installation as an exclusive phone operation. When the installer yields a running terminal session, wait for that exact session to finish before launch, source, screenshot or other control calls. After an upload error, read the exact installed bundle/version through the bridge and confirm the owned installer has exited before retrying. Keep the original host, account and app data; do not uninstall or start a second installer to recover an uncertain result.

Inspect the exact installed diagnostic copy before trusting its results; copying an app directory into an existing directory can leave the old bundle installed. Verify embedded bundle hashes/build identity. Stop owned inspectors and log tails afterward. Keep reproduction, source tests, merged revision, deployment, original-build acceptance and store submission separate. Resubmit only after the reported loading journey passes on the review account; record remaining unverified journeys explicitly.
