#!/bin/sh
# Install an admitted signed host DMG locally. No VM/bootstrap/remote-access operation.
set +x
set +a
set -eu
installer= manifest= source= expected= target= expectedDevice= expectedKey= verifyOnly=0; currentFactory=0; launch=0
while [ "$#" -gt 0 ]; do
 case "$1" in
  --current-factory) currentFactory=1; shift; continue;;
  --verify-installed) verifyOnly=1; shift; continue;;
  --launch) [ "$launch" = 0 ] || exit 2; launch=1; shift; continue;;
  --installer|--manifest|--source|--sha256|--target|--expected-device-id|--expected-public-key) option=$1; [ "$#" -ge 2 ] || exit 2; value=$2; shift 2;;
  *) echo 'Unknown shared host installer option' >&2; exit 2;;
 esac
 case "$option" in --installer) installer=$value;; --manifest) manifest=$value;; --source) source=$value;; --sha256) expected=$value;; --target) target=$value;; --expected-device-id) expectedDevice=$value;; --expected-public-key) expectedKey=$value;; esac
done
fail(){ echo "$1" >&2; exit 1; }
[ "$launch" = 0 ] || { [ "$verifyOnly" = 0 ] && [ "$currentFactory" = 0 ]; } || fail 'Launch requires an original managed installation, not verification or factory handoff'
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
flavor=customer-full; stem=Aglit.Customer
case "$(readkey kind)" in aglit-customer-installer) ;; aglit-managed-host-installer) flavor=managed-existing-vm; stem=Aglit.Managed; [ -n "$expectedDevice" ] && [ -n "$expectedKey" ] || fail 'Managed artifact requires exact original enrollment';; *) fail 'Unknown host installer flavor';; esac
 [ "$(readkey platform)" = mac ] && [ "$(readkey arch)" = arm64 ] && [ "$(readkey signed)" = true ] && [ "$(readkey notarized)" = true ] || fail 'Notarized shared customer installer required'
version=$(readkey version)
printf '%s' "$version" | /usr/bin/grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || fail 'Pinned version required'
[ "$(readkey sourceCommit)" = "$source" ] && [ "$(readkey sha256)" = "$expected" ] && [ "$(readkey fileName)" = "$stem-$version-mac-arm64.dmg" ] && [ "$(/usr/bin/basename "$installer")" = "$(readkey fileName)" ] || fail 'Installer identity mismatch'
[ "$(/usr/bin/stat -f %z "$installer")" = "$(readkey size)" ] || fail 'Installer size mismatch'
hash(){ /usr/bin/shasum -a 256 "$1" | /usr/bin/awk '{print $1}'; }
if [ "$verifyOnly" = 0 ]; then [ "$(hash "$installer")" = "$expected" ] || fail 'Installer checksum mismatch'; fi
[ -n "$target" ] || target="$HOME/Applications/Aglit AI.app"
case "$target" in "$HOME/Applications/Aglit AI.app"|'/Applications/Aglit AI.app') ;; *) fail 'Use an ordinary Applications installation target';; esac
parent=$(/usr/bin/dirname "$target")
[ ! -L "$parent" ] && [ ! -L "$target" ] || fail 'Application links are not installation targets'
[ -d "$parent" ] || /bin/mkdir -m 755 "$parent"
[ -w "$parent" ] || fail 'Existing installation permission required'
if [ "$currentFactory" = 1 ]; then [ -d "$target" ] && [ ! -L "$target" ] || fail 'Existing original factory installation required'; fi
# An update must not invoke the old app quit handler: that could stop a guest.
enrollment='/Library/Application Support/Aglit AI/managed/host-vm-enrollment.json'
enrollmentHash= vmConfig= vmHash= enrolledDevice=null enrolledKey=null
if [ -n "$expectedDevice$expectedKey" ]; then
 printf '%s' "$expectedDevice" | /usr/bin/grep -Eq '^[a-f0-9]{16}$' || fail 'Exact enrolled device required'
 printf '%s' "$expectedKey" | /usr/bin/grep -Eq '^[a-f0-9]{64}$' || fail 'Exact enrolled public identity required'
 [ -e "$enrollment" ] || fail 'Original enrolled host required before managed update'
