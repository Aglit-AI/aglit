# CLI update staging

The CLI keeps a newly allocated runtime directory only after it has verified the
runtime and saved the durable pending-update record. A checksum, extraction,
signature, cancellation or record-write failure removes that attempt's private
directory before the updater returns the original failure.

Removal checks the allocated directory's original filesystem identity. A replaced
directory or failed removal stays preserved with a recovery error. This path never
collects older generations or touches installed, rollback or pending runtimes,
account data, device enrollment or the user's profile.

The updater still needs a qualified paired CLI/Desktop release and normal native
activation checks. Shipping the source fix does not establish installed adoption.
