#!/bin/sh
# Run only inside the disposable, provisioned ARM64 Linux appliance.
set -eu
[ "$(uname -s)" = Linux ] && [ "$(uname -m)" = aarch64 ] && [ "$(id -u)" = 0 ]
[ "$(cat /etc/aglit-container-engine-version)" = 2 ]
# The process-control commands are part of the admitted computer software, not
# optional QA helpers. Require both the appliance and its unprivileged template.
command -v pkill >/dev/null && command -v ps >/dev/null
[ -x /usr/local/share/aglit/container-root/usr/bin/pkill ]
[ -x /usr/local/share/aglit/container-root/usr/bin/ps ]
# QEMU's user network supplies DNS directly. These interactive-host services
# are unnecessary for a private container appliance and stall cold TCG boots.
systemctl mask systemd-resolved.service systemd-timesyncd.service systemd-logind.service serial-getty@ttyAMA0.service getty@tty1.service
# This fixed QCOW2 appliance has no LVM snapshots or scheduled package installs.
# Do not compete with the initial private computer for emulated CPU/I/O.
systemctl mask e2scrub_reap.service e2scrub_all.service e2scrub_all.timer apt-daily.service apt-daily-upgrade.service apt-daily.timer apt-daily-upgrade.timer man-db.service man-db.timer dpkg-db-backup.service dpkg-db-backup.timer
rm -f /etc/resolv.conf
printf 'nameserver 10.0.2.3\n' > /etc/resolv.conf
install -d -m 755 /etc/systemd/journald.conf.d
printf '[Journal]\nStorage=volatile\nRuntimeMaxUse=16M\n' > /etc/systemd/journald.conf.d/aglit-appliance.conf
# Keep device discovery, D-Bus and machined: nspawn needs their real namespaces.
install -d -m 755 /etc/udev
sed -i '/^children_max=/d' /etc/udev/udev.conf
printf '\nchildren_max=2\n' >> /etc/udev/udev.conf
sync
# Virtio ports carry the private broker channel; discovering only their parent
# bus is insufficient when the root udev daemon starts after initramfs events.
install -d -m 755 /etc/systemd/system/systemd-udev-trigger.service.d
cat > /etc/systemd/system/systemd-udev-trigger.service.d/aglit-virtio.conf <<'UNIT'
[Service]
ExecStart=
ExecStart=udevadm trigger --type=devices --action=add --subsystem-match=block --subsystem-match=virtio --subsystem-match=virtio-ports --subsystem-match=pci --subsystem-match=net --subsystem-match=tty
UNIT
sync
