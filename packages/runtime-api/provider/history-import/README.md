# Provider history import

The original employee/device owner supplies an explicit bounded plan using
`codex-import-plan.schema.json`. Plan IDs and filesystem paths are routing data,
not authorization. Backend callers must resolve the employee root, account
namespace, source files and target homes through their existing native owner
capability. Run the operation on that original device. Do not transfer real
histories, auth files or native homes between machines.

The installer converts each selected source automatically, installs the native
Codex history without overwriting an existing conversation, verifies the exact
thread through official Codex read/resume/list, and writes a verified binding
receipt alongside the imported rollout:

```sh
node packages/runtime-api/provider/history-import/import-provider-codex.cjs \
  --plan /absolute/path/to/owner-plan.json \
  --upstream-source /absolute/path/to/reviewed/session-migrate-source \
  --python /absolute/path/to/python3 \
  --codex /absolute/path/to/native/codex
```

This local operator command inherits the original device user's OS access; its
ownership check is not a remote authorization adapter. Native/backend callers
use `installOwnerPlan()` with a fresh `authorize()` callback that returns the
admitted owner and `admittedTargetHomes`. Every native RPC checks that capability
before and after the request. A supplied `requestFactory` can reuse the retained
native owner; its `close()` must release only the import lease.
Import leases must explicitly admit read/resume/index operations; do not widen
an existing readonly history lease. Omit `initialize()` when reusing an already
initialized owner, so import never reinitializes the original native process.
The standalone
command starts a bounded native reader on the explicitly selected original home
and stops it before returning. It never starts a model turn or executes historical
tools. This does not add browser/provider-switch discovery or change Recents
admission: those consumers must use the persisted exact native binding through
their existing authorized owner, never infer ownership from an import receipt.

For a dry run with no native process or history writes:

```sh
python3 packages/runtime-api/provider/history-import/import-provider-codex.py \
  --plan /absolute/path/to/owner-plan.json \
  --upstream-source /absolute/path/to/reviewed/session-migrate-source
```

Use clean library source at commit
`45351ff95ce79684c23377920b92026ecbe9759b` from
<https://github.com/xhluca/session-migrate>. The pin verifies every Python module
and the MIT license before importing library functions. No installer, package
installation, discovery, credential copy, model-based translation or historical
replay is used. The pure Python converter denies network and subprocess calls.

Supported source plans include Claude, Grok, Pi, OMP, exported OpenCode/Kilo,
Muse and Qwen. Grok selects one native session directory containing
`summary.json` and `updates.jsonl`; its source hash is SHA-256 of those exact bytes
joined by one NUL byte, matching the pinned library. Other admitted formats use
one explicitly hashed native transcript/export. Database adapters and formats
requiring undeclared companion files remain outside this bounded source contract.
Existing Codex histories are preserved in place, with no rewrite or relocation.

IDs are deterministic over the original device, employee, account namespace,
source format/path and source session ID. Changed source content conflicts rather
than replacing an existing import. A repeated import preserves the original
imported byte prefix and any native continuation appended after it. A native
verification failure retains the exact target for diagnosis/retry and publishes
no verified binding; it never deletes a provider-owned file or changes source.
A competing same-thread import is rejected by its exclusive per-target lock.
An interrupted stale lock requires original-owner inspection, not automatic
lock theft. This is per-entry atomic admission, not an all-plan transaction.

The receipt retains source/target hashes, original account/home/thread binding,
proof references, library warnings and omission counts. It is private import
metadata, not a discovery index or access grant. The Python dry-run proposal
remains explicitly unverified. Do not surface private home paths through HTTP.
Tools stay historical records and are never executed during import. The pinned
writer truthfully emits its legacy 0.144.4 schema; do not relabel its version or
invent native item IDs. Private reasoning is omitted and recorded as an omission.
Codex may omit legacy tool records from native UI items; Aglit proof references
remain at their original session-scoped locations. Missing tool IDs fail closed.

Brian qualification used authored Grok history and official Codex 0.166:
conversion, native read, original imported thread resume and index listing passed
without credentials or inference. Repeated installation preserved native resume
metadata. This does not establish Windows, signed-in Aglit UI, automatic startup
migration, or real-history acceptance for every library adapter.
