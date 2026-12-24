# Rebuild on an Apple silicon Mac

Use an empty private runtime directory. Maintain a reviewed local cache of
the pinned artifacts. The original kernel.efi is Alpine aarch64 netboot
vmlinuz-virt 7.3.9-0-virt from dl-cdn.alpinelinux.org/alpine/latest-stable/
releases/aarch64/netboot/. That alias moves. Fail closed if hashes differ.
The APKs come from the same site's alpine/v3.22/main/aarch64/ using the
literal encoded filenames in runtime.sha256. Use only those APKs. Validate
upstream signatures separately before promoting any new manifest.

```sh
set -eu
shasum -a 256 -c "$SOURCE/runtime.sha256"
python3 -c 'import struct,zlib; b=open("kernel.efi","rb").read(); i,n=struct.unpack_from("<II",b,8); k=zlib.decompress(b[i:i+n],31); assert k[56:60]==b"ARM\x64"; open("kernel","wb").write(k)'
swiftc "$SOURCE/Boot.swift" -o boot
echo '<plist version="1.0"><dict><key>com.apple.security.virtualization</key><true/></dict></plist>' > vz.plist
codesign -s - --entitlements vz.plist boot

```

These are legacy artifact build notes. For new installations compile
secure/Boot.swift instead and follow secure/OPERATIONS.md. Do not replace
the active private bridge or change Serve as part of a build.
