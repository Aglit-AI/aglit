# Public NAudio component provenance

`public_dotnet_component_provenance.py` proves six public RSDS profile spans
inside the Windows audio capture helper. It does not admit the authored helper
as a public vendor executable. Every other byte still needs normal privacy
inspection and every existing archive, native-file and release check remains.

The only eligible member is
`resources/app.asar.unpacked/dist-electron/desktop-app/native/WindowsAudioCaptureHelper.exe`
on platform `win`. `applies(name, platform)` performs that exact match, which
`proved_ranges` repeats internally. Mac paths, nested prefixes, alternate names
and other executables have no eligibility.

## Caller contract

```python
proved_ranges(name, held_stream, length, source_commit, source_project_blobs, platform)
```

The caller must first admit the immutable release source and held candidate
through its existing Git/source-envelope and native custody boundaries.
`source_project_blobs` is a closed dictionary whose sole key is the exported
`SOURCE_PATHS[0]`:

`packages/desktop-app/native/windows-audio-capture-helper/WindowsAudioCaptureHelper.csproj`

Its value is the actual source-commit blob as `bytes`, never a tooling-root or
installed-project fallback. The helper requires a canonical 40-character source
commit and the current closed project shape: Microsoft.NET.Sdk, self-contained
net8.0/win-x64 single-file output named WindowsAudioCaptureHelper, and exactly
one unconditional NAudio 2.2.1 package reference. Imports, conditional or duplicate
properties, unknown project elements and package substitutions fail closed.

On success, the result is six sorted, nonoverlapping `(begin, end)` pairs in the
original held file, each exactly 15 bytes. Only these ranges may be masked for
privacy inspection. The stream cursor is restored on success and failure.
Unavailable or changed proof raises `ProofUnavailable` with the fixed message
`public-dotnet-component-proof-unavailable`; it contains no candidate paths or
private context. The helper starts no process, performs no network access,
extracts no files and creates no release receipt.

## Proof sequence

1. Validate the closed source and the JSON packet's exact reviewed byte hash
   before parsing the packet or consuming candidate content. The packet owns
   exactly six NAudio component names, the 2.2.1 NuGet
   archive and member pins, CodeView record pins and measured profile-span pins.
2. Parse the outer x64 PE and find the unique actual AppHost bundle marker inside
   a readable, file-backed native section. Follow its header pointer; do not
   locate DLLs by arbitrary substring search.
3. Parse the complete .NET bundle version 6.0 manifest with bounded counts, names,
   sizes and offsets. Require canonical unique Windows paths, uncompressed files,
   nonoverlapping payloads after the native image, and an exact end of file after
   the manifest. Compressed bundles and certificate/other overlays are outside
   this measured contract and fail closed.
4. Join the manifest's actual deps.json location to the header and require its
   six NAudio 2.2.1 library/runtime assets to match the packet's source members.
   NuGet's deps.json content hash is not treated as the downloaded ZIP hash.
5. Read each actual manifest-mapped DLL and verify its full length and SHA256
   against the reviewed published NuGet member. Parse that DLL's PE debug
   directory and require the exact unique CodeView RSDS record, matching RVA/raw
   pointer, complete NUL-terminated PDB path, full path hash and profile hash.
6. Return only the six measured profile spans. Known DLL copies outside the
   manifest, private bytes elsewhere in the authored executable, and changed
   components confer no additional public ranges.

The parser follows the versioned primary implementation in
[Manifest.cs](https://github.com/dotnet/runtime/blob/v8.0.0/src/installer/managed/Microsoft.NET.HostModel/Bundle/Manifest.cs),
[FileEntry.cs](https://github.com/dotnet/runtime/blob/v8.0.0/src/installer/managed/Microsoft.NET.HostModel/Bundle/FileEntry.cs)
and [HostWriter.cs](https://github.com/dotnet/runtime/blob/v8.0.0/src/installer/managed/Microsoft.NET.HostModel/AppHost/HostWriter.cs).

## Reviewed upstream pins

The adjacent `public-dotnet-component-provenance-windows.json` contains the
complete archive and member pins. These were obtained from the six exact primary
NuGet 2.2.1 packages, using the package's lowercase ID in the fixed URL pattern
`https://api.nuget.org/v3-flatcontainer/<id>/2.2.1/<id>.2.2.1.nupkg`.
The complete official archive bytes and DLL bytes were independently hashed;
every measured embedded component was then compared byte for byte to its exact
published member. This is reviewed source policy, not an artifact-derived hash
allowlist or a directory exemption. A version, component, path or hash change
requires a new upstream comparison and policy review.

| Component | Exact published member | Bytes |
| --- | --- | ---: |
| NAudio.dll | lib/net6.0/NAudio.dll | 7,680 |
| NAudio.Asio.dll | lib/netstandard2.0/NAudio.Asio.dll | 34,304 |
| NAudio.Core.dll | lib/netstandard2.0/NAudio.Core.dll | 187,904 |
| NAudio.Midi.dll | lib/netstandard2.0/NAudio.Midi.dll | 46,592 |
| NAudio.Wasapi.dll | lib/netstandard2.0/NAudio.Wasapi.dll | 179,200 |
| NAudio.WinMM.dll | lib/netstandard2.0/NAudio.WinMM.dll | 57,344 |

The retained Windows 5.0.13201 package at source
`309c5cd87c3036395233ee7c1c62bad7106b3c47` contained a 68,039,196-byte helper
with SHA256 `d2cb1501bbafa520afa87b07c529777cdb2be9cd21d05a9d96d2649c2d8ef14f`.
Its closed manifest had 177 entries. The six full official DLL comparisons and
PE debug-directory joins prove only the 90 returned bytes. They do not establish
installer behavior, execution, signing, complete package privacy or release
qualification. The authored executable is deliberately not pinned as public.
