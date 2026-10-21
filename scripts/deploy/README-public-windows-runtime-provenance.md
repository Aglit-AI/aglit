# Windows runtime public-byte provenance

`public_windows_runtime_provenance.py` loads the hash-pinned, closed
`public-windows-runtime-provenance.json` packet. Its 214 exact physical member
records cover Node, cloudflared and a finite set of Python distribution leaves.
The Windows vendor adapter requires both the recorded full length and SHA-256.
It does not normalize PE signatures, admit a filename prefix or inherit the Mac
Node signature policy. Changed or unlisted bytes retain normal rejection.

The reviewed public sources are:

- [Node 22.18.0 Windows x64 archive](https://nodejs.org/dist/v22.18.0/node-v22.18.0-win-x64.zip),
  35,400,406 bytes, SHA-256
  `c95d8a7e1c99e669cc08c9f1176e068c1f50847c37908fcb8c35b62482366511`.
  Its digest matches the exact archive row in the official
  [SHASUMS256.txt](https://nodejs.org/dist/v22.18.0/SHASUMS256.txt).
  The recorded executable equals the entire official archive member.
- [cloudflared 2026.10.2 Windows amd64 executable](https://github.com/cloudflare/cloudflared/releases/download/2026.10.2/cloudflared-windows-amd64.exe),
  55,329,336 bytes, SHA-256
  `12c7c887f8aaab779aef1dfa9b60673530a5adb88ecc55dd6df8f56e0b70f199`.
  Direct public bytes and the official release asset digest agree. The proof
  never resolves the package installer's mutable `latest` selector.
- [Python standalone 3.12.8, build 20241205, Windows install-only stripped archive](https://github.com/astral-sh/python-build-standalone/releases/download/20241205/cpython-3.12.8%2B20241205-x86_64-pc-windows-msvc-install_only_stripped.tar.gz),
  21,157,986 bytes, SHA-256
  `d09c2c3a978c2c42fad3b4ff8563f1305e7f3a626f410f671b6732ac7ec5b817`.
  The official adjacent `.sha256` file and downloaded archive agree. All 212
  recorded leaves were independently compared with the corresponding full
  public archive members. This is a finite list, not a Python directory grant.

The independently verified Python list, sorted by physical `member`, serializes
the exact fields `member`, `sourceMember`, `bytes`, `sha256` with JSON sorted keys
and compact separators. Its 45,133 bytes have SHA-256
`cd889faa9811247651055dd401b4cb6b9facd59ebeaaca8a1627e9b59fcceae7`.
The loader also checks this join, source counts and collision-free paths.

The one added leaf is the exact `python/Lib/ensurepip/_bundled/`
`pip-24.3.1-py3-none-any.whl` from that same official archive: 1,822,182 bytes,
SHA-256 `3790624780082365f47549d032f3770eeb2b1e8bd1f7b2e02dace1afa361b4ed`.
Its complete bytes equal the measured Desktop ZIP resource. The strict archive
check correctly rejected this previously unlisted ZIP container. Only its exact
Windows resource path and whole-file tuple gain public proof; changed, repacked,
renamed or other unlisted archives retain their existing rejection.

The native Windows inspector retains the new helper and packet as admitted
tooling source. The ordinary package inventory, paths, ASAR integrity, budgets,
remaining private-data checks and independent publisher inspection remain active.
These source changes do not qualify an archive or produce a release receipt.
The measured 5.0.13201 archive still contains local RobotJS/GL build paths and
requires normal source/package correction and a fresh build.

## Adjacent authored copies and component proofs

The same Windows inspection change adds only these measured source-copy routes:

- `runtime-supervisor.js` gets the existing eight schema/support literal roles.
- `runtime-generation-supervisor.js` gets those eight roles, the existing public
  TikTok link role and complete selected-release API route literal proofs.
- The SDK's exact `dist/schema/api.openapi.yaml` copy gets the two existing
  sender/recipient schema example roles. Its four other source-bound files use
  the [finite SDK occurrence helper](README-public-sdk-source-provenance.md).
- The Windows MCP bundle gets the existing lock-pinned Undici attribution role.

Each route uses the full Windows physical member name. These additions grant no
Mac, rootless, nested, arbitrary Electron module or other role eligibility. They
reuse the existing source/context/category joins and mask only proved intervals.
The remaining bytes still pass through every raw, unescaped and UTF-16 privacy
view. The [NAudio component helper](README-public-dotnet-component-provenance.md)
similarly returns only six structured vendor CodeView spans, after proving the
selected-release project dependency and the actual embedded components.

The authenticated source envelope carries the four SDK source blobs and the
audio project blob from the artifact's source commit, alongside the existing
lock, builder patch and schema inputs. Native local inspection obtains those
same Git blobs. The credential-free inspector receives no tooling-source
substitution, and the Windows guardian retains the helper and packet sources.

The preexisting `legacy-release-api-path-check` rule and its required selected
auto-updater source path stay as exact backward compatibility for frozen releases
that still contain its complete authored snippet. Its context, category, finding
hash and mask are unchanged. Current source without that snippet gets no proof
from the retained row. Removing the corresponding application behavior does not
relabel already built artifacts.
