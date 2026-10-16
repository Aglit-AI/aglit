# Desktop package contents

The desktop installer contains the native Electron shell, compiled application
code and third-party runtime dependencies. It is distinct from the physical
host-controller installer and from a signed managed-runtime update.

Copilot is no longer an installation dependency or bundled provider. Remove its
root and desktop lockfile references, required prepack copy, unpack closure and
Mac signing workaround together. Explicit file exclusions also reject Copilot
left in an older warm dependency tree. Compatibility records, existing provider
settings and credentials are not deleted by a packaging change.

The packaged FFmpeg dependency under `app.asar.unpacked/node_modules` is the
single offline binary. Its loader and platform manifest are explicitly unpacked
so ordinary Node processes can resolve them without Electron ASAR support.
`install-ffmpeg.js` resolves that dependency through Node's
ordinary parent-directory module resolution; legacy vendor lookup stays as a
fallback for older installations. New packages exclude the duplicate
`dist-electron/desktop-app/scripts/vendor/@ffmpeg-installer` tree. Non-Windows
packages exclude Windows native executables/libraries. The `cytoscape-fcose/demo`
directory is excluded, retaining its graph-layout implementation.

Before signing, `assertDesktopPackageContents` checks the ASAR index and known
native/package roots for these retired payloads and requires the canonical
FFmpeg binary for the selected x64/arm64 target. It reads package contents only;
it does not remove device installations or user data. `reportBundleSize` reports
the twelve largest packed groups from the bounded ASAR index, excluding
unpacked entries to avoid double counting.

## Measured baseline and reduction

The October 15 managed Mac arm64 shell candidate
`df444033-2fcf-451b-8e1d-5b1d3612f61f` was 843,170,329 bytes compressed and
2,300,252,876 bytes installed. Its 464,270,293-byte ASAR contained a 9,823,821-byte
JSON index and 454,446,453 bytes of packed files. Largest packed groups included
ONNX web (52.6 MB), Transformers (41.8 MB), Excalidraw (37.8 MB), its Mermaid
converter (37.6 MB), compiled UI (34.3 MB) and Mermaid (29.2 MB), in decimal MB.
These dependency directories are not equivalent to unique application code.

The actual electron-builder FileMatcher applied to that candidate's unpacked
file inventory excludes 156 files totaling 425,227,710 installed bytes and
198,936,707 compressed bytes. This includes Copilot, WindowsInputHelper and the
second FFmpeg copy. The separately packed demo GIF is another 4,631,886 bytes.
These are savings measured against the prior inventory, not a claim about a
newly built/signed installer's final size or timing.

Do not blanket-remove Mermaid, ONNX/Transformers, provider dependencies or native
libraries based only on size. Mermaid is resolved by the backend reply validator;
Transformers is dynamically imported for semantic matching. Removing large UI
packages from the dependency graph requires proving their compiled and dynamic
runtime import closure first.
