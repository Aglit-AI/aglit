# Windows NSIS outer-plugin provenance

The Windows release inspector admits one exact public plugin only while examining
the extracted NSIS outer installer: `$PLUGINSDIR/StdUtils.dll`. Its complete
102,400 bytes must have SHA256
`b72e9013a6204e9f01076dc38dabbf30870d44dfc66962adbf73619d4331601e`.
The generic ZIP/ASAR entry path has no corresponding exception.

The frozen packet records the independently compared public inputs:

- The selected release's `pnpm-lock.yaml` pins `app-builder-lib` 26.15.3 by SHA512
  SRI. The official npm archive is 1,310,397 bytes, SHA256
  `6dac5ca3c9b5d4437889fd70575254e7bee6ad13b91c89a7f7874e9ccdd08308`.
  Its `out/toolsets/windows.js` selects NSIS resources 3.4.1; its
  `out/targets/nsis/NsisTarget.js` defaults to Unicode and selects the
  `plugins/x86-unicode` directory. The selected release's uninstaller patch does
  not change those selections.
- The [official NSIS resources release](https://github.com/electron-userland/electron-builder-binaries/releases/tag/nsis-resources-3.4.1)
  supplies `nsis-resources-3.4.1.7z`, 730,800 bytes, SHA256
  `593a9a92ef958321293ac6a2ee61e64bf1bd543142a5bd6b3d310709cc924103`.
  Its `plugins/x86-unicode/StdUtils.dll` is byte-for-byte identical to the
  measured installer member. The ANSI sibling is different and is not admitted.

The module checks the packet's literal SHA256 before parsing and requires the
actual selected-source lock's exact dependency SRI. It performs no downloads or
payload execution. Native source custody includes both the module and packet.
The scan hashes and counts the original complete retained occurrence. A changed
byte, length, role, platform or source dependency fails this proof; there is no
PE normalization, filename-only admission or domain/address whitelist.

The observed email finding was inside the public plugin's UTF16 version-resource
copyright field. Whole-file public equality proves its origin across every
privacy view. Every other installer member and all unrelated bytes retain their
normal checks. Authenticode, installer/ZIP payload equality, source binding,
elicitation and release receipts are unchanged. A bounded plugin check does not
qualify the complete installer or release.
