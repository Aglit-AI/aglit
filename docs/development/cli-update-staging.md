# CLI update staging and retention

An npm update keeps a newly allocated download directory after the CLI pointer
or the pending Desktop update record has been saved. A download, integrity check,
extraction, signature, cancellation or record-write failure cleans up the
attempt's private directories once the npm process has exited. Cleanup checks
the directory's filesystem identity and reports a recovery error if removal
fails or the directory has changed.

On macOS the existing updater also checks for obsolete installs when its CLI or
Desktop version is already current. Once the selected CLI is running and
Desktop activation has settled, it releases the previous CLI pointer. The
collector removes superseded installs and recognizable abandoned npm stages in
bounded passes. It preserves current selections, pending activation and recovery
inputs, live native readers and directories with unknown contents.

A released, paired CLI/Desktop update is required for installed adoption.
