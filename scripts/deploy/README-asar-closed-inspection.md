# Closed ASAR inspection

`scan-github-release.py` retains its whole-container privacy scan, archive hash,
all logical member scans, signature checks and existing size/depth/entry budgets.
`asar-closed-inventory.py` adds closed metadata admission before member traversal:
strict Pickle envelope and zero alignment padding, duplicate-free JSON, closed
entry/integrity shapes, contained existing links and complete packed payload
coverage through EOF. Exact same-range aliases from the pinned ASAR writer are
supported only with identical integrity metadata; every logical path still scans.
Partial overlaps, gaps, trailers and arbitrary header strings fail closed.

An unpacked header describes the bytes before normal native signing and final
build-info sealing. It is not authority for final unpacked bytes. Each declared
unpacked member must map to an actual ordinary file in the same inspected outer
ZIP/native inventory, and every physical byte is scanned and hashed independently.
Native files stay open during scanning and are rechecked for identity/stability;
links must map to the same contained logical and physical targets. Extra physical
files remain scanned. Packed integrity remains an exact content/block-hash gate.

`ASAR_METADATA_OBSERVATIONS` retains bounded, hash-only structural observations
for private operator diagnostics: header digest, hashed archive path, actual file
count/bytes and pre-sign size/hash/block mismatch counts. It does not change the
closed public release receipt or grant public provenance. The actual cb5 diagnosis
found61size/64whole-hash/65block differences after signing; these are not by
themselves corruption or permission to skip final-byte inspection. Empty files and
old streaming exact-block-boundary integrity follow the closed ASAR3.4/4.3 forms.

This strengthening grants no privacy exemption. Removing aggregate inspection or
adding exact public-file provenance is a separate reviewed change. Full actual
native artifact privacy/signature and fresh/cold/reopen qualification still apply.
