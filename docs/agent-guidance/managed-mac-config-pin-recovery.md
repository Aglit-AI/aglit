# Administrative legacy Mac VM config pin recovery

Normal enrollment still requires the original raw config pin, or an already
installed matching canonical pin. `--upgrade-config-pin` remains limited to a
legacy record whose original raw bytes still match. Do not use recovery for a
record with a canonical pin or for changed identity/options.

For an explicitly authorized original-host repair without the genuine old config
preimage, `prepare-managed-mac-enrollment.mjs --recover-config-pin <request>` uses
the closed `packages/host-app/schema/managed-mac-config-pin-recovery.schema.json`
contract. The canonical operator-owned request must be mode0600, single-link,
absolute and stable. Bind the reviewed root enrollment hash, actual current raw
and native plutil canonical config hashes, original physical UUID/UID/VM path,
registry RSA fingerprint, old installed source and native Host PID/birth/binary
hash. Use a fresh UUID and expiry at most 30 minutes ahead. These selectors are
comparisons; they grant no authority.

Use the existing normal enrollment arguments for the exact registry device,
physical-host account, existing guest SSH identity and known-hosts file, native
Python, and a new private output receipt. Without `--install`, recovery performs
read-only native admission and returns the proposed record. It never requests
administrator access or contacts the owner update socket.

With `--install`, the existing worker first proves original physical assignment,
official signed running Tart, original guest SSH custody, a fresh random RSA
challenge against the registry key and the authenticated guest runtime port. All
old identity and option fields must equal that derived record. It admits the old
signed installed Host and its protected native owner descriptor, and proves the
same Tart/Virtualization PID births, responsibility and exact disk handle using
the existing qualification-maintenance custody code.

The exact fixed root program then executes a read-only preflight through existing
`sudo -n` authorization. It admits and probes only an already installed,
Apple-signed direct Command Line Tools Python with protected root-owned resources.
It never invokes the `/usr/bin/python3` installer launcher or elevates a writable
Homebrew interpreter. Missing that interpreter or legitimate administrator authorization refuses
before owner contact. No password reader or authentication fallback is added.
Only after preflight succeeds does the existing capability/nonce update protocol
require a fresh native HID idle time of at least 60 seconds, request Host
quiescence and wait for the exact process to exit. Existing warm-generation
records refuse the legacy recovery path. Busy or
invalid owners refuse; no VM stop, kill, clone, SSH access grant or key transfer
occurs.

Root rechecks hardware, original enrollment/config, signed installed app and
unchanged running VM processes, and requires all Host consumers closed. Under a
root-owned lock it exclusively archives the original bytes at the fixed sibling
`host-vm-enrollment.config-pin-recovery-<requestId>.json` (0600), fsyncs them, then
compares the old inode/bytes and current config again before atomic replacement.
The replacement preserves the original `vmConfigSha256` and every other field,
adding only `vmConfigCanonicalSha256`. An existing archive or changed old record
refuses replay. A failure after quiescence can leave Host closed; a failure after
archiving retains the exact old bytes and consumes that nonce. Inspect the fixed
record/archive before preparing any new reviewed request. Restart/migration is a
separate authorized installer operation after the recovery is verified.

Local check:

```sh
python3 scripts/dev/check-managed-mac-config-pin-recovery.py
```

The fixture executes the actual worker and privileged CAS program against local
files, native plutil hashes and real RSA public-key parsing. Explicit adapters
provide native hardware/process/owner observations and map the administrator UID
to the local fixture owner. It never connects to employee devices or executes
sudo. Real physical identity/SSH/VM and installed-owner behavior require separate
read-only native evidence and a reviewed action plan before recovery is run.
