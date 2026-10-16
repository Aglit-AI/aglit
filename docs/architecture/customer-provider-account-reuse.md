# Customer VM account reuse

The host setup opens without an Aglit account. Its steps are Set up mini computer,
Choose AI providers and Finish setup. Aglit sign-in and Anywhere Access remain
optional after guest setup. Users can leave accounts for later, or remove an
account that becomes unavailable between discovery and installation.

Discovery reads metadata from fixed supported CLI locations and exact default
Keychain items. It does not enumerate Keychain entries or copy browser profiles.
A separate native confirmation authorizes reading and copying only the selected
provider logins. Provider secrets stay out of renderer state and progress records.

```mermaid
sequenceDiagram
  participant User
  participant Host as Native host controller
  participant Vault as Protected account vault
  participant Guest as Original enrolled VM
  User->>Host: Choose providers, finish setup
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

Codex, Grok and Gemini inference uses the common Codex harness. Claude remains
on the Claude Code CLI harness. Native browser access still needs its selected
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
