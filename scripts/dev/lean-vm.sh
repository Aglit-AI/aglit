#!/usr/bin/env bash
set -euo pipefail

stop_screen_sharing=0
stop_managed_app=0
keep_simulator=0
dry_run=0
monitor_only=0
watch_mode=0
interval=10
project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"

usage() {
  cat <<'EOF'
Usage: pnpm run dev:lean-vm -- [options]

Keeps a macOS dev VM in the expected lean state: local dev Aglit plus Chrome,
with packaged managed Aglit left running and stale simulator workers/log probes stopped.
Orphaned iPhone syslog collectors owned by the current user are also stopped.

Options:
  --monitor              Print one non-mutating resource report and exit.
  --watch                Print a non-mutating resource report every interval.
  --interval SECONDS     Watch interval in seconds. Default: 10.
  --stop-screen-sharing  Stop Remote Management / Screen Sharing if sudo permits.
  --stop-managed-app     Stop packaged managed Aglit. Off by default so remote access stays up.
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

positive_integer() {
  case "$1" in
    ''|*[!0-9]*)
      return 1
      ;;
    *)
      [ "$1" -gt 0 ]
      ;;
  esac
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --monitor)
      monitor_only=1
      ;;
    --watch)
      monitor_only=1
      watch_mode=1
      ;;
    --interval)
      if [ "$#" -lt 2 ] || ! positive_integer "$2"; then
        printf 'Expected a positive integer after --interval\n\n' >&2
        usage >&2
        exit 2
      fi
      interval="$2"
      shift
      ;;
    --stop-screen-sharing)
      stop_screen_sharing=1
      ;;
    --stop-managed-app)
      stop_managed_app=1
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

print_host_summary() {
  local cpu_count load_1 load_5 load_15

  printf '\n== Host pressure ==\n'
  printf 'Timestamp: %s\n' "$(date '+%Y-%m-%d %H:%M:%S %Z')"

  cpu_count="$(sysctl -n hw.ncpu 2>/dev/null || printf 'unknown')"
  set -- $(uptime | sed -E 's/.*load averages?: //; s/,//g' 2>/dev/null || true)
  load_1="${1:-unknown}"
  load_5="${2:-unknown}"
  load_15="${3:-unknown}"
  printf 'CPU cores: %s\n' "$cpu_count"
  printf 'Load average: %s %s %s\n' "$load_1" "$load_5" "$load_15"

  if [ "$cpu_count" != "unknown" ] && [ "$load_1" != "unknown" ]; then
    awk -v load="$load_1" -v cores="$cpu_count" 'BEGIN {
      ratio = load / cores
      if (ratio >= 2.0) {
        printf "CPU pressure: HIGH (1m load %.2fx core count)\n", ratio
      } else if (ratio >= 1.0) {
        printf "CPU pressure: elevated (1m load %.2fx core count)\n", ratio
      } else {
        printf "CPU pressure: normal (1m load %.2fx core count)\n", ratio
      }
    }' 2>/dev/null || true
  fi

  if command -v memory_pressure >/dev/null 2>&1; then
    memory_pressure -Q 2>/dev/null | sed -n '1,8p' || true
  fi
}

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
      } else if (command ~ /\/Applications\/Aglit AI\.app|\/Applications\/\.aglit-deploys\//) {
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
      order[1]="iOS Simulator runtime"
      order[2]="Chrome"
      order[3]="Aglit Electron dev"
      order[4]="Packaged managed Aglit"
      order[5]="Node/dev servers"
      order[6]="Screen Sharing"
      order[7]="Other"
      for (i=1; i<=7; i++) {
        key=order[i]
        if (key in sum) {
          printf "%8.1f MB  %4d  %s\n", sum[key]/1024, count[key], key
        }
      }
    }' || true
}

