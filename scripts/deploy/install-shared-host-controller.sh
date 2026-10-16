#!/bin/sh
# Install the ordinary customer DMG locally. No VM/bootstrap/remote-access operation.
set -eu
installer= manifest= source= expected= target= expectedDevice= expectedKey= verifyOnly=0
while [ "$#" -gt 0 ]; do
 case "$1" in
  --verify-installed) verifyOnly=1; shift; continue;;
  --installer|--manifest|--source|--sha256|--target|--expected-device-id|--expected-public-key) option=$1; [ "$#" -ge 2 ] || exit 2; value=$2; shift 2;;
  *) echo 'Unknown shared host installer option' >&2; exit 2;;
 esac
 case "$option" in --installer) installer=$value;; --manifest) manifest=$value;; --source) source=$value;; --sha256) expected=$value;; --target) target=$value;; --expected-device-id) expectedDevice=$value;; --expected-public-key) expectedKey=$value;; esac
done
fail(){ echo "$1" >&2; exit 1; }
[ "$(/usr/bin/uname -s)" = Darwin ] && [ "$(/usr/bin/uname -m)" = arm64 ] || fail 'Apple silicon Mac required'
printf '%s' "$source" | /usr/bin/grep -Eq '^[a-f0-9]{40}$' || fail 'Exact source required'
printf '%s' "$expected" | /usr/bin/grep -Eq '^[a-f0-9]{64}$' || fail 'Exact installer hash required'
[ -n "$installer" ] && [ -n "$manifest" ] || fail 'Installer and manifest required'
case "$installer:$manifest" in *'
'*) fail 'Canonical paths required';; esac
case "$installer" in /*) ;; *) fail 'Absolute installer required';; esac
case "$manifest" in /*) ;; *) fail 'Absolute manifest required';; esac
[ -f "$installer" ] && [ ! -L "$installer" ] && [ -f "$manifest" ] && [ ! -L "$manifest" ] || fail 'Regular installer inputs required'
[ "$(/usr/bin/stat -f %l "$installer")" = 1 ] && [ "$(/usr/bin/stat -f %l "$manifest")" = 1 ] || fail 'Single-link inputs required'
[ "$(/usr/bin/stat -f %z "$manifest")" -le 16384 ] || fail 'Bounded manifest required'
keys=$(/usr/bin/plutil -convert xml1 -o - "$manifest" | /usr/bin/awk '/<key>/{gsub(/.*<key>|<\/key>.*/,"");print}' | /usr/bin/sort | /usr/bin/tr '\n' ',')
[ "$keys" = 'arch,fileName,kind,notarized,platform,sha256,signed,size,sourceCommit,version,' ] || fail 'Closed customer installer manifest required'
readkey(){ /usr/bin/plutil -extract "$1" raw -o - "$manifest"; }
[ "$(readkey kind)" = aglit-customer-installer ] && [ "$(readkey platform)" = mac ] && [ "$(readkey arch)" = arm64 ] && [ "$(readkey signed)" = true ] && [ "$(readkey notarized)" = true ] || fail 'Notarized shared customer installer required'
version=$(readkey version)
printf '%s' "$version" | /usr/bin/grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || fail 'Pinned version required'
[ "$(readkey sourceCommit)" = "$source" ] && [ "$(readkey sha256)" = "$expected" ] && [ "$(readkey fileName)" = "Aglit.Customer-$version-mac-arm64.dmg" ] && [ "$(/usr/bin/basename "$installer")" = "$(readkey fileName)" ] || fail 'Installer identity mismatch'
[ "$(/usr/bin/stat -f %z "$installer")" = "$(readkey size)" ] || fail 'Installer size mismatch'
hash(){ /usr/bin/shasum -a 256 "$1" | /usr/bin/awk '{print $1}'; }
if [ "$verifyOnly" = 0 ]; then [ "$(hash "$installer")" = "$expected" ] || fail 'Installer checksum mismatch'; fi
[ -n "$target" ] || target="$HOME/Applications/Aglit AI.app"
case "$target" in "$HOME/Applications/Aglit AI.app"|'/Applications/Aglit AI.app') ;; *) fail 'Use an ordinary Applications installation target';; esac
parent=$(/usr/bin/dirname "$target")
[ ! -L "$parent" ] && [ ! -L "$target" ] || fail 'Application links are not installation targets'
[ -d "$parent" ] || /bin/mkdir -m 755 "$parent"
[ -w "$parent" ] || fail 'Existing installation permission required'
# An update must not invoke the old app quit handler: that could stop a guest.
if [ "$verifyOnly" = 0 ] && /bin/ps -axo comm= | /usr/bin/grep -F "$target/Contents/MacOS/" >/dev/null; then fail 'Close the host controller before updating; active app and VM preserved'; fi
enrollment='/Library/Application Support/Aglit AI/managed/host-vm-enrollment.json'
enrollmentHash= vmConfig= vmHash= enrolledDevice=null enrolledKey=null
if [ -n "$expectedDevice$expectedKey" ]; then
 printf '%s' "$expectedDevice" | /usr/bin/grep -Eq '^[a-f0-9]{16}$' || fail 'Exact enrolled device required'
 printf '%s' "$expectedKey" | /usr/bin/grep -Eq '^[a-f0-9]{64}$' || fail 'Exact enrolled public identity required'
 [ -e "$enrollment" ] || fail 'Original enrolled host required before managed update'
