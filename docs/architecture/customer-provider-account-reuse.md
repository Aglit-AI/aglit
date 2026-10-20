# Customer VM account reuse

The host setup opens without an Aglit account. Its steps are Set up mini computer,
Connect Codex and Finish setup. New customer setup supports ChatGPT / Codex only.
The shared native setup contract owns the supported provider list; the chooser,
metadata discovery, native import and draft admission consume that list.
A valid Codex account selection and model are required before saving or activating
setup. A separate closed v1 storage reader accepts historical multi-provider,
non-Codex and empty drafts, then displays Codex recovery choices. A selected Codex
account keeps a currently valid Codex model, or receives the canonical default;
non-Codex-only choices return to Connect Codex. The original stored record stays
unchanged until an explicit save, and activation rejects unsaved recovery choices.
Aglit sign-in and Anywhere Access remain optional after guest setup.

Discovery reads metadata from fixed supported CLI locations and exact default
Keychain items. It does not enumerate Keychain entries or copy browser profiles.
A separate native confirmation authorizes reading and copying only the selected
provider logins. Provider secrets stay out of renderer state and progress records.

On Mac, **Sign in with ChatGPT** requests native confirmation before opening the
official browser login. The host verifies the installed official Codex app and
its fixed native CLI with OpenAI's signing identity. The action stays available
while stopped before the first account copy, even when default-file metadata or a prior vault record exists.
It runs only `login` and
`login status` with a private temporary home, ChatGPT authentication and file
credential storage, then seals the normalized OAuth record in the existing
OS-owned vault and removes the temporary files. A successful explicit re-login
rotates an existing vault record while retaining its account ID; the prior record
is retained until browser sign-in succeeds. Existing default Codex credentials and
configuration stay in place. Closing setup, cancelling sign-in, owner changes or
the bounded deadline cancels the exact login child. The host ships no Codex CLI
and starts no inference process. If the official app is absent, setup requests
its installation in Applications. Windows continues to reuse its default local
Codex login. [Official Codex authentication](https://learn.chatgpt.com/docs/auth)
defines the browser login and `cli_auth_credentials_store` behavior.

Host sign-in repairs first setup only. Native host history records the exact
Codex account copy attempt before sending credentials, then records its confirmed
receipt. Once that boundary is reached for the current VM, both native admission
and the shared setup UI disable host re-login; an uncertain copy stays preserved.
Older installations without that history still receive explicit confirmation
that a host sign-in does not replace an already-copied guest login. Replacing a
seeded account requires a separate guest-bound consent and drained model/browser
rotation protocol plus actual guest acceptance. Ordinary guest OAuth refresh
continues to update its own credential and receipt.

```mermaid
sequenceDiagram
  participant User
  participant Host as Native host controller
  participant Vault as Protected account vault
  participant Guest as Original enrolled VM
  User->>Host: Select Codex, finish setup
  Host->>User: Confirm selected account copy
  User->>Host: Approve
  Host->>Vault: Import normalized selected OAuth records
  Host->>Guest: Send accounts over pinned private SSH
  Guest->>Guest: Verify native guest owner, hardware and host/VM binding
  Guest->>Guest: Seed absent account files, read back hashes
  Guest-->>Host: Metadata-only account receipts
  Host->>Guest: Activate selected guest model
```

A copy receipt is bound to installation, physical host, VM, provider and account.
It grants no remote authorization. Before copying, the guest verifies its private
native owner record; before acknowledging completion it checks that record remains
unchanged and that the installed account bytes match the receipt. Existing ready
accounts are preserved. For Codex, Grok and Gemini, the guest model service updates
the account file and its hash receipt when refreshing OAuth, so a subsequent setup
retry must compare with that current receipt rather than overwrite it with the
host's original credential. A mismatching file or owner fails closed.

The native vault retains historical provider records; managed runtimes and their
existing provider harnesses are unchanged. Native browser access still needs its selected
ChatGPT/Codex account and guest-local vendor onboarding. Installing an app or
copying an OAuth record is not evidence that model inference or browser control
works; those require end-to-end acceptance on the actual VM.

## Windows custody and refresh

Windows imports are serialized per host controller to preserve the DPAPI account
index. A protected account reference must still appear in the original VM's
index before its credential can be read. Discovery, copy consent and guest-copy
wiring live in `customer-windows-setup-main.ts`; no Aglit login is required.

Guest model requests share a bounded, cancellation-aware per-account queue. This
keeps Codex credential leases from racing OAuth refresh across chats. Every model
request, Gemini credential read and refresh verifies the current guest receipt
and its file hash, preserving fixed account/VM/native owner bindings while allowing
only the credential hash to change. Claude Code continues to own its separate
vendor credential refresh; this model worker only brokers its browser authority.
