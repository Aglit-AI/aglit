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

Before starting Desktop, the CLI rechecks the selected installation after
verification. If an ordinary Mac launch overlaps a switch, it verifies the new
selection once and looks for its process. A prepared update stays bound to the
original selection. Other platforms stop a stale launch and leave activation
to the updater.

On macOS an already queued launch of the previous app exits quietly only when
the private receipts, running marker and same-user process path identify the
replacement. A missing or inconsistent record still raises the startup error.
The change takes effect in the launcher and Desktop versions that contain it.
An older app already on disk retains its original startup behavior.

For release verification, overlap a normal CLI start with an approved update.
Check the selected version and PID in CLI status, confirm project sync recovers
and check runtime.log for rejected launches. With a confirmed running replacement,
opening the preceding build containing this guard should log a skipped launch
and leave the current PID unchanged.

A released, paired CLI/Desktop update is required for installed adoption.