fi
if [ "$currentFactory" = 1 ]; then [ "$flavor" = customer-full ] && [ ! -e "$enrollment" ] || fail 'Separate original factory customer required'; fi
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
 if /usr/bin/plutil -extract vmConfigCanonicalSha256 raw -o - "$enrollment" >/dev/null 2>&1; then
  canonicalPin=$(/usr/bin/plutil -extract vmConfigCanonicalSha256 raw -o - "$enrollment")
  printf '%s' "$canonicalPin" | /usr/bin/grep -Eq '^[a-f0-9]{64}$' || fail 'Original canonical VM pin invalid'
  canonicalFile=$(/usr/bin/mktemp -t aglit-original-vm-config)
  /usr/bin/plutil -convert xml1 -o "$canonicalFile" "$vmConfig" || { /bin/rm -f "$canonicalFile"; fail 'Original VM configuration invalid'; }
  canonicalHash=$(hash "$canonicalFile"); /bin/rm -f "$canonicalFile"
  [ "$canonicalHash" = "$canonicalPin" ] || fail 'Original VM changed; update stopped'
 else
  [ "$vmHash" = "$(/usr/bin/plutil -extract vmConfigSha256 raw -o - "$enrollment")" ] || fail 'Original VM changed; update stopped'
 fi
fi
[ "$launch" = 0 ] || [ -n "$enrollmentHash" ] || fail 'Original enrolled host required for launch'
stage=$(/usr/bin/mktemp -d "$parent/.aglit-host-install.XXXXXXXX")
/bin/chmod 700 "$stage"
mount="$stage/image"; /bin/mkdir -m 700 "$mount"
mounted=0; moved=0; installed=0
factoryProof= factoryHelper= factoryHelperHash= factoryEndpoint= factoryGuardian= factoryVm= factoryConfig= factoryNonce=
finish(){ status=$?; trap - EXIT HUP INT TERM; if [ "$mounted" = 1 ]; then /usr/bin/hdiutil detach "$mount" >/dev/null 2>&1 || :; fi; if [ "$status" -ne 0 ] && [ "$moved" = 1 ] && [ ! -e "$target" ]; then /bin/mv "$stage/previous.app" "$target" || :; fi; exit "$status"; }
trap finish EXIT HUP INT TERM
requirement='=anchor apple generic and identifier "ai.aglit.desktop" and certificate leaf[subject.OU] = "8DVJD3J343"'
admit(){
 app=$1
 [ -d "$app" ] && [ ! -L "$app" ] || fail 'Shared host application required'
 /usr/bin/codesign --verify --deep --strict --all-architectures -R "$requirement" "$app" >/dev/null 2>&1 || fail 'Apple publisher admission failed'
 /usr/sbin/spctl --assess --type execute --verbose=2 "$app" >"$stage/gatekeeper.txt" 2>&1 || fail 'Gatekeeper admission failed'
 /usr/bin/grep -F 'source=Notarized Developer ID' "$stage/gatekeeper.txt" >/dev/null || fail 'Notarized Developer ID required'
 entry="$app/Contents/Resources/customer-host-entry.json"
 case "$(/usr/bin/plutil -extract kind raw -o - "$entry")" in
  aglit-customer-controller-entry-v1) ;;
  aglit-customer-controller-entry-v2) [ "$flavor" != managed-existing-vm ] && [ "$(/usr/bin/plutil -extract setupSource raw -o - "$entry")" = official-vendor-image ] || fail 'Official vendor setup entry required' ;;
  *) fail 'Actual thin controller entry mismatch' ;;
 esac
 [ "$(/usr/bin/plutil -extract sourceCommit raw -o - "$entry")" = "$source" ] && [ "$(/usr/bin/plutil -extract version raw -o - "$entry")" = "$version" ] || fail 'Actual thin controller source mismatch'
 if [ "$flavor" = managed-existing-vm ]; then [ "$(/usr/bin/plutil -extract buildFlavor raw -o - "$entry")" = managed-existing-vm ] || fail 'Managed artifact entry flavor mismatch'; else ! /usr/bin/plutil -extract buildFlavor raw -o - "$entry" >/dev/null 2>&1 || fail 'Customer artifact entry flavor mismatch'; fi
 [ "$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist")" = "$version" ] || fail 'Installed bundle version mismatch'
}
factoryInspect(){
 [ -n "$factoryProof" ] || return 0
 [ -f "$factoryHelper" ] && [ ! -L "$factoryHelper" ] && [ "$(hash "$factoryHelper")" = "$factoryHelperHash" ] || fail 'Original fixed native inspector changed'
 /usr/bin/codesign --verify --strict -R '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"' "$factoryHelper" >/dev/null 2>&1 || fail 'Original native inspector publisher unavailable'
 printf '{"kind":"aglit-customer-tart-lifetime-inspect-v1","nonce":"%s","endpoint":"%s","guardianPid":"%s","vmId":"%s","configurationSha256":"%s"}\n' "$factoryNonce" "$factoryEndpoint" "$factoryGuardian" "$factoryVm" "$factoryConfig" | "$factoryHelper" --inspect-update-private > "$stage/factory-observed.json" || fail 'Original native VM remains unresolved; installation held'
 observed(){ /usr/bin/plutil -extract "$1" raw -o - "$stage/factory-observed.json"; }
 [ "$(observed kind)" = aglit-customer-tart-lifetime-preserved-v1 ] && [ "$(observed phase)" = held ] && [ "$(observed nonce)" = "$factoryNonce" ] && [ "$(observed guardianPid)" = "$factoryGuardian" ] && [ "$(observed tartPid)" = "$(ack preservation.tartPid)" ] && [ "$(observed uid)" = "$(/usr/bin/id -u)" ] && [ "$(observed sessionId)" = "$(ack preservation.sessionId)" ] && [ "$(observed vmId)" = "$factoryVm" ] && [ "$(observed configurationSha256)" = "$factoryConfig" ] && [ "$(observed sourceCommit)" = "$source" ] && [ "$(observed version)" = "$version" ] || fail 'Original native hold differs from the actual signed candidate'
 if [ "$factoryProof" = first ]; then factoryProof=$(hash "$stage/factory-observed.json"); else [ "$(hash "$stage/factory-observed.json")" = "$factoryProof" ] || fail 'Original native VM occurrence changed during installation'; fi
}
preserve(){ if [ -n "$enrollmentHash" ]; then [ "$(hash "$enrollment")" = "$enrollmentHash" ] && [ "$(CDPATH= cd -P "$aliasDirectory" && /bin/pwd -P)" = "$vmDirectory" ] && [ "$(hash "$vmConfig")" = "$vmHash" ] || fail 'Original enrollment/VM changed; review retained installation'; fi; factoryInspect; }
quiesce(){
 expectedExecutable="$target/Contents/MacOS/$(/usr/bin/plutil -extract CFBundleExecutable raw -o - "$target/Contents/Info.plist")"
 if ! /bin/ps -axo comm= | /usr/bin/grep -F "$target/Contents/MacOS/" >/dev/null; then [ "$currentFactory" = 0 ] || fail 'Running original factory owner required'; return; fi
 [ -n "$enrollmentHash" ] || [ "$currentFactory" = 1 ] || fail 'Running unadopted host must be closed before updating'
 /usr/bin/codesign --verify --deep --strict --all-architectures -R "$requirement" "$target" >/dev/null 2>&1 || fail 'Existing host publisher admission failed'
 oldSource=$(/usr/bin/plutil -extract sourceCommit raw -o - "$target/Contents/Resources/customer-host-entry.json")
 printf '%s' "$oldSource" | /usr/bin/grep -Eq '^[a-f0-9]{40}$' || fail 'Existing installed source required'
 descriptor="$HOME/Library/Application Support/Aglit Customer Host/managed-update-owner.json"
 descriptorParent=$(/usr/bin/dirname "$descriptor")
 [ -d "$descriptorParent" ] && [ ! -L "$descriptorParent" ] && [ "$(/usr/bin/stat -f %u "$descriptorParent")" = "$(/usr/bin/id -u)" ] && [ "$(/usr/bin/stat -f %Lp "$descriptorParent")" = 700 ] || fail 'Private live update owner unavailable'
 [ -f "$descriptor" ] && [ ! -L "$descriptor" ] && [ "$(/usr/bin/stat -f %u "$descriptor")" = "$(/usr/bin/id -u)" ] && [ "$(/usr/bin/stat -f %Lp "$descriptor")" = 600 ] && [ "$(/usr/bin/stat -f %l "$descriptor")" = 1 ] && [ "$(/usr/bin/stat -f %z "$descriptor")" -le 4096 ] || fail 'Private update owner required'
 descriptorHash=$(hash "$descriptor")
 ownerKeys=$(/usr/bin/plutil -convert xml1 -o - "$descriptor" 2>/dev/null | /usr/bin/awk '/<key>/{gsub(/.*<key>|<\/key>.*/,"");print}' | /usr/bin/sort | /usr/bin/tr '\n' ',')
 if [ "$currentFactory" = 1 ]; then expectedOwnerKeys='capability,endpoint,executable,installedSource,instanceId,kind,mode,owner,pid,uid,'; else expectedOwnerKeys='capability,endpoint,executable,installedSource,instanceId,kind,owner,pid,uid,'; fi
 [ "$ownerKeys" = "$expectedOwnerKeys" ] || fail 'Closed native update owner required'
 ownerKey(){ /usr/bin/plutil -extract "$1" raw -o - "$descriptor" 2>/dev/null; }
 [ "$(ownerKey kind)" = aglit-host-update-owner-v1 ] && [ "$(ownerKey installedSource)" = "$oldSource" ] && [ "$(ownerKey executable)" = "$expectedExecutable" ] && [ "$(ownerKey owner.uid)" = "$(/usr/bin/id -u)" ] || fail 'Original installed update owner required'
 if [ "$currentFactory" = 1 ]; then [ "$(ownerKey mode)" = factory-customer ] || fail 'Actual factory update owner required'; fi
 pid=$(ownerKey pid); unset aglit_update_capability; aglit_update_capability=$(ownerKey capability); instance=$(ownerKey instanceId); endpoint=$(ownerKey endpoint)
 printf '%s' "$pid" | /usr/bin/grep -Eq '^[1-9][0-9]{0,8}$' || fail 'Live native host process required'
 printf '%s' "$aglit_update_capability" | /usr/bin/grep -Eq '^[a-f0-9]{64}$' || fail 'Private update capability required'
 printf '%s' "$instance" | /usr/bin/grep -Eq '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' || fail 'Native host instance required'
 printf '%s' "$endpoint" | /usr/bin/grep -Eq '^/private/tmp/aglit-host-update-[A-Za-z0-9_-]{6,64}/owner\.sock$' || fail 'Fixed private native update endpoint required'
 endpointParent=$(/usr/bin/dirname "$endpoint")
 [ -S "$endpoint" ] && [ ! -L "$endpoint" ] && [ "$(/usr/bin/stat -f %u "$endpoint")" = "$(/usr/bin/id -u)" ] && [ "$(/usr/bin/stat -f %Lp "$endpoint")" = 600 ] && [ "$(/usr/bin/stat -f %u "$endpointParent")" = "$(/usr/bin/id -u)" ] && [ "$(/usr/bin/stat -f %Lp "$endpointParent")" = 700 ] && [ ! -L "$endpointParent" ] || fail 'Private native update socket required'
 processUid=$(/bin/ps -p "$pid" -o uid= | /usr/bin/tr -d ' ')
 processExecutable=$(/bin/ps -p "$pid" -o comm= | /usr/bin/sed 's/^ *//')
 processBirth=$(/bin/ps -p "$pid" -o lstart=)
 [ "$processUid" = "$(/usr/bin/id -u)" ] && [ "$processExecutable" = "$expectedExecutable" ] && [ -n "$processBirth" ] && [ "$(hash "$descriptor")" = "$descriptorHash" ] || fail 'Actual installed process binding changed'
 request=$(/usr/bin/uuidgen | /usr/bin/tr '[:upper:]' '[:lower:]')
 # printf is a shell builtin: the capability travels only through private stdin.
 if [ "$currentFactory" = 1 ]; then
  printf '{"action":"prepare-update","capability":"%s","installedSource":"%s","instanceId":"%s","requestId":"%s","nextSourceCommit":"%s","nextVersion":"%s"}\n' "$aglit_update_capability" "$oldSource" "$instance" "$request" "$source" "$version"
 else
  printf '{"action":"prepare-update","capability":"%s","installedSource":"%s","instanceId":"%s","requestId":"%s"}\n' "$aglit_update_capability" "$oldSource" "$instance" "$request"
 fi | /usr/bin/nc -w "$([ "$currentFactory" = 1 ] && printf 90 || printf 20)" -U "$endpoint" | /bin/dd bs=1 count=4097 2>/dev/null > "$stage/update-ack.json" || fail 'Native host did not prepare update'
 unset aglit_update_capability
 [ "$(/usr/bin/stat -f %z "$stage/update-ack.json")" -le 4096 ] || fail 'Bounded native acknowledgement required'
 ackKeys=$(/usr/bin/plutil -convert xml1 -o - "$stage/update-ack.json" 2>/dev/null | /usr/bin/awk '/<key>/{gsub(/.*<key>|<\/key>.*/,"");print}' | /usr/bin/sort | /usr/bin/tr '\n' ',')
 if [ "$currentFactory" = 1 ]; then expectedAckKeys='cloneDirectory,configurationSha256,endpoint,guardianPid,installedSource,instanceId,kind,kind,mode,nextSourceCommit,nextVersion,pid,preservation,requestId,sessionId,status,tartPid,vmId,'; else expectedAckKeys='installedSource,instanceId,kind,pid,requestId,status,'; fi
 [ "$ackKeys" = "$expectedAckKeys" ] || fail 'Closed native update acknowledgement required'
 ack(){ /usr/bin/plutil -extract "$1" raw -o - "$stage/update-ack.json" 2>/dev/null; }
 [ "$(ack kind)" = aglit-host-update-ack-v1 ] && [ "$(ack status)" = quiescent ] && [ "$(ack installedSource)" = "$oldSource" ] && [ "$(ack instanceId)" = "$instance" ] && [ "$(ack requestId)" = "$request" ] && [ "$(ack pid)" = "$pid" ] || fail 'Native quiescence was not acknowledged'
 if [ "$currentFactory" = 1 ]; then
  [ "$(ack mode)" = factory-customer ] && [ "$(ack preservation.kind)" = aglit-customer-tart-update-preservation-v1 ] && [ "$(ack preservation.nextSourceCommit)" = "$source" ] && [ "$(ack preservation.nextVersion)" = "$version" ] || fail 'Actual native update arm required'
  factoryGuardian=$(ack preservation.guardianPid); factoryVm=$(ack preservation.vmId); factoryConfig=$(ack preservation.configurationSha256); factoryEndpoint=$(ack preservation.endpoint)
  printf '%s' "$factoryGuardian" | /usr/bin/grep -Eq '^[1-9][0-9]{0,9}$' || fail 'Native guardian required'
  printf '%s' "$factoryVm" | /usr/bin/grep -Eq '^aglit-[a-f0-9-]{36}$' || fail 'Original factory VM required'
  printf '%s' "$factoryConfig" | /usr/bin/grep -Eq '^[a-f0-9]{64}$' || fail 'Original factory configuration required'
  printf '%s' "$factoryEndpoint" | /usr/bin/grep -Eq '^/private/tmp/aglit-tart-update-[A-Za-z0-9_-]+/owner\.sock$' || fail 'Fixed native preservation endpoint required'
  factoryHelper="$target/Contents/Resources/customer-tart-lifetime"
  factoryHelperHash=$(/usr/bin/plutil -extract lifetimeHelper.sha256 raw -o - "$target/Contents/Resources/customer-mac-factory.json")
  printf '%s' "$factoryHelperHash" | /usr/bin/grep -Eq '^[a-f0-9]{64}$' || fail 'Sealed original native helper required'
  factoryNonce=$(/usr/bin/openssl rand -hex 32);factoryProof=first
  factoryInspect
 fi
 remaining=20
 while [ "$remaining" -gt 0 ]; do
  now=$(/bin/ps -p "$pid" -o lstart= || :)
  if [ "$now" != "$processBirth" ]; then break; fi
  remaining=$((remaining-1)); /bin/sleep 1
 done
 [ "$remaining" -gt 0 ] || fail 'Original host process did not exit; update stopped'
 remaining=20
 while /bin/ps -axo comm= | /usr/bin/grep -F "$target/Contents/MacOS/" >/dev/null; do
  [ "$remaining" -gt 0 ] || fail 'Original host children did not exit; update stopped'
  remaining=$((remaining-1)); /bin/sleep 1
 done
 preserve
}

