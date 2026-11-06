#!/usr/bin/env bash

set -euo pipefail

PRESET="${AGLIT_LINUX_PRESET_FILE:-${HOME}/Projects/aglit-linux/presets/demo-linux.env}"
if [[ -f "${PRESET}" ]]; then
  # shellcheck disable=SC1090
  source "${PRESET}"
fi

AGLIT_LINUX_HOME="${AGLIT_LINUX_HOME:-${HOME}/Projects/aglit-linux}"
AGLIT_REPO_ROOT="${AGLIT_REPO_ROOT:-${HOME}/Projects/aglit-linux-vm}"
ARTIFACT_DIR="${ARTIFACT_DIR:-${AGLIT_LINUX_HOME}/artifacts}"
DISK_PATH="${DISK_PATH:-${ARTIFACT_DIR}/aglit-linux.qcow2}"
SSH_PORT="${SSH_PORT:-2222}"
SSH_USER="${SSH_USER:-aglit}"
SSH_HOST="${SSH_HOST:-127.0.0.1}"
QEMU_ENABLE_GPU="${QEMU_ENABLE_GPU:-1}"
REMOTE_APP_PATH="${REMOTE_APP_PATH:-/home/${SSH_USER}/Apps/Aglit.AppImage}"
REMOTE_LOG_DIR="${REMOTE_LOG_DIR:-/home/${SSH_USER}/artifacts}"
AGLIT_LINUX_DEVICE_ID="${AGLIT_LINUX_DEVICE_ID:-${AGLIT_MANAGED_DEVICE_ID:-}}"
AGLIT_LINUX_DEVICE_NAME="${AGLIT_LINUX_DEVICE_NAME:-${AGLIT_MANAGED_DEVICE_NAME:-Demo Linux}}"
AGLIT_LINUX_WORKSPACE_IDS="${AGLIT_LINUX_WORKSPACE_IDS:-${AGLIT_MANAGED_WORKSPACE_IDS:-}}"
HOST_APP_PATH="${AGLIT_LINUX_HOST_APP_PATH:-${AGLIT_LINUX_HOME}/Apps/Aglit.AI-5.0.79-linux-arm64.AppImage}"
HOST_GUEST_SSH_KEY_PATH="${AGLIT_LINUX_GUEST_SSH_KEY_PATH:-${AGLIT_LINUX_HOME}/keys/vm-host-ed25519}"
MANAGED_PRIVATE_KEY_PATH="${AGLIT_MANAGED_PRIVATE_KEY_PATH:-${AGLIT_LINUX_HOME}/artifacts/managed-device-identity/app-rsa-key.pem}"
WATCHDOG_LOG_DIR="${AGLIT_LINUX_WATCHDOG_LOG_DIR:-${AGLIT_LINUX_HOME}/artifacts}"
LOCK_PATH="${AGLIT_LINUX_WATCHDOG_LOCK:-${WATCHDOG_LOG_DIR}/managed-watchdog.lockdir}"
PUBLIC_HEALTH_URL="${AGLIT_LINUX_PUBLIC_HEALTH_URL:-https://${AGLIT_LINUX_DEVICE_ID}-api.aglit.ai/remote-access/api/health}"
WATCHDOG_INTERVAL_SECONDS="${AGLIT_LINUX_WATCHDOG_INTERVAL_SECONDS:-60}"
WATCHDOG_RUN_ONCE="${AGLIT_LINUX_WATCHDOG_RUN_ONCE:-0}"
GUEST_SSH_TIMEOUT_SECONDS="${AGLIT_LINUX_GUEST_SSH_TIMEOUT_SECONDS:-15}"
PUBLIC_ALIAS_FAILURES_BEFORE_REPAIR="${AGLIT_LINUX_PUBLIC_ALIAS_FAILURES_BEFORE_REPAIR:-3}"
LOCAL_APP_FAILURES_BEFORE_REPAIR="${AGLIT_LINUX_LOCAL_APP_FAILURES_BEFORE_REPAIR:-3}"
PUBLIC_ALIAS_REPAIR_COOLDOWN_SECONDS="${AGLIT_LINUX_PUBLIC_ALIAS_REPAIR_COOLDOWN_SECONDS:-900}"
TUNNEL_REPAIR_COOLDOWN_SECONDS="${AGLIT_LINUX_TUNNEL_REPAIR_COOLDOWN_SECONDS:-300}"
APP_REPAIR_COOLDOWN_SECONDS="${AGLIT_LINUX_APP_REPAIR_COOLDOWN_SECONDS:-300}"
INSTALL_APP_TIMEOUT_SECONDS="${AGLIT_LINUX_INSTALL_APP_TIMEOUT_SECONDS:-600}"

