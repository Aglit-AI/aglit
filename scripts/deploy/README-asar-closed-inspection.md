# Closed ASAR inspection

`scan-github-release.py` retains aggregate privacy inspection and whole-container
hashing, all logical member scans, signature checks and size/depth/entry budgets.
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

After closed inventory and each packed member's integrity/privacy scan, an exact
public npm member or an existing verified vendor code prefix can project only its
proved byte range into aggregate inspection. The aggregate pass hashes all original
bytes and scans every unproved byte in ASCII, UTF-16 and escaped forms. Spaces mark
proved public ranges during detection so unrelated bytes never concatenate. A
package name, extension, directory or caller-supplied header hash grants no range.

Email-like filenames such as PDF.js `@2x.png` assets require an exact path in the
official lock-bound package and full held file size/hash equality. Only those JSON
filename tokens receive metadata projection; arbitrary header strings still fail
the closed schema. The Undici `lib/web/cookies` source directory additionally needs
official directory metadata and at least one fully proved descendant; every shipped
child requires an exact public member tuple, even when its body contains no private
pattern. Other credential/state paths remain forbidden. Links cannot use these path
exceptions. Declared unpacked names join the same archive's actually scanned physical
files before inspection can succeed; pre-sign header hashes never admit final bytes.

This is public-origin classification, not a whole-file or vendor-name waiver.
Full actual native privacy/signature and fresh/cold/reopen qualification still apply.
