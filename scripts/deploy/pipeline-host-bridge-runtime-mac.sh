#!/bin/sh
# Read-only bootstrap for the installed signed host's existing Node mode.
# Never open the GUI, flip a fuse, install Node, or create a probe file.
set -eu
fail(){ echo 'Signed installed host Node-mode runtime unavailable; no GUI fallback' >&2; exit 1; }
[ "$#" = 2 ] || fail
source=$1
probe=$2
printf '%s' "$source" | /usr/bin/grep -Eq '^[a-f0-9]{40}$' || fail
printf '%s' "$probe" | /usr/bin/grep -Eq '^[A-Za-z0-9+/]+={0,2}$' || fail
[ "$(/usr/bin/uname -s)" = Darwin ] && [ "$(/usr/bin/uname -m)" = arm64 ] || fail
app= count=0
for candidate in "$HOME/Applications/Aglit AI.app" '/Applications/Aglit AI.app'; do
 entry="$candidate/Contents/Resources/customer-host-entry.json"
 [ -f "$entry" ] || continue
 [ ! -L "$candidate" ] && [ ! -L "$entry" ] || fail
 canonical=$(CDPATH= cd -P "$candidate" && /bin/pwd -P) || fail
 [ "$canonical" = "$candidate" ] || fail
 [ "$(/usr/bin/stat -f %l "$entry")" = 1 ] || fail
 [ "$(/usr/bin/stat -f %z "$entry")" -le 16384 ] || fail
 kind=$(/usr/bin/plutil -extract kind raw -o - "$entry") || fail
 actual=$(/usr/bin/plutil -extract sourceCommit raw -o - "$entry") || fail
 [ "$kind" = aglit-customer-controller-entry-v1 ] && [ "$actual" = "$source" ] || continue
 app=$candidate
 count=$((count+1))
done
[ "$count" = 1 ] || fail
executable="$app/Contents/MacOS/Aglit AI"
framework="$app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework"
[ -f "$executable" ] && [ ! -L "$executable" ] && [ -f "$framework" ] && [ ! -L "$framework" ] || fail
[ "$(CDPATH= cd -P "$(/usr/bin/dirname "$framework")" && /bin/pwd -P)" = "$(/usr/bin/dirname "$framework")" ] || fail
requirement='=anchor apple generic and identifier "ai.aglit.desktop" and certificate leaf[subject.OU] = "8DVJD3J343"'
/usr/bin/codesign --verify --strict --deep --all-architectures -R "$requirement" "$app" >/dev/null 2>&1 || fail
assessment=$(/usr/sbin/spctl --assess --type execute --verbose=2 "$app" 2>&1) || fail
printf '%s\n' "$assessment" | /usr/bin/grep -Fxq 'source=Notarized Developer ID' || fail
# Thin little-endian Mach-O64 with CPU_TYPE_ARM64, using only system tools.
# /usr/bin/lipo is a developer-tools launcher on hosts without Command Line Tools.
[ "$(/usr/bin/od -An -tx1 -N8 "$framework" | /usr/bin/tr -d ' \n')" = cffaedfe0c000001 ] || fail
size=$(/usr/bin/stat -f %z "$framework") || fail
[ "$size" -gt 34 ] && [ "$size" -le 536870912 ] || fail
# Electron's documented V1 wire: 32-byte sentinel, version, length, states.
# RunAsNode is index 0; enabled is ASCII '1' (49). This only reads the wire.
sentinel=dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX
offsets=$(LC_ALL=C /usr/bin/grep -aob "$sentinel" "$framework") || fail
[ "$(printf '%s\n' "$offsets" | /usr/bin/wc -l | /usr/bin/tr -d ' ')" = 1 ] || fail
offset=${offsets%%:*}
case "$offset" in ''|*[!0-9]*) fail;; esac
header=$(/usr/bin/od -An -tu1 -j "$((offset+32))" -N3 "$framework") || fail
set -- $header
[ "$#" = 3 ] && [ "$1" = 1 ] && [ "$2" -ge 1 ] && [ "$2" -le 255 ] && [ "$3" = 49 ] || fail
[ "$((offset+34+$2))" -le "$size" ] || fail
# Recheck signature/source after the read-only fuse inspection. Node mode avoids
# the Electron main entry entirely, including single-instance and VM startup.
/usr/bin/codesign --verify --strict --deep --all-architectures -R "$requirement" "$app" >/dev/null 2>&1 || fail
[ "$(/usr/bin/plutil -extract sourceCommit raw -o - "$app/Contents/Resources/customer-host-entry.json")" = "$source" ] || fail
exec /usr/bin/env -i HOME="$HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin LANG=en_US.UTF-8 LC_ALL=C ELECTRON_RUN_AS_NODE=1 "$executable" -e "eval(Buffer.from('$probe','base64').toString())"
