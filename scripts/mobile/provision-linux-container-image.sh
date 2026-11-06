#!/bin/sh
# Run only INSIDE a fresh disposable Debian ARM64 guest, never on a phone/host OS.
# Inputs are reviewed same-source copies of the shared guest scripts and preview assets.
set -eu
[ "$(id -u)" = 0 ] && [ "$(uname -m)" = aarch64 ]
[ "$#" = 2 ] || { echo 'Usage: provision-linux-container-image.sh INPUT_DIRECTORY NODE24_TAR_XZ' >&2; exit 1; }
inputs=$1
node_archive=$2
[ -f "$inputs/agent.py" ] && [ -f "$inputs/containers.py" ] && [ -f "$inputs/install.sh" ]
[ -f "$inputs/server.cjs" ] && [ -f "$inputs/dist/index.html" ]
[ ! -e /etc/aglit-container-engine-version ]
echo 'eb187837a2230d4047161ac0be008584e16b46f726e9c9490ee35dc6b17d9ba8  '"$node_archive" | sha256sum -c -
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends python3 bash systemd-container slirp4netns iproute2 curl xz-utils ca-certificates
id mobile >/dev/null 2>&1 || useradd -m -u 1000 -s /bin/bash mobile
[ "$(id -u mobile)" = 1000 ]
tar -xJf "$node_archive" --strip-components=1 -C /usr/local
/usr/local/bin/node --version
sh "$inputs/install.sh" "$inputs/agent.py" "$inputs/server.cjs" "$inputs/dist" "$inputs/containers.py"
# Images contain software and empty project directories, never SSH grants or login accounts.
usermod -L root
systemctl disable ssh.service ssh.socket 2>/dev/null || true
systemctl mask serial-getty@ttyAMA0.service
rm -f /etc/ssh/ssh_host_*
: > /etc/machine-id
sync
echo 'Container image provisioned; power off cleanly before staging its SHA256.'
