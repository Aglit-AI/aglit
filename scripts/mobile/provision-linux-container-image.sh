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
[ -f "$inputs/configure-linux-appliance.sh" ]
[ ! -e /etc/aglit-container-engine-version ]
echo 'eb187837a2230d4047161ac0be008584e16b46f726e9c9490ee35dc6b17d9ba8  '"$node_archive" | sha256sum -c -
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y --no-install-recommends python3 bash procps systemd-container slirp4netns iproute2 curl xz-utils ca-certificates
id mobile >/dev/null 2>&1 || useradd -m -u 1000 -s /bin/bash mobile
[ "$(id -u mobile)" = 1000 ]
tar -xJf "$node_archive" --strip-components=1 -C /usr/local
/usr/local/bin/node --version
sh "$inputs/install.sh" "$inputs/agent.py" "$inputs/server.cjs" "$inputs/dist" "$inputs/containers.py"
# This is a fixed virtio appliance. Avoid probing every unrelated hardware bus
# inside the emulated initramfs before loading its actual disk/network drivers.
printf 'MODULES=dep\n' > /etc/initramfs-tools/conf.d/aglit-virtio
for module in virtio_pci virtio_mmio virtio_blk virtio_net virtio_console virtio_rng; do
  grep -qxF "$module" /etc/initramfs-tools/modules || echo "$module" >> /etc/initramfs-tools/modules
done
cat > /etc/initramfs-tools/hooks/aglit-virtio-udev <<'HOOK'
#!/bin/sh
set -eu
case "${1:-}" in prereqs) exit 0 ;; esac
[ -n "${DESTDIR:-}" ]
script="$DESTDIR/scripts/init-top/udev"
[ -f "$script" ]
sed -i '/^udevadm trigger --type=subsystems --action=add$/d;s/^udevadm trigger --type=devices --action=add$/udevadm trigger --type=devices --action=add --subsystem-match=block --subsystem-match=virtio --subsystem-match=virtio-ports --subsystem-match=pci/' "$script"
HOOK
chmod 755 /etc/initramfs-tools/hooks/aglit-virtio-udev
update-initramfs -u
# Firmware reads EFI before Linux starts. Runtime does not need to wait for that
# maintenance-only mount or scan unrelated hardware in this fixed appliance.
python3 - <<'FSTAB'
from pathlib import Path
path = Path('/etc/fstab')
lines = []
for line in path.read_text().splitlines():
    fields = line.split()
    if len(fields) >= 4 and fields[1] == '/boot/efi':
        fields[3] += ',noauto,nofail'
        line = ' '.join(fields)
    lines.append(line)
path.write_text('\n'.join(lines) + '\n')
FSTAB
install -d -m 755 /etc/systemd/system/systemd-udev-trigger.service.d
cat > /etc/systemd/system/systemd-udev-trigger.service.d/aglit-virtio.conf <<'UNIT'
[Service]
ExecStart=
ExecStart=udevadm trigger --type=devices --action=add --subsystem-match=block --subsystem-match=virtio --subsystem-match=virtio-ports --subsystem-match=pci --subsystem-match=net --subsystem-match=tty
UNIT
# Images contain software and empty project directories, never SSH grants or login accounts.
sh "$inputs/configure-linux-appliance.sh"
usermod -L root
systemctl disable ssh.service ssh.socket 2>/dev/null || true
systemctl mask serial-getty@ttyAMA0.service
rm -f /etc/ssh/ssh_host_*
: > /etc/machine-id
sync
echo 'Container image provisioned; power off cleanly before staging its SHA256.'
