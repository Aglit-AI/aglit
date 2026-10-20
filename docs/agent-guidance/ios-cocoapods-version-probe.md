# iOS CocoaPods version admission

`prepareIosPods` checks the pinned CocoaPods `1.16.2` before starting
`pod install --deployment`. The read-only version check has a separate bounded
60-second limit and a `mobile-ios / pods-version` timing record, including elapsed
milliseconds and success or failure. Failures identify the version probe and
its elapsed/limit values without printing environment variables or Ruby stderr.

This addresses the observed `spawnSync pod ETIMEDOUT` before any `pods-install`
stage: the former version-only limit was 10 seconds while concurrent native
workers shared low-priority disk access. The exact cause of that startup delay
is not inferred from a later successful check. The version must still match
`1.16.2`; the probe does not retry or install another version.

The one-hour install limit, `--deployment`, reviewed `Podfile.lock`, native input
custody and the enclosing heavy-work/disk guards remain unchanged. A probe
failure still stops this build before dependency installation.
