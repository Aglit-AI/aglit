# Host store distribution

The Mac App Store remains a Host distribution channel. Windows distribution
uses standalone Desktop and the Aglit CLI. Microsoft Store publishing for
Aglit Mini Computer has ended, and the product is unavailable on the Store.
Existing Windows Store profiles retain their native package identity for
compatibility and in-place VM migration.

The website sends Windows users to the CLI setup guide unless a standalone
download is configured. `/api/downloads/customer/windows` retains its public
metadata shape and reports the former listing as unavailable. The Mac store
flag requires confirmation of the exact public listing before enabling it.

Legacy versioned Host installer and factory download routes keep their narrow,
metadata-free public exceptions and reject unknown queries/names before returning
410. Store Hosts use official restore/bootstrap rather than a hosted factory disk.
The former factory writer retains read-only qualification planning, with its
unreachable GitHub upload adapter removed. No factory archive was found in either
release repository during this migration.

Existing Store apps use their original store update mechanisms. Legacy namespace
selectors and native custody/history stay readable to preserve the original
installation identity. Qualify in-place migration from the existing Windows Store
installation before transferring custody of a guest.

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
