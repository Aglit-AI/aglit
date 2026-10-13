#!/usr/bin/env bash

# One-time managed Linux VM bootstrap. Run this from the managed Linux host
# after scripts/vm/linux/create-image.sh has created artifacts/aglit-linux.qcow2
# and artifacts/seed.iso, and after the VM is reachable over the forwarded SSH port.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFO_FILE="${INFO_FILE:-${SCRIPT_DIR}/artifacts/vm-info.env}"

SSH_PORT="${SSH_PORT:-}"
SSH_HOST="${SSH_HOST:-127.0.0.1}"
SSH_USER="${SSH_USER:-aglit}"
SSH_TARGET="${SSH_USER}@${SSH_HOST}"
GUEST_SSH_KEY_PATH="${AGLIT_LINUX_GUEST_SSH_KEY_PATH:-}"
SSH_OPTS=(
  -o StrictHostKeyChecking=no
  -o UserKnownHostsFile=/dev/null
  -o LogLevel=ERROR
  -o ConnectTimeout=8
  -o ConnectionAttempts=1
)
if [[ -n "${GUEST_SSH_KEY_PATH}" ]]; then
  SSH_OPTS=(-i "${GUEST_SSH_KEY_PATH}" -o IdentitiesOnly=yes "${SSH_OPTS[@]}")
fi

remote_assign() {
  local key="$1"
  local value="$2"
  printf '%s=%q' "${key}" "${value}"
}

if [[ -z "${SSH_PORT}" && -f "${INFO_FILE}" ]]; then
  # shellcheck disable=SC1090
  source "${INFO_FILE}"
fi

if [[ -z "${SSH_PORT}" ]]; then
  echo "SSH_PORT is empty. Launch the VM with SSH forwarding before bootstrapping the guest." >&2
  exit 1
fi

echo "Waiting for SSH on ${SSH_HOST}:${SSH_PORT}..."
for _ in $(seq 1 120); do
  if ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" "echo vm-ready" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done
ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" "echo vm-ready" >/dev/null

echo "Configuring Linux guest keep-awake policy, service baseline, and disk growth..."
ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" bash <<'EOF'
set -euo pipefail

# Include GitHub CLI on existing guests as well as fresh cloud-init images.
# Package installation does not authenticate a GitHub account.
if ! command -v gh >/dev/null 2>&1; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get update
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y gh
fi
gh --version

# The Cloudflare named tunnel connector runs inside the guest. If the guest
# suspends, Cloudflare keeps the hostname but reports no live connector.
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target >/dev/null 2>&1 || true
sudo mkdir -p /etc/systemd/sleep.conf.d /etc/systemd/logind.conf.d
sudo tee /etc/systemd/sleep.conf.d/10-aglit-managed-no-suspend.conf >/dev/null <<'CONF'
[Sleep]
AllowSuspend=no
AllowHibernation=no
AllowSuspendThenHibernate=no
AllowHybridSleep=no
CONF
sudo tee /etc/systemd/logind.conf.d/10-aglit-managed-no-suspend.conf >/dev/null <<'CONF'
[Login]
IdleAction=ignore
HandleLidSwitch=ignore
HandleLidSwitchExternalPower=ignore
HandleLidSwitchDocked=ignore
HandlePowerKey=ignore
CONF

systemctl --user mask sleep.target suspend.target hibernate.target hybrid-sleep.target >/dev/null 2>&1 || true
gsettings set org.gnome.desktop.session idle-delay 0 >/dev/null 2>&1 || true
gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'nothing' >/dev/null 2>&1 || true
gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type 'nothing' >/dev/null 2>&1 || true
gsettings set org.gnome.settings-daemon.plugins.power power-button-action 'nothing' >/dev/null 2>&1 || true
DISPLAY="${DISPLAY:-:0}" xset s off -dpms s noblank >/dev/null 2>&1 || true

run_xfconf_command() {
  if [[ -n "${DBUS_SESSION_BUS_ADDRESS:-}" ]]; then
    "$@"
  elif command -v dbus-run-session >/dev/null 2>&1; then
    dbus-run-session -- "$@"
  else
    "$@"
  fi
}

set_xfconf_property() {
  local channel="$1"
  local property="$2"
  local value_type="$3"
  local value="$4"
  if ! command -v xfconf-query >/dev/null 2>&1; then
    return 0
  fi
  run_xfconf_command xfconf-query -c "$channel" -p "$property" -s "$value" >/dev/null 2>&1 ||
    run_xfconf_command xfconf-query -c "$channel" -p "$property" --create -t "$value_type" -s "$value" >/dev/null 2>&1 ||
    true
}

# Best-effort managed guest readability defaults. Xfce uses xfconf, while
# GNOME/GTK sessions honor the gsettings keys below.
gsettings set org.gnome.desktop.interface text-scaling-factor 1.15 >/dev/null 2>&1 || true
gsettings set org.gnome.desktop.interface font-name 'Noto Sans 12' >/dev/null 2>&1 || true
gsettings set org.gnome.nautilus.icon-view default-zoom-level 'large' >/dev/null 2>&1 || true
set_xfconf_property xsettings /Gtk/FontName string 'Noto Sans 12'
set_xfconf_property xsettings /Xft/DPI int 120
set_xfconf_property xfce4-desktop /desktop-icons/icon-size int 64
set_xfconf_property xfce4-desktop /desktop-icons/font-size int 12

