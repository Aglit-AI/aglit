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
temporary=$(/usr/bin/mktemp -d /private/tmp/aglit-managed-host-power.XXXXXXXX)
trap '/bin/rm -f "$temporary/expected.plist" "$temporary/expected.json" "$temporary/current.json"; /bin/rmdir "$temporary"' EXIT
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
/usr/bin/plutil -lint "$temporary/expected.plist" >/dev/null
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
elif [[ $check_only -eq 0 ]]; then
  /usr/bin/install -o root -g wheel -m 0644 "$temporary/expected.plist" "$plist"
else
  echo "Boot keep-awake plist is missing" >&2; exit 1
fi

if [[ $check_only -eq 0 ]]; then
  # Idle sleep=0 alone does not prevent the lid from sleeping the Mac at boot.
  /usr/bin/pmset -a disablesleep 1
  if ! /bin/launchctl print "system/$label" >/dev/null 2>&1; then
    /bin/launchctl bootstrap system "$plist"
  fi
  # Without -k this preserves an already-running assertion and its PID.
  /bin/launchctl kickstart "system/$label"
fi
[[ $(/usr/sbin/ioreg -a -r -c IOPMrootDomain | /usr/bin/plutil -extract 0.SleepDisabled raw -o - -) == true ]] || {
  echo "Persistent system sleep override is not enabled" >&2; exit 1;
}
state=$(/bin/launchctl print "system/$label")
[[ $state == *'state = running'* ]] || { echo "Boot keep-awake job is not running" >&2; exit 1; }
echo "Persistent closed-lid power policy and boot keep-awake job verified."
echo "Mac sign-in/FileVault unlock and Tailscale/CRD startup still require separate verification."
