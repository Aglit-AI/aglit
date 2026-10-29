# Windows Codex 26.1023.6621.0 native component review

The original enrolled Windows guest updated its official current-user Codex Store
registration from `26.1023.6123.0` to `26.1023.6621.0`. The native app and its pipe
were already live. Desktop's public-asset migration failed closed at stage 3,
guard 15, before changing configuration because the plugin/component set was new.

The bounded read-only review on 2026-10-29 confirmed registration status `Ok`, Store
signature, family `OpenAI.Codex_2p2nqsd0c76g0` and publisher
`CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B`. Both bundled plugin manifests report
`26.1023.51421`; the unified plugin retains the `cua_repl` MCP server contract.

| Component | SHA256 | Review |
| --- | --- | --- |
| browser-service.mjs | `0c1cb5b13bbe6ae70cea751740e537885a12d53cd076c864cd9154ef6e86e3bb` | Unchanged from reviewed 6123 |
| extension-host.exe | `d1ac4ef76e3c1604d69708725d27e77eb845073a31c9f45e25ad84df114b0acc` | Valid OpenAI OpCo LLC Authenticode signature; native comparison below |
| installManifest.mjs | `bc31a6d7de43e96042fcce584bfd6bbb5be9a270b2e5034fdc957c1e909322a2` | Unchanged |
| browser-client.mjs | `40c6c39d09aac12feb20fdab28d219b02e42c76a59e3cc5d1a814a8cf3976da5` | Unchanged |

The 879,408-byte x64 extension host was compared with the retained, exact reviewed
`e3e1f3bd7400f1f2e2be8cb1c7dfcea50c05ebdb20b38efcf2813f5701c69286`
binary. `.text`, `.data`, `.pdata`, `.fptable` and `.reloc` are byte-identical.
Entry RVA 541116, image size 884736 and subsystem 3 are unchanged. Imports match
exactly (normalized import contract SHA256
`d12dd771b1b0b9570864e3c4f97157d9d9250172005db9998bee9fc279dd9068`);
neither binary exports functions. All 25 changed `.rdata` bytes are metadata:
16 CodeView GUID bytes and nine bytes inside the three debug-directory
`TimeDateStamp` fields (types 2, 12, 13). No other `.rdata` byte changed. No vendor
executable was run during review.

Original-host evidence is retained under `C:\p\openvmm-maintenance-20261026`:

- `desktop16306-native-contract-1793255789122.json`
- `codex6621-public-native-review-1793255885451.json`
- `codex6621-native-abi-delta-1793255946511.json`
- `codex6621-debug-metadata-delta-1793256008634.json`

The exact component set is admitted through Desktop's existing native public
asset worker. Its compiled source/hash pair changes together; the existing v4
migration receipt records current vendor/component hashes, helper hashes and
configuration digest. Publisher, canonical registration, private ownership,
configuration reconciliation and fail-closed byte checks remain required. Host
reconnect does not perform this recovery. No downgrade, permission grant or
broader version acceptance is part of this change.

This is static compatibility evidence. A successful new Desktop migration
receipt plus an actual native Notepad/input action are required before declaring
tool recovery complete.
