# Closed package publisher failure diagnostics

`github-package-release.cjs` emits one `Package release failure:` JSON record on
its existing failing CLI path. The record has a fixed kind, internal phase and
operation enums, a closed error class, whitelisted system code and signal,
bounded numeric exit/HTTP status, and a fixed reason enum. Native command output
is inspected only within a bounded private buffer to derive HTTP, rate-limit or
transport hints. Raw messages, output, arguments, URLs, paths, response bodies,
credentials and candidate contents are never included. Unknown or malformed
metadata produces only generic closed fields. JSON parsing failures identify
their fixed internal boundary without including the input or parser message.

The diagnostic is best-effort and never replaces the original exception, return,
exit failure or closed `Release check:` category. It does not authorize a retry,
alternate credentials, uploads, promotion or any bypass of source, asset,
privacy, signing, inventory, freshness or platform-pointer checks. GitHub-hosted
access and transport can differ from an operator's read-only candidate audit;
an intact candidate alone does not prove the independent workflow can read it.

Publishing a new target platform now runs the same source-freshness predicate
before candidate downloads and retains the immediately-before-public-write
check. Verification and recovery of an already public target platform keep
their original full inspection and canonical publication/pointer validation;
receipt-name presence skips only the additional early check and grants no
admission. The final public release is still read again after inspection. A
known superseded or unverifiable new source stops before payload download;
the later check still protects against changes during inspection. An actual
release build must freeze the reviewed integration result/current source. A
merged feature branch head can omit runtime changes integrated after that head.
Preserve rejected candidates and rebuild normally from the reviewed source;
never relabel an existing artifact or change its source/dirty metadata.
