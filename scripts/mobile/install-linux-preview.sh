#!/bin/sh
# Run inside the disposable Linux development image, never on the phone host.
# Inputs: owned agent.py, linux-preview-server.cjs, actual built console folder.
set -eu
[ "$(id -u)" = 0 ] || { echo 'Image provisioning requires guest root' >&2; exit 1; }
[ "$#" = 3 ] || [ "$#" = 4 ] || { echo 'Usage: install-linux-preview.sh agent.py server.cjs dist-app [containers.py]' >&2; exit 1; }
id mobile >/dev/null
[ -x /usr/local/bin/node ] && [ -x /usr/bin/python3 ]
[ -f "$1" ] && [ -f "$2" ] && [ -f "$3/index.html" ]
[ ! -e /home/mobile/aglit-web/dist-app ] || { echo 'Refusing to overwrite an existing web build' >&2; exit 1; }
install -d -m 755 /usr/local/lib/aglit /home/mobile/aglit-web
install -m 555 "$1" /usr/local/lib/aglit/agent.py
install -m 555 "$2" /usr/local/lib/aglit/web.cjs
cp -R "$3" /home/mobile/aglit-web/dist-app
chown -R mobile:mobile /home/mobile/aglit-web
cat > /etc/systemd/system/aglit-control.service <<'UNIT'
[Unit]
Description=Aglit private Linux control
After=local-fs.target systemd-udev-trigger.service
StartLimitIntervalSec=0
[Service]
ExecStart=/usr/bin/python3 /usr/local/lib/aglit/agent.py
Restart=always
RestartSec=1
[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/aglit-web.service <<'UNIT'
[Unit]
Description=Aglit local web frontend
After=network.target
[Service]
User=mobile
WorkingDirectory=/home/mobile/aglit-web
ExecStart=/usr/local/bin/node /usr/local/lib/aglit/web.cjs /home/mobile/aglit-web/dist-app
Restart=on-failure
[Install]
WantedBy=multi-user.target
UNIT
if [ "$#" = 4 ]; then
  [ -f "$4" ]
  for executable in systemd-nspawn machinectl slirp4netns nsenter; do command -v "$executable" >/dev/null; done
  [ ! -e /usr/local/share/aglit/container-root ]
  [ ! -e /var/lib/aglit/base.pending ]
  install -m 555 "$4" /usr/local/lib/aglit/containers.py
  install -d -m 755 /usr/local/share/aglit
  cp -R "$3" /usr/local/share/aglit/web
  chmod -R a+rX /usr/local/share/aglit/web
  cat > /usr/local/lib/aglit/container-entry.py <<'PYTHON'
import os
import subprocess
subprocess.Popen(['/usr/local/bin/node', '/usr/local/lib/aglit/web.cjs', '/usr/local/share/aglit/web'],
                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
os.execv('/usr/bin/python3', ['/usr/bin/python3', '/usr/local/lib/aglit/agent.py', '--stdio'])
PYTHON
  chmod 555 /usr/local/lib/aglit/container-entry.py
  install -d -m 700 /var/lib/aglit /var/lib/aglit/base.pending
  for directory in usr etc bin sbin lib lib64; do
    if [ -e "/$directory" ]; then cp -a "/$directory" /var/lib/aglit/base.pending/; fi
  done
  # Containers share the guest kernel; copying its modules and firmware into
  # every employee wastes storage without making them usable inside a container.
  rm -rf /var/lib/aglit/base.pending/usr/lib/modules /var/lib/aglit/base.pending/usr/lib/firmware
  for directory in dev proc sys run tmp var root home/mobile; do install -d /var/lib/aglit/base.pending/"$directory"; done
  chown mobile:mobile /var/lib/aglit/base.pending/home/mobile
  chmod 700 /var/lib/aglit/base.pending/home/mobile
  chmod 1777 /var/lib/aglit/base.pending/tmp
  # The enclosing broker directories stay private, but the container's own root
  # must be traversable by its unprivileged mobile process.
  chmod 755 /var/lib/aglit/base.pending
  # The template contains software, never image SSH identities or login grants.
  rm -f /var/lib/aglit/base.pending/etc/ssh/ssh_host_* /var/lib/aglit/base.pending/etc/machine-id
  : > /var/lib/aglit/base.pending/etc/machine-id
  rm -rf /var/lib/aglit/base.pending/etc/sudoers.d
  printf 'root ALL=(ALL:ALL) ALL\n' > /var/lib/aglit/base.pending/etc/sudoers
  chmod 440 /var/lib/aglit/base.pending/etc/sudoers
  awk 'BEGIN { FS=OFS=":" } { $2="!"; print }' /var/lib/aglit/base.pending/etc/shadow > /var/lib/aglit/base.pending/etc/shadow.locked
  mv /var/lib/aglit/base.pending/etc/shadow.locked /var/lib/aglit/base.pending/etc/shadow
  chmod 600 /var/lib/aglit/base.pending/etc/shadow
  rm -f /var/lib/aglit/base.pending/etc/resolv.conf
  printf 'nameserver 10.0.2.3\n' > /var/lib/aglit/base.pending/etc/resolv.conf
  install -d -m 755 /usr/local/share/aglit
  mv /var/lib/aglit/base.pending /usr/local/share/aglit/container-root
  sed -i 's@ExecStart=/usr/bin/python3 /usr/local/lib/aglit/agent.py@ExecStart=/usr/bin/python3 /usr/local/lib/aglit/containers.py@' /etc/systemd/system/aglit-control.service
  # The native per-container relay now owns these ports; the global preview is disabled.
  systemctl disable aglit-web
  systemctl disable ssh.service ssh.socket 2>/dev/null || true
  usermod -L mobile
  printf '2\n' > /etc/aglit-container-engine-version
fi
systemctl daemon-reload
systemctl enable aglit-control
if [ "$#" = 3 ]; then systemctl enable aglit-web; fi
echo 'Preview provisioned. Shut down cleanly before exporting the image.'
