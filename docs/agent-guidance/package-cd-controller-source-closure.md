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