print_top_processes() {
  printf '\n== Top relevant processes ==\n'
  ps axo pid=,pcpu=,rss=,comm= |
    egrep 'CoreSimulator|Simulator|simctl|log stream|Applications/Aglit AI.app|Applications/\.aglit-deploys/|Aglit AI \(Dev\)|Google Chrome|Electron|node|workerd|wrangler|esbuild|vite|Metro|Screen Sharing|screensharingd|RemoteManagement' |
    sort -k2 -nr |
    sed -n '1,40p' || true
}

print_process_presence() {
  printf '\n== Watch targets ==\n'
  ps axo pid=,pcpu=,rss=,comm= | awk '
    function seen(key, label, pid, cpu, rss, command) {
      count[key]++
      total_cpu[key]+=cpu
      total_rss[key]+=rss
      if (sample[key] == "") {
        sample[key]=sprintf("pid=%s cpu=%.1f rss=%.1fMB %s", pid, cpu, rss/1024, command)
      }
      labels[key]=label
    }
    {
      pid=$1
      cpu=$2
      rss=$3
      $1=$2=$3=""
      command=$0
      if (command ~ /CoreSimulator|Library\/Developer\/CoreSimulator|\/Simulator\.app|simctl/) {
        seen("sim", "iOS Simulator", pid, cpu, rss, command)
      }
      if (command ~ /Google Chrome/) {
        seen("chrome", "Chrome", pid, cpu, rss, command)
      }
      if (command ~ /packages\/desktop-app\/\.cache\/dev-electron-dist|Aglit AI \(Dev\)|Electron/) {
        seen("electron", "Aglit Electron dev", pid, cpu, rss, command)
      }
      if (command ~ /\/Applications\/Aglit AI\.app|\/Applications\/\.aglit-deploys\//) {
        seen("packaged", "Packaged Aglit", pid, cpu, rss, command)
      }
      if (command ~ /node|workerd|wrangler|esbuild|vite|Metro/) {
        seen("node", "Node/dev servers", pid, cpu, rss, command)
      }
    }
    END {
      order[1]="sim"
      order[2]="chrome"
      order[3]="electron"
      order[4]="packaged"
      order[5]="node"
      default_label["sim"]="iOS Simulator"
      default_label["chrome"]="Chrome"
      default_label["electron"]="Aglit Electron dev"
      default_label["packaged"]="Packaged Aglit"
      default_label["node"]="Node/dev servers"
      for (i=1; i<=5; i++) {
        key=order[i]
        label=(labels[key] != "" ? labels[key] : default_label[key])
        if (count[key] > 0) {
          printf "present   %5.1f%% CPU  %8.1f MB  %4d  %s\n", total_cpu[key], total_rss[key]/1024, count[key], label
          printf "          sample: %s\n", sample[key]
        } else {
          printf "absent                                      %s\n", label
        }
      }
    }' || true
}

print_monitor_report() {
  print_host_summary
  print_memory_summary 'Process memory by group'
  print_process_presence
  print_top_processes
}

stop_packaged_managed_app() {
  if [ "$stop_managed_app" -eq 0 ]; then
    log 'Leaving packaged managed Aglit running so the remote supervisor and tunnel stay up'
    return
  fi

  local uid
  uid="$(id -u)"
  local audit_log="${HOME}/Library/Logs/Aglit AI/managed-supervisor-watchdog.log"

  log 'Stopping packaged managed Aglit app so it cannot compete with dev Electron'
  run_shell "mkdir -p '${HOME}/Library/Logs/Aglit AI'; printf '%s lean-vm --stop-managed-app requested by pid=%s ppid=%s; booting out without persistent launchctl disable\\n' \"\$(date -u '+%Y-%m-%dT%H:%M:%SZ')\" \"\$\$\" \"\$PPID\" >> '${audit_log}'"
  run_shell "launchctl bootout 'gui/${uid}/ai.aglit.desktop.managed' 2>/dev/null || true"
  run_shell "launchctl bootout 'gui/${uid}' '${HOME}/Library/LaunchAgents/ai.aglit.desktop.managed.plist' 2>/dev/null || true"
  run_shell "launchctl remove ai.aglit.desktop.managed 2>/dev/null || true"
  run_shell "pkill -TERM -f '/Applications/Aglit AI.app|/Applications/.aglit-deploys/' 2>/dev/null || true"
  if [ "$dry_run" -eq 0 ]; then
    sleep 1
  fi
  run_shell "pkill -KILL -f '/Applications/Aglit AI.app|/Applications/.aglit-deploys/' 2>/dev/null || true"
}

