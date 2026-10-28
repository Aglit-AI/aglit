#!/bin/sh
# Run inside the disposable Linux development image, never on the phone host.
# Inputs: owned agent.py, linux-preview-server.cjs, actual built dist-app folder.
set -eu
[ "$(id -u)" = 0 ] || { echo 'Image provisioning requires guest root' >&2; exit 1; }
[ "$#" = 3 ] || { echo 'Usage: install-linux-preview.sh agent.py server.cjs dist-app' >&2; exit 1; }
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
systemctl daemon-reload
systemctl enable aglit-control aglit-web
echo 'Preview provisioned. Shut down cleanly before exporting the image.'
