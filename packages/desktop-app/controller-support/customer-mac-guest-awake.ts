/// <reference path="./customer-python-source.d.ts" />
import managedMacBootstrap from '../../../scripts/deploy/managed-macos-tcc.py';

// Keep the enrolled VM awake before downloads/builds, using the deploy guest
// power policy. Never change the physical Host's lock or password settings.
export const customerMacGuestAwakeCommand = String.raw`set -eu
/usr/sbin/sysctl -n hw.model | /usr/bin/grep -Eq '^VirtualMac[0-9,]+$'
sudo -n /usr/bin/pmset -a sleep 0 disksleep 0 displaysleep 0 powernap 0 standby 0 autopoweroff 0 hibernatemode 0
/usr/bin/defaults -currentHost write com.apple.screensaver idleTime -int 0
/usr/bin/python3 -c 'import base64,sys; sys.argv=["managed-macos-tcc.py","--guest-keepawake-only"]; exec(compile(base64.b64decode("${Buffer.from(managedMacBootstrap).toString('base64')}"),"<managed-macos-tcc>","exec"))' >/dev/null
`;
