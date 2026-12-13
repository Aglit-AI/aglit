#!/bin/bash
# Runs only in the disposable image builder, with no host credentials.
set -euo pipefail
trap 'echo "AGLIT_BUILD_FAILED at $LINENO" >/dev/ttyAMA0; systemctl poweroff --no-block' ERR
systemctl mask --runtime --now "$(systemd-escape --template=serial-getty@.service ttyAMA0)"
exec >/dev/ttyAMA0 2>&1
export DEBIAN_FRONTEND=noninteractive
apt-get -o Acquire::Retries=3 update --error-on=any
apt-get -o Acquire::Retries=3 install --no-install-recommends -y \
  xserver-xorg-core xserver-xorg-input-libinput x11-xserver-utils xauth \
  lightdm lightdm-gtk-greeter dbus-x11 xfce4 xfce4-terminal fonts-liberation \
  chromium chromium-sandbox xdotool wmctrl imagemagick nodejs git curl sudo openssh-server
systemctl stop lightdm
systemctl enable lightdm
systemctl enable ssh
systemctl set-default graphical.target
systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
id aglit >/dev/null 2>&1 || useradd -m -s /bin/bash aglit
mkdir -p /etc/lightdm/lightdm.conf.d
cat >/etc/lightdm/lightdm.conf.d/50-aglit.conf <<'CONFIG'
[Seat:*]
autologin-user=aglit
autologin-user-timeout=0
user-session=xfce
CONFIG
cat >/etc/xdg/autostart/aglit-display.desktop <<'CONFIG'
[Desktop Entry]
Type=Application
Name=Keep desktop awake
Exec=xset s off -dpms
CONFIG
# A new NoCloud seed supplies only the new instance's public key at boot.
apt-get clean
rm -rf /var/lib/apt/lists/*
rm -f /etc/ssh/ssh_host_* /var/lib/dbus/machine-id
ln -s /etc/machine-id /var/lib/dbus/machine-id
cloud-init clean --logs --machine-id --seed
sync
echo AGLIT_BUILD_COMPLETE >/dev/ttyAMA0
systemctl poweroff --no-block
