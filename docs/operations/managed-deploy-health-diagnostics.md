# Managed deployment health diagnostics

The managed deployment sampler records `healthStatus` and `generationHealth` alongside
HTTP status, timing, and availability. These fields preserve the generation's main/remote
health results and error text, so a rejected HTTP 200 response can be diagnosed from the
deployment evidence rather than inferred from its status code.

The acceptance rule is unchanged: only HTTP 200 with `status: "ok"` counts as healthy.
After a healthy baseline, a degraded response fails the strict deployment gate even if
later samples recover. A later healthy observation does not erase a failed deployment.

Keep deployment and product-check evidence attached to the canonical task or chat.

## Remote access incident follow-up

Keep production releases, scheduler changes and identity repairs on hold until separately
authorized. Compare client requests for the same time window before and after rollout.
Group by route, status, client version and network. A shared address does not identify
an individual device.

- Confirm that hosted device registration reaches Console. No registration POST should
  go to the static web app. Check that a working peer still syncs while another peer
  refuses a background request. Verify pairing, delivery of pending admissions and
  revocations independently.
- Compare enrollment broadcasts, private authentication, provider sync, agent requests,
  session reads and model traffic. Separate upstream errors, relay failures, interrupted
  transfers, and Worker load shedding. Use the time, request ID and failure category
  to match edge and device logs. Never attach raw authentication bodies, codes or keys.
  Review successful sign-ins with the authorized account audit trail, including Android
  WebView sessions. Escalate unexplained access to the account owner.
- Confirm that a benign missing marketing path returns 404 and that callbacks,
  invitations and downloads still work. The retired storefront should return 410 for
  every path. Check the old Pages custom domain separately. Keep the hostname reserved
  at the proxy even after detaching the obsolete binding. Desktop distribution uses
  direct downloads. The development sandbox, VM controller and mobile releases remain.

### Retire an installed recovery poller

Updating the repository does not update the copies already on physical hosts. Under the
original scheduling user, inspect only the origin field in
`~/.aglit-vm-recovery/host-config.json`. Proceed only for the exact hosted Console
origin, after matching the job arguments to the same private script and config, checking
that no deployment or recovery operation is active and confirming the host identity.
Preserve the plist or task definition, private configuration, VM disks and keys in place.

- On macOS inspect `launchctl print gui/$(id -u)/ai.aglit.vm-recovery` locally.
  After approval, use `launchctl disable gui/$(id -u)/ai.aglit.vm-recovery` and, if
  loaded, `launchctl bootout gui/$(id -u)/ai.aglit.vm-recovery`. Check the disabled
  state with `launchctl print-disabled gui/$(id -u)`.
- On Windows inspect the principal and actions of
  `Get-ScheduledTask -TaskName 'Aglit VM Recovery' -TaskPath '\'`. After approval,
  disable only the verified task with `Disable-ScheduledTask` and confirm its state.

After two one-minute intervals verify the job stayed stopped and compare hosted poll
counts. Check other hosts if traffic continues. Leave custom recovery origins alone.

### Resolve a native identity conflict

Stop the affected installation after approval. Preserve a private, consistent snapshot
of the profile, including SQLite journals, settings, keys and the matching origin's
native record. Compare the canonical profile path and origin, both settings copies,
registration owner, pending registration and the authorized enrollment history using
the device public-key fingerprint. Disabled Anywhere Access alone proves no ownership.

Restore only a verified matching backup of the original enrollment. If the evidence is
ambiguous, keep the device offline and obtain owner confirmation before a separate
re-enrollment. Never delete the native record to force a new ID or copy another
device's identity. Check two consecutive launches, owner continuity and the previous
Anywhere Access setting before allowing publication.