PUBLIC_ALIAS_FAILURE_COUNT=0
LOCAL_APP_FAILURE_COUNT=0
LAST_PUBLIC_ALIAS_REPAIR_EPOCH=0
LAST_TUNNEL_REPAIR_EPOCH=0
LAST_APP_REPAIR_EPOCH=0

mkdir -p "${WATCHDOG_LOG_DIR}"

log() {
  printf '[%s] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*"
}

run_with_timeout() {
  local seconds="$1"
  shift
  perl -e '
    my $timeout = shift @ARGV;
    my $pid = fork();
    if (!defined $pid) { exit 125; }
    if ($pid == 0) {
      setpgrp(0, 0);
      exec @ARGV;
      exit 127;
    }
    local $SIG{ALRM} = sub {
      kill "TERM", -$pid;
      select undef, undef, undef, 1;
      kill "KILL", -$pid;
      exit 124;
    };
    alarm $timeout;
    waitpid($pid, 0);
    my $status = $?;
    alarm 0;
    exit($status >> 8);
  ' "${seconds}" "$@"
}

guest_ssh() {
  run_with_timeout "${GUEST_SSH_TIMEOUT_SECONDS}" ssh \
    -i "${HOST_GUEST_SSH_KEY_PATH}" \
    -o BatchMode=yes \
    -o IdentitiesOnly=yes \
    -o StrictHostKeyChecking=no \
    -o UserKnownHostsFile=/dev/null \
    -o LogLevel=ERROR \
    -o ConnectTimeout=8 \
    -o ConnectionAttempts=1 \
    -o ServerAliveInterval=3 \
    -o ServerAliveCountMax=2 \
    -p "${SSH_PORT}" \
    "${SSH_USER}@${SSH_HOST}" \
    "$@"
}

guest_ssh_ready() {
  guest_ssh 'echo vm-ready' >/dev/null 2>&1
}

wait_for_guest_ssh() {
  local attempt
  for attempt in $(seq 1 90); do
    if guest_ssh_ready; then
      return 0
    fi
    sleep 2
  done
  return 1
}

qemu_pids() {
  pgrep -f "${DISK_PATH}" || true
}

qemu_needs_config_restart() {
  local pids
  pids="$(qemu_pids)"
  [[ -n "${pids}" ]] || return 1

  if [[ "${QEMU_ENABLE_GPU}" != "0" ]]; then
    local pid
    for pid in ${pids}; do
      if ! ps -p "${pid}" -o command= 2>/dev/null | grep -q -- '-device virtio-gpu'; then
        log "QEMU process ${pid} is missing virtio-gpu; restarting VM to apply current display config"
        return 0
      fi
    done
  fi

  return 1
}

restart_vm() {
  log "restarting VM"
  local pids
  pids="$(qemu_pids)"
  if [[ -n "${pids}" ]]; then
    # shellcheck disable=SC2086
    kill ${pids} 2>/dev/null || true
    sleep 5
    pids="$(qemu_pids)"
    if [[ -n "${pids}" ]]; then
      # shellcheck disable=SC2086
      kill -9 ${pids} 2>/dev/null || true
      sleep 2
    fi
  fi
  (cd "${AGLIT_LINUX_HOME}" && nohup bin/run-vm >> "${WATCHDOG_LOG_DIR}/run-vm.log" 2>&1 &)
}

ensure_vm_ready() {
  if guest_ssh_ready; then
    if qemu_needs_config_restart; then
      restart_vm
      if ! wait_for_guest_ssh; then
        log "guest SSH did not become ready after VM config restart"
        return 1
      fi
    fi
    return 0
  fi

  if [[ -n "$(qemu_pids)" ]]; then
    log "QEMU process exists but guest SSH is unavailable"
  else
    log "QEMU process is not running"
  fi

  restart_vm
  if ! wait_for_guest_ssh; then
    log "guest SSH did not become ready after VM restart"
    return 1
  fi
}

guest_time_ok() {
  local host_epoch
  host_epoch="$(date -u '+%s')"
  guest_ssh "python3 - ${host_epoch} <<'PY'
import sys
import time
host = int(sys.argv[1])
guest = int(time.time())
if guest < 1760000000 or abs(host - guest) > 30:
    raise SystemExit(1)
PY" >/dev/null 2>&1
}

repair_guest_time() {
  log "repairing guest time sync"
  local host_epoch
  host_epoch="$(date -u '+%s')"
  guest_ssh "sudo date -u -s @${host_epoch} >/dev/null 2>&1 || true; sudo hwclock -w >/dev/null 2>&1 || true; sudo timedatectl set-ntp true >/dev/null 2>&1 || true; sudo systemctl restart systemd-timesyncd >/dev/null 2>&1 || true; timedatectl status >/dev/null 2>&1 || true" >/dev/null 2>&1 || true
  sleep 3
}