emit(){
 printf '{"kind":"aglit-shared-host-controller-install-v1","platform":"mac","checkedAt":%s,"sourceCommit":"%s","installerSha256":"%s","installedVersion":"%s","nativeSignatureAdmitted":"notarized-developer-id","hostEntryAdmitted":true,"enrollmentPreserved":true,"vmPreserved":true,"guestRuntimeModified":false,"desktopVerified":false,"modelAccountsVerified":false,"enrolledDeviceId":%s,"enrolledPublicKeyFingerprint":%s}\n' "$(($(/bin/date +%s)*1000))" "$source" "$expected" "$version" "$enrolledDevice" "$enrolledKey"
}
if [ "$verifyOnly" = 1 ]; then [ "$currentFactory" = 0 ] || fail 'Factory native preservation requires its live private handoff'; admit "$target"; preserve; emit; exit 0; fi
/usr/bin/hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount" "$installer" >/dev/null
mounted=1
candidate="$mount/Aglit AI.app"

admit "$candidate"
/usr/bin/ditto "$candidate" "$stage/candidate.app"
admit "$stage/candidate.app"
if [ -e "$target" ]; then quiesce; fi
[ "$(hash "$installer")" = "$expected" ] || fail 'Installer changed during preparation'
if [ -e "$target" ]; then
 [ -d "$target" ] || fail 'Existing non-controller app preserved'
 case "$(/usr/bin/plutil -extract kind raw -o - "$target/Contents/Resources/customer-host-entry.json")" in
  aglit-customer-controller-entry-v1) ;;
  aglit-customer-controller-entry-v2) [ "$flavor" != managed-existing-vm ] && [ "$(/usr/bin/plutil -extract setupSource raw -o - "$target/Contents/Resources/customer-host-entry.json")" = official-vendor-image ] || fail 'Existing non-controller app preserved' ;;
  *) fail 'Existing non-controller app preserved' ;;
 esac
 /bin/mv "$target" "$stage/previous.app"; moved=1
 if [ "$currentFactory" = 1 ]; then factoryHelper="$stage/previous.app/Contents/Resources/customer-tart-lifetime"; fi
fi
/bin/mv "$stage/candidate.app" "$target"; installed=1
admit "$target"
preserve
if [ "$launch" = 1 ]; then
 # The admitted app reopens its original private profile and reads its existing
 # release-channel preference. Do not override that selection or request a new instance.
 [ "$(/usr/bin/stat -f %u "$target")" = "$(/usr/bin/id -u)" ] && [ "$(/usr/bin/plutil -extract uid raw -o - "$enrollment")" = "$(/usr/bin/id -u)" ] || fail 'Original native launch owner required'
 /bin/ps -axww -o comm= > "$stage/launch-processes.txt" || fail 'Native launch process inventory unavailable'
 [ "$(/usr/bin/stat -f %z "$stage/launch-processes.txt")" -le 1048576 ] || fail 'Bounded native launch inventory required'
 if /usr/bin/grep -F "$target/Contents/" "$stage/launch-processes.txt" >/dev/null; then
  fail 'Installed host process already running; launch held'
 else [ "$?" = 1 ] || fail 'Native launch process inventory unreadable'; fi
 /usr/bin/open "$target" || fail 'Native Host launch request failed; installed app retained'
 preserve
fi
emit
