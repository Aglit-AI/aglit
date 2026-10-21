# Package CD controller source closure

The stable launcher and selected controller must use the same source-closure
paths when preparing and validating a generation. Adding a path only in the
selected controller makes it reject a clean generation prepared by an older
stable entry. Keep shared native publication contracts in `scripts/deploy`,
which the established closure already hashes and materializes. The Worker and
native publication commands import that one contract without changing its
request schema, authorization or protocol.

This repair changes source layout only. It preserves retained generation records,
source and dirty-tree checks, native custody and operator configuration.

Controller preparation reads ownership from the wrapper's actual lease root:
either the established deploy root or its exact `build-invocations/<UUID>` child.
Every selected directory and owner file retains canonical, original-owner and
non-writable custody checks. The wrapper PID, label, original cwd, creation time
and launcher ancestry must still match the admitted preparation request. This
does not serialize independent builds or accept another invocation's selector.
An installed stable entry containing the old global-only check needs the normal
preserving installer refresh; merging source alone cannot update that entry.

Saved generations authored by controller blob
`9c857e5975e718a1dc961f1778c741b37fb948f4` may retain its expanded closure hash.
Read compatibility requires that exact authored controller blob and the complete
Git-tree hash over the established paths plus all three historical publication
contract paths. It changes no saved record or source bytes. Other historical
profiles remain rejected; new generations always record the current closure.
