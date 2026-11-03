# Offline provider history conversion

`import-provider-codex.py` consumes an **explicit plan issued by the original
employee/device owner**, using `codex-import-plan.schema.json`. Plan IDs are
routing metadata, not authorization. The caller must resolve the profile,
employee, admitted provider account namespace, original source files and target native home through the existing
owner capability before calling it. It must run on that original device.

The command is dry-run only:

```sh
python3 scripts/migrations/import-provider-codex.py \
  --plan /absolute/path/to/owner-plan.json \
  --upstream-source /absolute/path/to/reviewed/session-migrate-source
```

Use a clean source directory for upstream commit
`45351ff95ce79684c23377920b92026ecbe9759b` from
<https://github.com/xhluca/session-migrate>. `session-migrate-pin.json` verifies
all Python module bytes and its MIT license before importing library functions.
Already-loaded library modules must also resolve to these verified source files.
There is no downloaded installer, package installation, provider CLI invocation,
discovery, credential transfer, network operation, resume or model turn.

`convert_owner_plan()` returns converted bytes and a content-free manifest in
memory. It preserves existing Codex histories without rewriting or relocating
them. The deterministic new ID binds the original device, employee, admitted account namespace, source
format/path and original source session ID. Source hashes detect edits and make
repeated identical inputs reproducible. The native owner must reject conflicting
existing artifacts rather than overwrite them when an original source changes.
Proof references stay at their existing employee-scoped session asset locations.
The manifest records upstream omissions, source/target hashes and limitations;
it is an import/rollback receipt, never a chat discovery index.

Only the qualified Claude transcript adapter and preservation of existing Codex
histories are admitted initially. Other providers, database/multi-file formats,
Aglit-only projected histories and Gemini need explicit qualified adapters; they fail closed rather than silently lose chats. Upstream advertises
Linux support. An authored Claude fixture converted on macOS and the pinned
Codex legacy writer were qualified with an isolated official Codex 0.166
`thread/list` and `thread/read`, with no credentials or inference. This is not a
Windows or real-history migration acceptance claim. The legacy writer retains
tool records, but Codex may omit those records from its native UI items. Titles
and private reasoning may be omitted; scoped Aglit proof/notification artifacts
must remain accessible alongside the native thread.

Installation is intentionally absent until the shared native owner supplies its
exact thread/home binding, source snapshot validation, create-if-absent install,
rollback and post-import native read/index validation. No real history has been
migrated by this command.

The manifest’s version-1 `targetBindingProposal` is explicitly unverified. It
does not issue native ownership; only the original admitted owner can verify the
import through Codex and register the exact thread/home/account binding. Inputs
with missing tool IDs fail closed until a deterministic repair is qualified.
Missing/invalid source timestamps use the explicit stable owner-plan timestamp.
