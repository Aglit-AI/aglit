# Host store distribution

`packages/host-app` owns the native Host and remains the Store build source.
Its package Pipeline has only the existing disabled Mac Store build/upload stages
and the original Windows native build, which produces the independently verified
AppX and `.appxupload`. Windows submission, certification and release remain in
Partner Center. Removing GitHub stages does not enable a Store stage or release hold.
The Host package no longer exposes GitHub deploy/canary/verification commands.
The shared publisher rejects Host publication before uploads; Desktop's independent
GitHub releases and the initial guest provisioning/update path remain in place.

The website and `/api/downloads/customer/{mac|windows}` use the publisher-owned
`customer-host-store.cjs` destinations. Both publication flags stay false until the
actual public listings are available. On October 29 the Apple public lookup had no
result and its page returned 404; Microsoft's listing returned 410. Allen chose to
keep downloads disabled until the public listings are live. A store upload or an
internal flight is not public availability. Confirm each exact listing before
changing its flag. No arbitrary URL or readiness flag comes from a caller.

Legacy versioned Host installer and factory download routes keep their narrow,
metadata-free public exceptions and reject unknown queries/names before returning
410. Store Hosts use official restore/bootstrap rather than a hosted factory disk.
The former factory writer retains read-only qualification planning, with its
unreachable GitHub upload adapter removed. No factory archive was found in either
release repository during this migration.

Host no longer polls or applies GitHub releases. Apple/Microsoft own Store app
updates. Legacy namespace selectors and native custody/history remain readable so
an old profile does not change identity. Moving a legacy installation into a Store
profile still needs explicit in-place enrollment preservation and actual native
acceptance; source removal does not certify an installed app migration.

`Aglit-AI/host-app-release` and `Aglit-AI/host-app-release-canary` were deleted
on October 29, 2026 at Allen's explicit follow-up request. GitHub returned 204
for each DELETE and 404 for each authenticated readback. The production repository
was empty; the canary repository's historical Mac installers were removed with it.
Do not recreate these repositories or restore Host GitHub publication.

Historical profile selectors and receipt validation may still contain their old
URLs as data. Those strings preserve namespaces and existing identities; they
are never a reason to fetch a removed repository or switch to a different feed.
The update-poll writer now admits only Desktop events and repositories; existing
historical journal records remain intact. Live pipeline adoption and installed
Store migration remain separate acceptance work; repository deletion is not proof
that either has completed.