stop_stale_probe_processes() {
  local iphone_cleanup="${project_root}/scripts/dev/stop-orphaned-iphone-logs.js"
  if [ -f "$iphone_cleanup" ] && command -v node >/dev/null 2>&1; then
    log 'Stopping orphaned iPhone log collectors; active parented collectors are preserved'
    if [ "$dry_run" -eq 1 ]; then
      node "$iphone_cleanup" --dry-run || log 'iPhone log cleanup could not complete'
    else
      node "$iphone_cleanup" || log 'iPhone log cleanup could not complete'
    fi
  fi

  log 'Stopping stale simulator log streams'
  run_shell "pkill -f 'simctl spawn .* log stream' 2>/dev/null || true"
  run_shell "pkill -f 'log stream --style compact' 2>/dev/null || true"
  run_shell "pkill -f 'log stream --predicate process contains' 2>/dev/null || true"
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

preserve_chrome() {
  log 'Leaving Chrome running; authenticated browser state is never restarted by lean-vm'
}

disable_xcode_source_control_scans() {
  if [ "$(uname -s)" != "Darwin" ]; then
    return
  fi
  if [ "${AGLIT_KEEP_XCODE_SOURCE_CONTROL:-0}" = "1" ]; then
    log 'Enabling Xcode source control because AGLIT_KEEP_XCODE_SOURCE_CONTROL=1'
    run defaults write com.apple.dt.Xcode IDESourceControlEnableSourceControl_10_0 -bool true
    return
  fi

  # Xcode's Git XPC helper repeatedly scans the entire monorepo after generated assets change.
  # This VM uses the Git CLI for source control, so disable only Xcode's integration and leave
  # Git repositories, credentials, and command-line behavior untouched.
  local source_control_enabled
  source_control_enabled="$(
    defaults read com.apple.dt.Xcode IDESourceControlEnableSourceControl_10_0 2>/dev/null ||
      printf '1'
  )"
  if [ "$source_control_enabled" != "0" ]; then
    run defaults write com.apple.dt.Xcode IDESourceControlEnableSourceControl_10_0 -bool false
  fi
  log 'Stopping disposable Xcode Git helpers; the disabled preference is permanent after Xcode restarts'
  run_shell "pkill -KILL -f 'com\.apple\.dt\.Xcode\.sourcecontrol\.Git' 2>/dev/null || true"
}

prune_stale_session_artifacts() {
  local prune_script="${project_root}/scripts/dev/prune-stale-sessions.js"
  if [ ! -f "$prune_script" ]; then
    log 'Session-prune helper is unavailable; skipping stale global session cleanup'
    return
  fi

  log 'Pruning global session artifacts older than the retention window before dev startup'
  if [ "$dry_run" -eq 1 ]; then
    node "$prune_script" --dry-run || true
  else
    node "$prune_script" || true
  fi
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

renice_matching_processes() {
  local nice_value="$1"
  local pattern="$2"
  local label="$3"
  local pids

  pids="$(
    ps axo pid=,command= |
      awk -v pattern="$pattern" '
        $0 ~ pattern {
          print $1
        }' |
      tr '\n' ' '
  )"
  if [ -z "${pids// }" ]; then
    return
  fi

  log "Setting nice ${nice_value} for ${label}: ${pids}"
  if [ "$dry_run" -eq 0 ]; then
    # macOS renice -n is an increment; absolute values keep repeated runs idempotent.
    # Positive nice values are allowed for the current user and reduce contention
    # with the packaged managed app and remote stream encoder.
    renice "$nice_value" -p $pids >/dev/null 2>&1 || true
  fi
}

