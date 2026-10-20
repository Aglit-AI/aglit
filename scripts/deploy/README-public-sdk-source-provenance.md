# Public SDK source occurrences

`public_sdk_source_provenance.py` proves five specific public occurrences in
four Windows SDK files: the two commercial-license contacts, the package and
Ruby author contacts, and the Go publisher's public GitHub SSH URL. Its reviewed
packet pins each complete expression, finding offset, length and SHA-256.

The trusted inspector supplies the four exact blobs from the release's Git
commit. The candidate must equal its corresponding complete source blob. The
helper also requires an exact Windows member path and one occurrence of the
reviewed expression. Whole-file equality does not exempt that file: only the
requested, exact email finding span receives a fixed role. All other emails,
privacy categories, appended bytes and unknown occurrences remain inspected.

```mermaid
flowchart LR
  Git[Release Git blobs] --> Equality[Exact member and byte equality]
  Packet[Reviewed finite expression packet] --> Span[Exact occurrence span]
  Equality --> Span
  Span --> Mask[Mask only the proved original span]
  Mask --> Scan[Scan all remaining raw and decoded bytes]
```

The scanner calls `applies(name, platform)` and then
`prove(name, category, data, start, end, source_commit, source_blobs, platform)`
on original bytes before decoded privacy views. A successful proof returns one
fixed role; an unknown finding returns `None`. Missing or malformed trusted
source or proof policy raises `ProofUnavailable` with a fixed category. The
source map must contain exactly `SOURCE_PATHS`, with bounded byte values.

This helper neither fetches source nor writes files, runs candidate code,
accepts caller-defined URLs or paths, or grants whole-member/domain exceptions.
Packet changes require source review and a new packet digest in the helper.
