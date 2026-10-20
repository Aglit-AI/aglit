# Factory preparation failure diagnostics

An unsuccessful `prepare-customer-factory.cjs --create` invocation emits a closed
`aglit-customer-mac-factory-preparation-failure-v1` record. If the invocation has
already created and still holds its private factory namespace, and its exact
native child has closed, it also writes `factory-failure.json` exclusively with
mode `0600`. Existing files are never replaced. An interrupted or failed attempt
remains rejected; no diagnostic authorizes a retry or factory qualification.

The contract is `$defs.preparationFailure` in the existing, source-bound
`customer-factory-preparation.schema.json`. Earlier receipt definitions retain
their original meanings. The separate failed namespace cannot pass the ordinary
pristine factory layout. If persistence fails, the process still fails and may
emit the valid closed diagnostic on stderr; file presence is not assumed.

The record contains fixed stage and cause codes, capacity-boundary flags, and
the last command's actual spawn/close/exit/signal observations. A command error
notification is not treated as closure. The controller waits for `close`, and
records its first requested stop reason separately from any concurrent flags.
The existing stdout limit and timeout still stop only the owned child. A
timeout, output overflow, external interrupt and native nonzero exit remain
distinguishable. The stage of the last command can differ from the stage of a
subsequent guard rejection.

Capacity observations are deliberately separate:

- `exactCapacityFailureSample` is the bounded number already read at the actual
  rejected raw-free or ImportantUsage inequality, with its actual requirement.
  No thresholds, comparisons, native volume checks or custody checks change.
- `freshAtCapacityRejection` is a new raw-free observation at the catch boundary,
  before cancellation is requested. It is not relabelled as the failing value.
- `postStopRaw` is another fresh observation after the owned command has closed.
  It cannot prove what free space was while the restore was active.
- An unavailable sample uses `available:false`; its zero placeholder is not a
  claim that the disk had zero bytes free. Generic capacity custody/query
  rejection remains distinct from an observed low-space inequality.

Only `tart create` stderr is captured, up to 16 KiB in memory. The record can
contain an allowlisted NSError domain and bounded numeric code when unique;
unknown, multiple or truncated results stay unclassified. Native text, paths,
command arguments, account information and credentials are never persisted.
All captured stderr bytes are discarded after categorization. `CI=1` selects
Tart's plain console progress logger; it is not a no-Dock flag and does not alter
the signed vendor app. No VM is started or retried by these diagnostics.