prioritize_managed_runtime() {
  log 'Applying process priorities: keep packaged Aglit at normal priority, push dev/build/simulator work lower'

  local project_pattern
  project_pattern="$(printf '%s' "$project_root" | sed -e 's/[.[\*^$()+?{}|\\]/\\&/g' -e 's#/#\\/#g')"

  renice_matching_processes 15 "${project_pattern}.*(node|pnpm|vite|esbuild|wrangler|workerd|tsc|expo|xcodebuild)" 'repo dev/build processes'
  renice_matching_processes 15 'node_modules/.bin/(tsc|vite|expo|wrangler)|/opt/homebrew/bin/pnpm exec (tsc|wrangler)' 'package tool runners'
  renice_matching_processes 12 'CoreSimulator|/Simulator\\.app|simctl|xcodebuild' 'simulator and native mobile processes'
  renice_matching_processes 0 '/Applications/Google Chrome\\.app/.*Google Chrome Helper' 'Chrome helper processes'

  local packaged_pids
  packaged_pids="$(
    ps axo pid=,command= |
      grep -E '/Applications/Aglit AI\.app|/Applications/\.aglit-deploys/' |
      awk '{ print $1 }' |
      tr '\n' ' '
  )"
  if [ -n "${packaged_pids// }" ]; then
    log "Keeping packaged Aglit responsive: ${packaged_pids}"
    if [ "$dry_run" -eq 0 ]; then
      kill -CONT $packaged_pids 2>/dev/null || true
      if command -v sudo >/dev/null 2>&1; then
        sudo -n renice 0 -p $packaged_pids >/dev/null 2>&1 ||
          renice 0 -p $packaged_pids >/dev/null 2>&1 || true
      else
        renice 0 -p $packaged_pids >/dev/null 2>&1 || true
      fi
    fi
  fi
}

check_dev_health() {
  printf '\n== Dev endpoint health ==\n'
  for port in 49117 49118 55217 55218 8081; do
    if curl -fsS --max-time 4 "http://localhost:${port}/health" >/dev/null 2>&1; then
      printf 'localhost:%s/health OK\n' "$port"
    elif [ "$port" = "8081" ] && curl -fsS --max-time 4 "http://localhost:${port}/status" >/dev/null 2>&1; then
      printf 'localhost:%s/status OK\n' "$port"
    else
      printf 'localhost:%s not responding\n' "$port"
    fi
  done
}

print_recommendation() {
  cat <<'EOF'

== Recommended steady state ==
VM: Chrome + local Aglit dev. Keep the iOS Simulator shut down except during mobile QA.
Host: Codex + Tart VM. Avoid host Chrome/Screen Sharing unless actively needed.
Preserve Chrome and its authenticated profile; use --stop-screen-sharing when CUA/screenshots are sufficient.
EOF
}

if [ "$monitor_only" -eq 1 ]; then
  if [ "$watch_mode" -eq 1 ]; then
    log "Starting non-mutating monitor; press Ctrl+C to stop. Interval: ${interval}s"
    while true; do
      print_monitor_report
      sleep "$interval"
    done
  fi

  print_monitor_report
  print_recommendation
  exit 0
fi

print_memory_summary 'Before cleanup'
print_top_processes
prioritize_managed_runtime
stop_packaged_managed_app
stop_stale_probe_processes
shutdown_simulators
preserve_chrome
disable_xcode_source_control_scans
prune_stale_session_artifacts
stop_screen_sharing_if_requested
prioritize_managed_runtime
print_memory_summary 'After cleanup'
print_top_processes
check_dev_health
print_recommendation
