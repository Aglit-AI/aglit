#!/usr/bin/env bash
set -euo pipefail

restart_chrome=0
stop_screen_sharing=0
keep_simulator=0
dry_run=0

usage() {
  cat <<'EOF'
Usage: pnpm run dev:lean-vm -- [options]

Keeps a macOS dev VM in the expected lean state: local dev Aglit plus Chrome,
with packaged managed Aglit, stale simulator workers, and log probes stopped.

Options:
  --restart-chrome       Quit and reopen Chrome to clear runaway renderers.
  --stop-screen-sharing  Stop Remote Management / Screen Sharing if sudo permits.
  --keep-simulator       Leave booted iOS simulators running.
  --dry-run              Print actions without changing processes.
  -h, --help             Show this help.
EOF
}

log() {
  printf '[lean-vm] %s\n' "$*"
}

run() {
  log "$*"
  if [ "$dry_run" -eq 0 ]; then
    "$@"
  fi
}

run_shell() {
  log "$*"
  if [ "$dry_run" -eq 0 ]; then
    sh -c "$*"
  fi
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --restart-chrome)
      restart_chrome=1
      ;;
    --stop-screen-sharing)
      stop_screen_sharing=1
      ;;
    --keep-simulator)
      keep_simulator=1
      ;;
    --dry-run)
      dry_run=1
      ;;
    --)
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'Unknown option: %s\n\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

print_memory_summary() {
  local label="$1"

  printf '\n== %s ==\n' "$label"
  sysctl hw.memsize vm.swapusage 2>/dev/null || true
  vm_stat 2>/dev/null | sed -n '1,22p' || true
  ps axo rss=,comm= | awk '
    {
      rss=$1
      $1=""
      command=$0
      if (command ~ /CoreSimulator|Library\/Developer\/CoreSimulator/) {
        key="iOS Simulator runtime"
      } else if (command ~ /Google Chrome/) {
        key="Chrome"
      } else if (command ~ /packages\/desktop-app\/\.cache\/dev-electron-dist|Aglit AI \(Dev\)|Electron/) {
        key="Aglit Electron dev"
      } else if (command ~ /\/Applications\/Aglit AI\.app/) {
        key="Packaged managed Aglit"
      } else if (command ~ /node|workerd|wrangler|esbuild|vite|Metro/) {
        key="Node/dev servers"
      } else if (command ~ /Screen Sharing|screensharingd|ScreensharingAgent|RemoteManagement/) {
        key="Screen Sharing"
      } else {
        key="Other"
      }
      sum[key]+=rss
      count[key]++
    }
    END {
      for (key in sum) {
        printf "%8.1f MB  %4d  %s\n", sum[key]/1024, count[key], key
      }
    }' | sort -nr || true
}

print_top_processes() {
  printf '\n== Top relevant processes ==\n'
  ps axo pid=,pcpu=,rss=,comm= |
    egrep 'CoreSimulator|Simulator|simctl|log stream|osascript|Applications/Aglit AI.app|Google Chrome|Electron|Screen Sharing|screensharingd|RemoteManagement' |
    sort -k2 -nr |
    sed -n '1,40p' || true
}

stop_packaged_managed_app() {
  local uid
  uid="$(id -u)"

  log 'Stopping packaged managed Aglit app so it cannot compete with dev Electron'
  run_shell "launchctl bootout 'gui/${uid}/ai.aglit.desktop.managed' 2>/dev/null || true"
  run_shell "launchctl bootout 'gui/${uid}' '${HOME}/Library/LaunchAgents/ai.aglit.desktop.managed.plist' 2>/dev/null || true"
  run_shell "launchctl remove ai.aglit.desktop.managed 2>/dev/null || true"
  run_shell "pkill -TERM -f '/Applications/Aglit AI.app' 2>/dev/null || true"
  if [ "$dry_run" -eq 0 ]; then
    sleep 1
  fi
  run_shell "pkill -KILL -f '/Applications/Aglit AI.app' 2>/dev/null || true"
}

stop_stale_probe_processes() {
  log 'Stopping stale simulator log streams and long-running AppleScript probes'
  run_shell "pkill -f 'simctl spawn .* log stream' 2>/dev/null || true"
  run_shell "pkill -f 'log stream --style compact' 2>/dev/null || true"
  run_shell "pkill -f 'log stream --predicate process contains' 2>/dev/null || true"
  run_shell "pkill -x osascript 2>/dev/null || true"
}

shutdown_simulators() {
  if [ "$keep_simulator" -eq 1 ]; then
    log 'Keeping iOS simulators running because --keep-simulator was provided'
    return
  fi

  if command -v xcrun >/dev/null 2>&1; then
    log 'Shutting down iOS simulators; boot them only for active mobile QA'
    run_shell "xcrun simctl shutdown all 2>/dev/null || true"
  fi
  run_shell "pkill -TERM -x Simulator 2>/dev/null || true"
}

restart_chrome_if_requested() {
  if [ "$restart_chrome" -eq 0 ]; then
    log 'Leaving Chrome running; pass --restart-chrome to clear runaway renderers'
    return
  fi

  local uid
  uid="$(id -u)"

  log 'Restarting Chrome to clear runaway renderer processes'
  run_shell "pkill -TERM -x 'Google Chrome' 2>/dev/null || true"
  if [ "$dry_run" -eq 0 ]; then
    sleep 2
  fi
  run_shell "pkill -KILL -f '/Applications/Google Chrome.app' 2>/dev/null || true"
  run_shell "open -a 'Google Chrome' 2>/dev/null || launchctl asuser '${uid}' open -a 'Google Chrome' 2>/dev/null || true"
}

stop_screen_sharing_if_requested() {
  if [ "$stop_screen_sharing" -eq 0 ]; then
    log 'Leaving Screen Sharing running; pass --stop-screen-sharing when screenshots/CUA are enough'
    return
  fi

  log 'Stopping Screen Sharing / Remote Management when passwordless sudo permits it'
  if command -v sudo >/dev/null 2>&1; then
    run_shell "sudo -n /System/Library/CoreServices/RemoteManagement/ARDAgent.app/Contents/Resources/kickstart -deactivate -stop 2>/dev/null || true"
    run_shell "sudo -n launchctl disable system/com.apple.screensharing 2>/dev/null || true"
    run_shell "sudo -n launchctl bootout system/com.apple.screensharing 2>/dev/null || true"
  fi
  run_shell "pkill -TERM -f 'Screen Sharing|screensharingd|ScreensharingAgent' 2>/dev/null || true"
}

check_dev_health() {
  printf '\n== Dev endpoint health ==\n'
  for port in 49217 49218; do
    if curl -fsS --max-time 4 "http://localhost:${port}/health" >/dev/null 2>&1; then
      printf 'localhost:%s/health OK\n' "$port"
    else
      printf 'localhost:%s/health not responding\n' "$port"
    fi
  done
}

print_recommendation() {
  cat <<'EOF'

== Recommended steady state ==
VM: Chrome + local Aglit dev. Keep the iOS Simulator shut down except during mobile QA.
Host: Codex + Tart VM. Avoid host Chrome/Screen Sharing unless actively needed.
Use --restart-chrome for pegged Chrome renderers and --stop-screen-sharing when CUA/screenshots are sufficient.
EOF
}

print_memory_summary 'Before cleanup'
print_top_processes
stop_packaged_managed_app
stop_stale_probe_processes
shutdown_simulators
restart_chrome_if_requested
stop_screen_sharing_if_requested
print_memory_summary 'After cleanup'
print_top_processes
check_dev_health
print_recommendation
