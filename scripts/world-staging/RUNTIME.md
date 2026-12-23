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
cp "$SOURCE/bridge.mjs" .
bash "$SOURCE/pack.sh"
```

Install the LaunchAgent described in README using absolute Node and runtime
paths. Use launchctl bootstrap gui/$(id -u) with its plist. Check /health
before enabling the internal route. On this deployment only, the Serve
command was tailscale serve --bg --https=8443 http://127.0.0.1:58182.
To withdraw that one mapping use tailscale serve --https=8443 off.
Do not reset other mappings.

For a controlled exercise during a maintenance window use launchctl kill
SIGUSR2 on gui/$(id -u)/ai.aglit.world-staging to kill the supervised game.
Use launchctl kickstart -k on that same label to replace the guest.
Compare events and GET /health before and after. The serial control record
is generated on the host only. TCP payloads are base64 framed. The host
accepts replies only for existing stream IDs and never opens a connection
at the guest's request. There is no guest-controlled destination.