ensure_guest_keep_awake() {
  guest_ssh 'sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target >/dev/null 2>&1 || true; sudo mkdir -p /etc/systemd/sleep.conf.d /etc/systemd/logind.conf.d; printf "%s\n" "[Sleep]" "AllowSuspend=no" "AllowHibernation=no" "AllowSuspendThenHibernate=no" "AllowHybridSleep=no" | sudo tee /etc/systemd/sleep.conf.d/10-aglit-managed-no-suspend.conf >/dev/null; printf "%s\n" "[Login]" "IdleAction=ignore" "HandleLidSwitch=ignore" "HandleLidSwitchExternalPower=ignore" "HandleLidSwitchDocked=ignore" "HandlePowerKey=ignore" | sudo tee /etc/systemd/logind.conf.d/10-aglit-managed-no-suspend.conf >/dev/null; systemctl --user mask sleep.target suspend.target hibernate.target hybrid-sleep.target >/dev/null 2>&1 || true; gsettings set org.gnome.desktop.session idle-delay 0 >/dev/null 2>&1 || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type nothing >/dev/null 2>&1 || true; gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-battery-type nothing >/dev/null 2>&1 || true; DISPLAY="${DISPLAY:-:0}" xset s off -dpms s noblank >/dev/null 2>&1 || true; sudo systemctl disable --now gdm.service gdm3.service cups.service cups-browsed.service snap.cups.cupsd.service snap.cups.cups-browsed.service bluetooth.service snapd.service snapd.socket snapd.seeded.service >/dev/null 2>&1 || true' >/dev/null 2>&1 || true
}

local_app_healthy() {
  guest_ssh 'curl -fsS --max-time 5 http://127.0.0.1:49117/health >/dev/null && curl -fsS --max-time 5 http://127.0.0.1:49118/remote-access/api/health >/dev/null' >/dev/null 2>&1
}

tunnel_healthy() {
  guest_ssh 'status="$(curl -fsS --max-time 8 http://127.0.0.1:49117/system/remote-user-access)"; printf "%s" "$status" | grep -q "\"tunnelUrl\":\"[^\" ]"; pgrep -x cloudflared >/dev/null' >/dev/null 2>&1
}

public_alias_healthy() {
  [[ -n "${AGLIT_LINUX_DEVICE_ID}" ]] && curl -fsS --max-time 12 "${PUBLIC_HEALTH_URL}" >/dev/null 2>&1
}

trigger_anywhere_access() {
  [[ -n "${AGLIT_LINUX_DEVICE_ID}" ]] || return 0
  log "triggering Anywhere Access tunnel startup"
  guest_ssh "curl -fsS -X PUT http://127.0.0.1:49117/system/user-settings -H 'content-type: application/json' --data '{\"enableAnywhereAccess\":true,\"isDemoComputer\":true,\"demoModeEnabled\":true,\"toolApprovalMode\":\"intelligent\",\"remoteAccessDeviceId\":\"${AGLIT_LINUX_DEVICE_ID}\",\"remoteAccessDeviceName\":\"${AGLIT_LINUX_DEVICE_NAME}\"}' >/dev/null" >/dev/null 2>&1 || true
}

install_or_restart_app() {
  log "reinstalling/restarting managed Linux app"
  local status=0
  (
    cd "${AGLIT_LINUX_HOME}"
    run_with_timeout "${INSTALL_APP_TIMEOUT_SECONDS}" env \
      AGLIT_LINUX_APP_PATH="${HOST_APP_PATH}" \
      REMOTE_APP_PATH="${REMOTE_APP_PATH}" \
      AGLIT_MANAGED_DEVICE_ID="${AGLIT_LINUX_DEVICE_ID}" \
      AGLIT_MANAGED_DEVICE_NAME="${AGLIT_LINUX_DEVICE_NAME}" \
      AGLIT_MANAGED_WORKSPACE_IDS="${AGLIT_LINUX_WORKSPACE_IDS}" \
      AGLIT_MANAGED_PRIVATE_KEY_PATH="${MANAGED_PRIVATE_KEY_PATH}" \
      AGLIT_LINUX_GUEST_SSH_KEY_PATH="${HOST_GUEST_SSH_KEY_PATH}" \
      AGLIT_LINUX_INSTALL_RUNTIME_DEPS="${AGLIT_LINUX_INSTALL_RUNTIME_DEPS:-0}" \
      AGLIT_LINUX_WAIT_FOR_HEALTH=1 \
      SSH_PORT="${SSH_PORT}" \
      REMOTE_LOG_DIR="${REMOTE_LOG_DIR}" \
      scripts/vm/linux/install-managed-app.sh
  ) || status=$?
  if [[ "${status}" != "0" ]]; then
    if [[ "${status}" == "124" ]]; then
      log "managed Linux app install timed out after ${INSTALL_APP_TIMEOUT_SECONDS}s; restarting VM"
      restart_vm
      wait_for_guest_ssh || true
    else
      log "managed Linux app install failed with status ${status}"
    fi
    return "${status}"
  fi
}

