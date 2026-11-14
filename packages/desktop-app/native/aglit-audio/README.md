# Aglit Audio (macOS)

`AglitAudio.driver` exposes **Aglit Microphone**, a stereo 48 kHz Float32
CoreAudio input/output pair. Aglit's authorized WebRTC receiver writes viewer
microphone audio to its explicit output; remote applications select its input.
The driver does not capture the physical microphone or speakers, use the network,
change default audio devices, or request permissions. Native ScreenCaptureKit
system-sound capture remains separate.

The timestamp-addressed buffer has fixed storage, no allocations or locks in I/O,
and 1,024 frames of input latency. Recording clients read independently. Missing,
expired, and overwritten frames are silent. A stopped/restarted I/O session clears
the buffer. Nonfinite samples become silence and out-of-range samples are clipped.

## Build and checks

Set `AGLIT_BUNDLE_AUDIO_DRIVER=1` on the existing native producer
(`build-screen-capture-helper.js`) to invoke `build-aglit-audio.cjs`, or configure
this target directly with CMake. Distribution remains opt-in until installation
and device acceptance pass. The producer
bundles the driver under `desktop-app/bin/audio` and requires the company's
Developer ID signature outside Dev. Its binary and metadata enter build provenance.
The normal app resource mapping keeps that directory outside ASAR.

For focused checks, configure with `-DAGLIT_AUDIO_BUILD_CHECKS=ON`, build serially,
and run `ctest --test-dir BUILD_DIRECTORY --output-on-failure`. The plug-in check
loads the actual compiled module and checks its factory, UID and stream formats;
the PCM check exercises loopback, independent readers, silence, wraparound, reset,
invalid samples and concurrent overwrites. These checks do not install the driver
or establish real CoreAudio/device acceptance.

## Installation and acceptance boundary

Bundling does not register a CoreAudio device. A signed installer must place the
verified bundle in `/Library/Audio/Plug-Ins/HAL/AglitAudio.driver` through normal
macOS administrator approval. Do not restart CoreAudio or change existing default
devices to make installation appear ready. Verify both recording and playback
endpoints, then a real remote microphone recording, silence after disconnect,
reconnect, multiple readers and system-sound echo isolation on an authorized Mac.
Until that installer and device acceptance are qualified, existing BlackHole
bootstrap remains available. The viewer prefers one Aglit endpoint when present
and otherwise retains the existing virtual-cable selection rules.

## Dependency and licensing

CoreAudio property dispatch uses libASPL at commit
`633e0f70203edd87d320fc5a3cae901e1363aac5`, with archive SHA-256
`8583fb549419eab14b5c636ee4eb1f0b1df74c534eaf2f990d8bb0fb5de6e01b`.
The build uses the pinned checked-in generated sources and copies its MIT and Apple
license notices into the driver. It does not include BlackHole source or binaries.