mkdir -p "$HOME/.local/bin" "$HOME/.config/systemd/user"
cat > "$HOME/.local/bin/aglit-managed-audio-output-guard" <<'GUARD'
#!/usr/bin/env bash
set +e
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
if command -v pactl >/dev/null 2>&1; then
  pactl set-sink-mute @DEFAULT_SINK@ 1 >/dev/null 2>&1 || true
  pactl set-sink-volume @DEFAULT_SINK@ 0% >/dev/null 2>&1 || true
  pactl set-source-mute @DEFAULT_SOURCE@ 1 >/dev/null 2>&1 || true
  pactl set-source-volume @DEFAULT_SOURCE@ 0% >/dev/null 2>&1 || true
  pactl list short sinks 2>/dev/null | awk '{print $1}' | while read -r sink_id; do
    [ -n "$sink_id" ] || continue
    pactl set-sink-mute "$sink_id" 1 >/dev/null 2>&1 || true
    pactl set-sink-volume "$sink_id" 0% >/dev/null 2>&1 || true
  done
  pactl list short sources 2>/dev/null | awk '{print $1}' | while read -r source_id; do
    [ -n "$source_id" ] || continue
    pactl set-source-mute "$source_id" 1 >/dev/null 2>&1 || true
    pactl set-source-volume "$source_id" 0% >/dev/null 2>&1 || true
  done
fi
if command -v wpctl >/dev/null 2>&1; then
  wpctl set-mute @DEFAULT_AUDIO_SINK@ 1 >/dev/null 2>&1 || true
  wpctl set-volume @DEFAULT_AUDIO_SINK@ 0% >/dev/null 2>&1 || true
  wpctl set-mute @DEFAULT_AUDIO_SOURCE@ 1 >/dev/null 2>&1 || true
  wpctl set-volume @DEFAULT_AUDIO_SOURCE@ 0% >/dev/null 2>&1 || true
fi
GUARD
chmod 755 "$HOME/.local/bin/aglit-managed-audio-output-guard"
cat > "$HOME/.config/systemd/user/aglit-managed-audio-output-guard.service" <<'SERVICE'
[Unit]
Description=Aglit managed guest audio output guard

[Service]
Type=oneshot
ExecStart=%h/.local/bin/aglit-managed-audio-output-guard
SERVICE
cat > "$HOME/.config/systemd/user/aglit-managed-audio-output-guard.timer" <<'TIMER'
[Unit]
Description=Re-apply Aglit managed guest audio output guard

[Timer]
OnBootSec=10s
OnUnitActiveSec=30s
AccuracySec=5s
Unit=aglit-managed-audio-output-guard.service

[Install]
WantedBy=timers.target
TIMER
systemctl --user daemon-reload >/dev/null 2>&1 || true
systemctl --user enable --now aglit-managed-audio-output-guard.timer >/dev/null 2>&1 || true
"$HOME/.local/bin/aglit-managed-audio-output-guard" >/dev/null 2>&1 || true

# The managed Linux desktop runs its own Xvfb/Xfce session for remote control.
# Disable heavyweight distro desktop/background services that otherwise compete
# with the managed runtime inside the small demo VM.
sudo timeout 20s systemctl disable --now \
  gdm.service gdm3.service \
  cups.service cups-browsed.service \
  snap.cups.cupsd.service snap.cups.cups-browsed.service \
  bluetooth.service \
  snapd.service snapd.socket snapd.seeded.service >/dev/null 2>&1 || true

root_source="$(findmnt -no SOURCE / 2>/dev/null || true)"
root_parent_name="$(lsblk -no PKNAME "$root_source" 2>/dev/null | head -1 | tr -d '[:space:]' || true)"
root_part="$(lsblk -no PARTN "$root_source" 2>/dev/null | head -1 | tr -d '[:space:]' || true)"
root_parent="${root_parent_name:+/dev/${root_parent_name}}"
if [[ -n "$root_parent" && -n "$root_part" ]]; then
  if ! command -v growpart >/dev/null 2>&1; then
    sudo DEBIAN_FRONTEND=noninteractive apt-get update >/dev/null 2>&1 || true
    sudo DEBIAN_FRONTEND=noninteractive apt-get install -y cloud-guest-utils >/dev/null 2>&1 || true
  fi
  if command -v growpart >/dev/null 2>&1; then
    sudo growpart "$root_parent" "$root_part" >/dev/null 2>&1 || true
    sudo resize2fs "$root_source" >/dev/null 2>&1 || sudo xfs_growfs / >/dev/null 2>&1 || true
  fi
fi
EOF

host_epoch="$(date -u '+%s')"
ssh "${SSH_OPTS[@]}" -p "${SSH_PORT}" "${SSH_TARGET}" \
  "$(remote_assign HOST_EPOCH "${host_epoch}")" \
  bash <<'EOF'
set -euo pipefail
sudo date -u -s "@${HOST_EPOCH}" >/dev/null 2>&1 || true
sudo hwclock -w >/dev/null 2>&1 || true
sudo timedatectl set-ntp true >/dev/null 2>&1 || true
sudo systemctl restart systemd-timesyncd >/dev/null 2>&1 || true
EOF

echo "Managed Linux guest bootstrap complete."
