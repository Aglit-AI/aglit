'use strict';

// Official, separately distributed installer. Do not bundle or modify the driver.
// https://github.com/ExistentialAudio/BlackHole/releases/tag/v0.7.1
// The Homebrew cask independently records this official package's digest.
const blackHoleRelease = Object.freeze({
  version: '0.7.1',
  url: 'https://existential.audio/downloads/BlackHole2ch-0.7.1.pkg',
  sha256: '57b540f27a3e29c37e310e01bee0fdfab76733087e47f997ef9dccf851400dcf',
});

/** Fixed VM-side prerequisite, never a physical-host or viewer installer.
 * Automatic mode uses only an existing noninteractive administrator grant.
 * Interactive mode opens Apple's Installer inside the guest when approval is needed.
 * No CoreAudio restart, guest restart, default-device change or permission grant.
 */
function blackHoleGuestInstallCommand(mode) {
  if (mode !== 'automatic' && mode !== 'interactive') throw new Error('Closed guest audio setup mode required');
  return String.raw`
set -eu
PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH
umask 077
case "$(/usr/sbin/sysctl -n hw.model)" in VirtualMac[0-9,]*) ;; *) echo 'BlackHole setup requires a macOS virtual guest.' >&2; exit 1;; esac
test "$(/usr/bin/id -u)" -gt 0
driver='/Library/Audio/Plug-Ins/HAL/BlackHole2ch.driver'
verify_driver() {
  test -d "$driver"
  test ! -L "$driver"
  test "$(/usr/bin/stat -f %u "$driver")" = 0
  /usr/bin/codesign --verify --deep --strict -R '=identifier "audio.existential.BlackHole2ch" and anchor apple generic and certificate leaf[subject.OU] = "Q5C99V536K"' "$driver" >/dev/null 2>&1
  version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$driver/Contents/Info.plist")"
  case "$version" in ''|*[!0-9.]*) return 1;; esac
}
restart_required() {
  # Installing the bundle does not mean the running CoreAudio server loaded it.
  # Preserve restart guidance on a setup retry until the cable is enumerated.
  if /usr/sbin/system_profiler SPAudioDataType -json -timeout 10 2>/dev/null |
      /usr/bin/grep -F '"_name" : "BlackHole 2ch"' >/dev/null; then
    printf false
  else
    printf true
  fi
}
if test -e "$driver" || test -L "$driver"; then
  # Preserve every existing installation; never overwrite or downgrade it.
  verify_driver
  printf '{"state":"installed","version":"%s","installedByBootstrap":false,"restartRequired":%s}\n' "$version" "$(restart_required)"
  exit 0
fi
# The official postinstall normalizes all BlackHole driver permissions. Preserve
# another installed variant instead of silently touching an unrelated driver.
for existing in /Library/Audio/Plug-Ins/HAL/BlackHole*ch.driver; do
  if test -e "$existing" || test -L "$existing"; then echo 'Existing BlackHole variant requires review before installing 2ch.' >&2; exit 1; fi
done
uid="$(/usr/bin/id -u)"
stage="$HOME/Library/Caches/Aglit Guest Audio"
for directory in "$HOME/Library" "$HOME/Library/Caches" "$stage"; do
  if test ! -e "$directory"; then /bin/mkdir -m 700 "$directory"; fi
  test -d "$directory"
  test ! -L "$directory"
  test "$(/usr/bin/stat -f %u "$directory")" = "$uid"
  permissions="$(/usr/bin/stat -f %Lp "$directory")"
  test "$((0$permissions & 022))" = 0
done
test "$(/usr/bin/stat -f %Lp "$stage")" = 700
lock="$stage/install.lock"
/bin/mkdir -m 700 "$lock"
pkg="$stage/BlackHole2ch-${blackHoleRelease.version}.pkg"
temporary=''
cleanup() { if test -n "$temporary"; then /bin/rm -f -- "$temporary"; fi; /bin/rmdir "$lock"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
if test -e "$driver" || test -L "$driver"; then
  verify_driver
  printf '{"state":"installed","version":"%s","installedByBootstrap":false,"restartRequired":%s}\n' "$version" "$(restart_required)"
  exit 0
fi
if test ! -e "$pkg" && test ! -L "$pkg"; then
  temporary="$(/usr/bin/mktemp "$stage/download.XXXXXX")"
  /usr/bin/curl --disable --fail --silent --show-error --proto '=https' --max-redirs 0 --connect-timeout 15 --max-time 120 --max-filesize 4194304 --output "$temporary" '${blackHoleRelease.url}'
  test "$(/usr/bin/shasum -a 256 "$temporary" | /usr/bin/cut -d ' ' -f 1)" = '${blackHoleRelease.sha256}'
  # Exclusive publication does not replace a concurrently prepared package.
  /bin/ln "$temporary" "$pkg"
  /bin/rm -f -- "$temporary"; temporary=''
fi
test -f "$pkg"
test ! -L "$pkg"
test "$(/usr/bin/stat -f '%u:%l' "$pkg")" = "$uid:1"
test "$(/usr/bin/shasum -a 256 "$pkg" | /usr/bin/cut -d ' ' -f 1)" = '${blackHoleRelease.sha256}'
signature="$(/usr/sbin/pkgutil --check-signature "$pkg")"
printf '%s\n' "$signature" | /usr/bin/grep -F 'Developer ID Installer: Existential Audio Inc. (Q5C99V536K)' >/dev/null
/usr/sbin/spctl --assess --type install "$pkg" >/dev/null 2>&1
if /usr/bin/sudo -n /usr/bin/true >/dev/null 2>&1; then
  /usr/bin/sudo -n /usr/sbin/installer -pkg "$pkg" -target / >/dev/null
  verify_driver
  test "$version" = '${blackHoleRelease.version}'
  printf '{"state":"installed","version":"%s","installedByBootstrap":true,"restartRequired":true}\n' "$version"
${mode === 'interactive' ? String.raw`else
  # The normal macOS administrator dialog belongs to the remote desktop.
  /usr/bin/open -a /System/Library/CoreServices/Installer.app "$pkg"
  printf '{"state":"awaiting-administrator","version":"${blackHoleRelease.version}","installedByBootstrap":false,"restartRequired":true}\n'
` : String.raw`else
  echo 'Guest BlackHole setup requires the existing noninteractive administrator grant.' >&2
  exit 1
`}fi
`;
}

module.exports = { blackHoleRelease, blackHoleGuestInstallCommand };
