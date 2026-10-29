import { customerMacGuestAwakeCommand } from '../electron/customer-mac-guest-awake';

// Prepare Node only for source iteration in the already enrolled native VM.
export const customerDevelopmentNodePreparation = customerMacGuestAwakeCommand + String.raw`set -eu
umask 077
test "$(/usr/bin/uname -m)" = arm64
/usr/sbin/sysctl -n hw.model | /usr/bin/grep -Eq '^VirtualMac[0-9,]+$'
root="$HOME/Library/Application Support/Aglit Host Development"
runtime="$root/runtime"
/bin/mkdir -p "$runtime"
for directory in "$root" "$runtime"; do
 test ! -L "$directory"
 test "$(/usr/bin/stat -f %u "$directory")" = "$(/usr/bin/id -u)"
 test "$(/usr/bin/stat -f %Lp "$directory")" = 700
done
target="$runtime/node-v25.6.0-darwin-arm64"
if test ! -e "$target"; then
 stage=$(/usr/bin/mktemp -d "$runtime/install.XXXXXX")
 trap '/bin/rm -rf "$stage"' EXIT
 /usr/bin/curl --disable --fail --silent --show-error --proto '=https' --max-redirs 0 --max-filesize 80000000 --output "$stage/node.tar.gz" https://nodejs.org/dist/v25.6.0/node-v25.6.0-darwin-arm64.tar.gz
 test "$(/usr/bin/shasum -a 256 "$stage/node.tar.gz" | /usr/bin/cut -d ' ' -f 1)" = 5bfb537a913368152c5eba6aafe43ec834b23ee0ca4b96e5e18253937fe4103e
 /usr/bin/tar -xzf "$stage/node.tar.gz" -C "$stage"
 /bin/mv "$stage/node-v25.6.0-darwin-arm64" "$target"
fi
test ! -L "$target"
test "$(/usr/bin/shasum -a 256 "$target/bin/node" | /usr/bin/cut -d ' ' -f 1)" = b7512d27cbbe6127b514d9993280a628bf7c56f963fd1cf3be8020b888e0dfba
test "$("$target/bin/node" --version)" = v25.6.0
/bin/mkdir -p "$HOME/Library/Application Support/Aglit Customer Guest/profile"
printf ready`;
