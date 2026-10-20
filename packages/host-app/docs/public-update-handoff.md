# Public Host updates

Packaged Mac ARM64 and Windows x64 Hosts check their selected public GitHub
repository immediately and every five minutes. The per-user stable/canary
selection is retained. No backend feed or stop-first installer fallback is used
by automatic Host updates.

A public update uses the ZIP already named and hashed by the complete GitHub
receipt. It is extracted once into the original user's private
`host-generations/<source>` directory. Inventory, CRC, archive hashes, expanded
bounds, canonical paths, private owner/ACLs, source marker and native publisher
are admitted before execution. The reviewed 10,000,000,000-byte reserve is required in
addition to expansion space. A new download separately admits that reserve plus
the exact ZIP size before allocation and rechecks the floor before each write.
Existing cached checksum reads do not claim allocation headroom. Partial
preparation is retained, never overwritten.
An internal `managed-existing-vm` package is never relabelled as a full public
Host release. Public Host receipts and the exact signed package entry must carry
`hostUpdateProtocol: warm-generation-v1`. Legacy closed receipt parsers reject
this new field before download or installer handoff, preventing publication from
triggering their old stop-first updater. The new parser requires that field for
Host releases and forbids it on Desktop receipts. Unsigned Windows packages do not satisfy warm publisher admission.

The incumbent opens one exact admitted candidate through a private child pipe.
The one-use ticket binds the source, receipt, original process birth and actual
native host/user/guest identity. Standby connects only the same already-running enrolled VM. It creates no VM,
account or grant. Its Chromium directory is separate from the incumbent's. After
source, signature and actual child PID/birth admission, the incumbent transfers
only its existing Console login cookies over the one-use private pipe. Cookie
scope, expiry and security attributes are preserved; device-scoped storage and
remote private keys are not copied. Both actual Console renderers must authenticate
`/api/users/me` as the same immutable account before transfer. Logout or an account
switch blocks retirement. An exact authoritative `401` from that same endpoint
is a separate typed signed-out state: it transfers no cookies and must remain
signed out on both real renderers. Anonymous CSRF/session cookies do not grant
an account, and network/redirect/other-status failures never count as sign-out. No cookie values or user identifiers enter the journal. On Windows every later admission re-hashes that retained ZIP and
re-decodes its entire closure against actual files; Authenticode or a mutable
local resource hash alone cannot qualify `app.asar`. Standby exposes only read-only connection state through the native
SDK. It must load the real Console with its preload, prove the actual SDK state
and complete an authenticated read-only guest SDK request before becoming ready.

After the incumbent rechecks the same candidate PID/birth, publisher, source and
original connection, it reserves new native work, commits the closed owned
generation catalog and transfers the single-instance lock. Only the candidate's
acknowledged active state allows the old Host to detach its own viewer/SDK and
quit. The original VM, Desktop, Codex processes and tasks are never stopped by
this path. Later canonical launches follow only that admitted private catalog.

A failed or uncertain handoff retains its one-use pending record and both owned
occurrences for inspection; it never kills an unconfirmed process or guesses
that publication/activation can be replayed. A later genuinely active source may
archive only its matching completed record using the durable source/receipt-bound
active acknowledgement. That acknowledgement remains historical across a later
legitimate cold boot; it never claims to prove the new boot. Signed settled Windows Hosts use the
same exact original VM custody and guest enrollment. Factory Tart uses a separate
positive-capability native protocol: the original owner arms a source/receipt-bound
standby, the candidate observes the original guest without VNC/input authority,
and only the original private channel may commit the exact live child. The guardian
then transfers its existing Tart authority, releases candidate VNC, and requires
completion plus a following lease before normal ownership. Original factory
material remains sealed and pinned for later cold launches through the current
helper's closed retained-launch operation. Older live guardians that do not
advertise this protocol stay running with the update pending; no unsupported
frame is probed. Older installed clients also need an explicitly reviewed
compatible first migration; their stop-first protocol cannot be called seamless.

Source checks are not native acceptance. A release still requires actual native
overlap evidence: candidate publisher/source/path/principal and guest identity,
SDK/UI readiness before old retirement, unchanged original VM/Desktop/Codex
occurrences, and successful tools while the owned handoff drains. Mac and Windows
must each qualify on their original native target before seamless updates are
reported as verified.
