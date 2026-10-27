#!/bin/bash
# Physical-host power setup after Tailscale enrollment and verified SSH access.
set -euo pipefail

check_only=0
case "${1:-}" in
  '') ;;
  --check) check_only=1; shift ;;
  *) echo "Usage: $0 [--check]" >&2; exit 2 ;;
esac
[[ $# -eq 0 ]] || { echo "Unexpected host bootstrap arguments" >&2; exit 2; }
[[ $(uname -s) == Darwin ]] || { echo "A physical macOS host is required" >&2; exit 1; }
case "$(/usr/sbin/sysctl -n hw.model)" in
  VirtualMac*) echo "Run host power setup on the physical Mac, outside Tart" >&2; exit 1 ;;
esac
if [[ $check_only -eq 0 && $EUID -ne 0 ]]; then
  exec /usr/bin/sudo /bin/bash "$0"
fi

label=ai.aglit.managed-host.keep-awake
plist=/Library/LaunchDaemons/$label.plist
wake_label=ai.aglit.managed-host.wake-recovery
wake_plist=/Library/LaunchDaemons/$wake_label.plist
wake_helper=/Library/PrivilegedHelperTools/$wake_label.sh
temporary=$(/usr/bin/mktemp -d /private/tmp/aglit-managed-host-power.XXXXXXXX)
trap '/bin/rm -f "$temporary/expected.plist" "$temporary/expected.json" "$temporary/current.json" "$temporary/wake.plist" "$temporary/wake.sh"; /bin/rmdir "$temporary"' EXIT
cat > "$temporary/expected.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>ai.aglit.managed-host.keep-awake</string>
  <key>ProgramArguments</key><array><string>/usr/bin/caffeinate</string><string>-ims</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Background</string>
</dict></plist>
PLIST
cat > "$temporary/wake.sh" <<'WAKE'
#!/bin/bash
set -euo pipefail
# Reassert the provisioned policy at system boot, before a GUI login.
/usr/bin/pmset -a disablesleep 1
owner=ai.aglit.managed-host.wake-recovery
now=$(/bin/date +%s)
boundary=$((now / 1800 * 1800))
scheduled=$(/usr/bin/pmset -g sched)
# Stable half-hour boundaries deduplicate consecutive runs. Add only our events;
# preserve other owners' one-shot events and the global repeating schedule.
for offset in 1800 3600 7200; do
  epoch=$((boundary + offset))
  display=$(/bin/date -r "$epoch" '+%m/%d/%Y %H:%M:%S')
  if ! /usr/bin/grep -Fq "wakeorpoweron at $display by '$owner'" <<< "$scheduled"; then
    date=$(/bin/date -r "$epoch" '+%m/%d/%y %H:%M:%S')
    /usr/bin/pmset schedule wakeorpoweron "$date" "$owner"
  fi
done
WAKE
cat > "$temporary/wake.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>ai.aglit.managed-host.wake-recovery</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>/Library/PrivilegedHelperTools/ai.aglit.managed-host.wake-recovery.sh</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>900</integer>
  <key>ProcessType</key><string>Background</string>
</dict></plist>
PLIST
/usr/bin/plutil -lint "$temporary/expected.plist" >/dev/null
/usr/bin/plutil -lint "$temporary/wake.plist" >/dev/null
/bin/bash -n "$temporary/wake.sh"
canonical_plist() {
  /usr/bin/plutil -convert json -o - "$1" |
    /usr/bin/perl -MJSON::PP -0777 -e 'print JSON::PP->new->canonical->encode(decode_json(<>))'
}
canonical_plist "$temporary/expected.plist" > "$temporary/expected.json"
if [[ -e $plist || -L $plist ]]; then
  [[ -f $plist && ! -L $plist && $(/usr/bin/stat -f '%Su:%Sg:%Lp' "$plist") == root:wheel:644 ]] || {
    echo "Existing keep-awake plist custody differs; preserve it for review" >&2; exit 1;
  }
  canonical_plist "$plist" > "$temporary/current.json"
  /usr/bin/cmp -s "$temporary/expected.json" "$temporary/current.json" || {
    echo "Existing keep-awake job differs; preserve it for review" >&2; exit 1;
  }
elif [[ $check_only -eq 1 ]]; then
  echo "Boot keep-awake plist is missing" >&2; exit 1
fi
if [[ -L /Library/PrivilegedHelperTools ]] || { [[ -e /Library/PrivilegedHelperTools ]] && [[ $(/usr/bin/stat -f '%Su:%Sg:%Lp' /Library/PrivilegedHelperTools) != root:wheel:755 ]]; }; then
  echo "Privileged helper directory custody differs; preserve it for review" >&2; exit 1
fi
for target in "$wake_plist" "$wake_helper"; do
  expected="$temporary/wake.plist"
  [[ $target != "$wake_helper" ]] || expected="$temporary/wake.sh"
  if [[ -e $target || -L $target ]]; then
    [[ -f $target && ! -L $target && $(/usr/bin/stat -f '%Su:%Sg:%Lp' "$target") == root:wheel:644 ]] && /usr/bin/cmp -s "$expected" "$target" || {
      echo "Existing wake recovery file differs; preserve it for review: $target" >&2; exit 1;
    }
  elif [[ $check_only -eq 1 ]]; then
    echo "Wake recovery file is missing: $target" >&2; exit 1
  fi
done

if [[ $check_only -eq 0 ]]; then
  [[ -e $plist ]] || /usr/bin/install -o root -g wheel -m 0644 "$temporary/expected.plist" "$plist"
  [[ -d /Library/PrivilegedHelperTools ]] || /usr/bin/install -d -o root -g wheel -m 0755 /Library/PrivilegedHelperTools
  [[ -e $wake_helper ]] || /usr/bin/install -o root -g wheel -m 0644 "$temporary/wake.sh" "$wake_helper"
  [[ -e $wake_plist ]] || /usr/bin/install -o root -g wheel -m 0644 "$temporary/wake.plist" "$wake_plist"
  # Idle sleep=0 alone does not prevent the lid from sleeping the Mac at boot.
  /usr/bin/pmset -a disablesleep 1
  if ! /bin/launchctl print "system/$label" >/dev/null 2>&1; then
    /bin/launchctl bootstrap system "$plist"
  fi
  # Without -k this preserves an already-running assertion and its PID.
  /bin/launchctl kickstart "system/$label"
  /bin/bash "$wake_helper"
  if ! /bin/launchctl print "system/$wake_label" >/dev/null 2>&1; then
    /bin/launchctl bootstrap system "$wake_plist"
  fi
fi
[[ $(/usr/sbin/ioreg -a -r -c IOPMrootDomain | /usr/bin/plutil -extract 0.SleepDisabled raw -o - -) == true ]] || {
  echo "Persistent system sleep override is not enabled" >&2; exit 1;
}
state=$(/bin/launchctl print "system/$label")
[[ $state == *'state = running'* ]] || { echo "Boot keep-awake job is not running" >&2; exit 1; }
/bin/launchctl print "system/$wake_label" >/dev/null
/usr/bin/pmset -g sched | /usr/bin/grep -Fq "by '$wake_label'" || { echo "Recovery wake events are missing" >&2; exit 1; }

# Preserve the enrolled GUI variant and identity; only enable its login helper.
login_user=${SUDO_USER:-$(/usr/bin/stat -f '%Su' /dev/console)}
bundle=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' /Applications/Tailscale.app/Contents/Info.plist 2>/dev/null || true)
if [[ $login_user != root && $login_user != loginwindow && ( $bundle == io.tailscale.ipn.macsys || $bundle == io.tailscale.ipn.macos ) ]]; then
  user_defaults() {
    if [[ $EUID -eq 0 ]]; then /usr/bin/sudo -H -u "$login_user" /usr/bin/defaults "$@"; else /usr/bin/defaults "$@"; fi
  }
  [[ $check_only -eq 1 ]] || user_defaults write "$bundle" TailscaleStartOnLogin -bool true
  [[ $(user_defaults read "$bundle" TailscaleStartOnLogin 2>/dev/null || true) == 1 ]] || {
    echo "Tailscale start on login is disabled for $login_user" >&2; exit 1;
  }
  echo "Existing Tailscale login startup verified for $login_user."
fi
echo "Persistent closed-lid power policy and boot keep-awake job verified."
echo "Recovery wake events refresh every 15 minutes; installer/firmware wake behavior is best effort."
echo "Mac sign-in/FileVault unlock and Tailscale/CRD startup still require separate verification."