now_epoch() {
  date +%s
}

cooldown_elapsed() {
  local last_epoch="$1"
  local cooldown_seconds="$2"
  local now
  now="$(now_epoch)"
  (( now - last_epoch >= cooldown_seconds ))
}

maybe_repair_app() {
  local reason="$1"
  if cooldown_elapsed "${LAST_APP_REPAIR_EPOCH}" "${APP_REPAIR_COOLDOWN_SECONDS}"; then
    LAST_APP_REPAIR_EPOCH="$(now_epoch)"
    log "${reason}; repairing app"
    install_or_restart_app
    return 0
  fi

  log "${reason}; app repair is cooling down"
  return 1
}

maybe_repair_tunnel() {
  local reason="$1"
  if cooldown_elapsed "${LAST_TUNNEL_REPAIR_EPOCH}" "${TUNNEL_REPAIR_COOLDOWN_SECONDS}"; then
    LAST_TUNNEL_REPAIR_EPOCH="$(now_epoch)"
    log "${reason}; repairing tunnel via app restart"
    install_or_restart_app
    trigger_anywhere_access
    return 0
  fi

  log "${reason}; tunnel repair is cooling down"
  return 1
}

maybe_refresh_public_alias() {
  PUBLIC_ALIAS_FAILURE_COUNT=$((PUBLIC_ALIAS_FAILURE_COUNT + 1))

  if (( PUBLIC_ALIAS_FAILURE_COUNT < PUBLIC_ALIAS_FAILURES_BEFORE_REPAIR )); then
    log "public alias unhealthy (${PUBLIC_ALIAS_FAILURE_COUNT}/${PUBLIC_ALIAS_FAILURES_BEFORE_REPAIR}); local app and tunnel are healthy, leaving guest/app running"
    return 1
  fi

  if cooldown_elapsed "${LAST_PUBLIC_ALIAS_REPAIR_EPOCH}" "${PUBLIC_ALIAS_REPAIR_COOLDOWN_SECONDS}"; then
    LAST_PUBLIC_ALIAS_REPAIR_EPOCH="$(now_epoch)"
    log "public alias unhealthy after ${PUBLIC_ALIAS_FAILURE_COUNT} checks; refreshing Anywhere Access registration without restarting app"
    trigger_anywhere_access
    return 1
  fi

  log "public alias unhealthy after ${PUBLIC_ALIAS_FAILURE_COUNT} checks; public-alias repair is cooling down, leaving guest/app running"
  return 1
}

run_check() {
  ensure_vm_ready

  if ! guest_time_ok; then
    repair_guest_time
  fi

  ensure_guest_keep_awake

  if local_app_healthy; then
    LOCAL_APP_FAILURE_COUNT=0
  else
    LOCAL_APP_FAILURE_COUNT=$((LOCAL_APP_FAILURE_COUNT + 1))
    if (( LOCAL_APP_FAILURE_COUNT < LOCAL_APP_FAILURES_BEFORE_REPAIR )); then
      log "local app health check failed (${LOCAL_APP_FAILURE_COUNT}/${LOCAL_APP_FAILURES_BEFORE_REPAIR}); leaving guest/app running"
      return 1
    fi
    maybe_repair_app "local app health check failed after ${LOCAL_APP_FAILURE_COUNT} checks" || true
    LOCAL_APP_FAILURE_COUNT=0
  fi

  if ! tunnel_healthy; then
    trigger_anywhere_access
    sleep 12
  fi

  if ! tunnel_healthy; then
    maybe_repair_tunnel "tunnel health check failed after Anywhere Access trigger" || true
    sleep 12
  fi

  if public_alias_healthy; then
    PUBLIC_ALIAS_FAILURE_COUNT=0
    log "healthy"
    return 0
  fi

  maybe_refresh_public_alias || true
  return 1
}

main() {
  if ! mkdir "${LOCK_PATH}" 2>/dev/null; then
    log "watchdog already running"
    exit 0
  fi
  trap 'rmdir "${LOCK_PATH}" >/dev/null 2>&1 || true' EXIT

  while true; do
    local status=0
    run_check || status=$?

    if [[ "${WATCHDOG_RUN_ONCE}" == "1" || "${WATCHDOG_RUN_ONCE}" == "true" ]]; then
      return "${status}"
    fi

    sleep "${WATCHDOG_INTERVAL_SECONDS}"
  done
}

main "$@"