fi
if [ -e "$enrollment" ]; then
 [ -f "$enrollment" ] && [ ! -L "$enrollment" ] || fail 'Original enrollment required'
 [ "$(/usr/bin/stat -f %u "$enrollment")" = 0 ] || fail 'Administrator-owned enrollment required'
 mode=$(/usr/bin/stat -f %Lp "$enrollment"); [ "$((0$mode & 022))" = 0 ] || fail 'Protected enrollment required'
 [ "$(/usr/bin/plutil -extract kind raw -o - "$enrollment")" = aglit-managed-mac-host-enrollment-v1 ] || fail 'Original managed enrollment required'
 actualHost=$(/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice | /usr/bin/awk -F '"' '/IOPlatformUUID/{print $(NF-1)}')
 [ "$(/usr/bin/plutil -extract physicalHostUuid raw -o - "$enrollment" | /usr/bin/tr '[:lower:]' '[:upper:]')" = "$(printf '%s' "$actualHost" | /usr/bin/tr '[:lower:]' '[:upper:]')" ] || fail 'Original physical host required'
 device=$(/usr/bin/plutil -extract deviceId raw -o - "$enrollment")
 printf '%s' "$device" | /usr/bin/grep -Eq '^[a-f0-9]{16}$' || fail 'Original registered device required'
 publicKey=$(/usr/bin/plutil -extract devicePublicKey raw -o - "$enrollment")
 keyHash=$(printf '%s' "$publicKey" | /usr/bin/openssl pkey -pubin -outform DER 2>/dev/null | /usr/bin/shasum -a 256 | /usr/bin/awk '{print $1}')
 [ "$keyHash" != e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 ] || fail 'Enrolled public key required'
 if [ -n "$expectedDevice" ]; then [ "$device" = "$expectedDevice" ] && [ "$keyHash" = "$expectedKey" ] || fail 'Original registered enrollment differs'; fi
 enrolledDevice=\"$device\"; enrolledKey=\"$keyHash\"
 enrollmentHash=$(hash "$enrollment")
 [ "$(/usr/bin/plutil -extract uid raw -o - "$enrollment")" = "$(/usr/bin/id -u)" ] || fail 'Original enrolled host user required'
 vmId=$(/usr/bin/plutil -extract options.vmId raw -o - "$enrollment")
 printf '%s' "$vmId" | /usr/bin/grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' || fail 'Original VM name required'
 vmDirectory=$(/usr/bin/plutil -extract vmDirectory raw -o - "$enrollment")
 case "$vmDirectory" in /*) ;; *) fail 'Pinned canonical VM directory required';; esac
 aliasDirectory="$HOME/.tart/vms/$vmId"
 actualDirectory=$(CDPATH= cd -P "$aliasDirectory" && /bin/pwd -P)
 [ "$actualDirectory" = "$vmDirectory" ] || fail 'Original Tart alias target changed'
 vmConfig="$vmDirectory/config.json"
 [ -f "$vmConfig" ] && [ ! -L "$vmConfig" ] || fail 'Original VM configuration unavailable'
 vmHash=$(hash "$vmConfig")
 [ "$vmHash" = "$(/usr/bin/plutil -extract vmConfigSha256 raw -o - "$enrollment")" ] || fail 'Original VM changed; update stopped'
fi
stage=$(/usr/bin/mktemp -d "$parent/.aglit-host-install.XXXXXXXX")
/bin/chmod 700 "$stage"
mount="$stage/image"; /bin/mkdir -m 700 "$mount"
mounted=0; moved=0; installed=0
finish(){ status=$?; trap - EXIT HUP INT TERM; if [ "$mounted" = 1 ]; then /usr/bin/hdiutil detach "$mount" >/dev/null 2>&1 || :; fi; if [ "$status" -ne 0 ] && [ "$moved" = 1 ] && [ ! -e "$target" ]; then /bin/mv "$stage/previous.app" "$target" || :; fi; exit "$status"; }
trap finish EXIT HUP INT TERM
admit(){
 app=$1
 [ -d "$app" ] && [ ! -L "$app" ] || fail 'Shared host application required'
 /usr/bin/codesign --verify --deep --strict --all-architectures -R "$requirement" "$app" >/dev/null 2>&1 || fail 'Apple publisher admission failed'
 /usr/sbin/spctl --assess --type execute --verbose=2 "$app" >"$stage/gatekeeper.txt" 2>&1 || fail 'Gatekeeper admission failed'
 /usr/bin/grep -F 'source=Notarized Developer ID' "$stage/gatekeeper.txt" >/dev/null || fail 'Notarized Developer ID required'
 entry="$app/Contents/Resources/customer-host-entry.json"
 [ "$(/usr/bin/plutil -extract kind raw -o - "$entry")" = aglit-customer-controller-entry-v1 ] && [ "$(/usr/bin/plutil -extract sourceCommit raw -o - "$entry")" = "$source" ] && [ "$(/usr/bin/plutil -extract version raw -o - "$entry")" = "$version" ] || fail 'Actual thin controller source mismatch'
 [ "$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" = "$version" ] || fail 'Installed bundle version mismatch'
}
preserve(){ if [ -n "$enrollmentHash" ]; then [ "$(hash "$enrollment")" = "$enrollmentHash" ] && [ "$(CDPATH= cd -P "$aliasDirectory" && /bin/pwd -P)" = "$vmDirectory" ] && [ "$(hash "$vmConfig")" = "$vmHash" ] || fail 'Original enrollment/VM changed; review retained installation'; fi; }
emit(){
 printf '{"kind":"aglit-shared-host-controller-install-v1","platform":"mac","checkedAt":%s,"sourceCommit":"%s","installerSha256":"%s","installedVersion":"%s","nativeSignatureAdmitted":"notarized-developer-id","hostEntryAdmitted":true,"enrollmentPreserved":true,"vmPreserved":true,"guestRuntimeModified":false,"desktopVerified":false,"modelAccountsVerified":false,"enrolledDeviceId":%s,"enrolledPublicKeyFingerprint":%s}\n' "$(($(/bin/date +%s)*1000))" "$source" "$expected" "$version" "$enrolledDevice" "$enrolledKey"
}
if [ "$verifyOnly" = 1 ]; then admit "$target"; preserve; emit; exit 0; fi
/usr/bin/hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount" "$installer" >/dev/null
mounted=1
candidate="$mount/Aglit AI.app"
requirement='anchor apple generic and identifier "ai.aglit.desktop" and certificate leaf[subject.OU] = "8DVJD3J343"'

admit "$candidate"
/usr/bin/ditto "$candidate" "$stage/candidate.app"
admit "$stage/candidate.app"
[ "$(hash "$installer")" = "$expected" ] || fail 'Installer changed during preparation'
if [ -e "$target" ]; then
 [ -d "$target" ] && [ "$(/usr/bin/plutil -extract kind raw -o - "$target/Contents/Resources/customer-host-entry.json")" = aglit-customer-controller-entry-v1 ] || fail 'Existing non-controller app preserved'
 /bin/mv "$target" "$stage/previous.app"; moved=1
fi
/bin/mv "$stage/candidate.app" "$target"; installed=1
admit "$target"
preserve
emit
