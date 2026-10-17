# Host acceptance runtime

Host acceptance keeps explicit original-host Node overrides supported. On a Mac
without an override, it can use the already installed signed Aglit host app's
Electron engine in its existing `ELECTRON_RUN_AS_NODE` mode. The downloadable app
does not need a separately installed Node for this read-only acceptance probe.

The fixed native bootstrap selects exactly one installed customer-controller
entry with the sealed artifact's actual source. Before executing that binary it
verifies Developer ID/app identity, notarized Gatekeeper admission, the arm64
framework and its existing V1 RunAsNode fuse. A missing, disabled, removed,
ambiguous or unknown fuse blocks before execution. No fuse is changed and no GUI
fallback is attempted. It rechecks signature/source after reading the fuse and
starts the fixed probe with a closed environment, bypassing Electron's GUI/main
entry. The probe independently admits the original enrollment, signed host and
actual host-process/audit records as before. It never launches a VM or dispatches
a tool to make an observation look successful.

Electron documents this as a production environment mode; its fuse disables the
mode by ignoring the variable. The wire layout and enabled state are from
Electron's maintained fuse reader. This implementation only reads those bytes:

- https://www.electronjs.org/docs/latest/api/environment-variables#electron_run_as_node
- https://github.com/electron/fuses/blob/main/src/index.ts
- https://github.com/electron/fuses/blob/main/src/config.ts
- https://github.com/electron/fuses/blob/main/src/constants.ts

Windows keeps its explicit admitted Node path. The fixed bootstrap stays below
the native command-size limit and reads one bounded LF-framed public probe from
SSH stdin. It verifies the exact SHA-256 expected by the reviewed caller before
starting the owned Node child; probe source never appears in argv. The existing
runner stdin/child-occurrence tracking remains in use. Native Windows publisher
and original-host evidence checks are unchanged.

No new packaged resource, dependency, signing option or notary submission is
introduced. Actual signed Mac installation, fuse
inspection and a real original-host bridge observation still require live
Pipeline acceptance. Source/syntax checks alone do not establish that result.
