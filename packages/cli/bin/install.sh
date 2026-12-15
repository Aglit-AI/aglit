#!/bin/sh

set -eu
install_aglit() {
  channel=${1:-production}
  case "$channel" in
    production) tag=latest-darwin-arm64; shared_tag=latest; command=aglit ;;
    staging) tag=staging-darwin-arm64; shared_tag=staging; command=aglit-staging ;;
    *) printf '%s\n' 'Choose production or staging.' >&2; return 1 ;;
  esac
  family=other major=unknown cpu=other stage=PLATFORM reason=FAILED
  site=https://aglit.ai
  if [ "$channel" = staging ]; then site=https://staging.aglit.ai; fi
  finish_install() {
    status=$?
    if [ "$status" -ne 0 ] && [ -n "$stage" ]; then
      printf '[AGLIT-%s-%s] Optional setup help (shares code, OS version and CPU type with Google Analytics only if you allow analytics):\n%s/download/#setup=%s.%s.%s.%s.%s\n' \
        "$stage" "$reason" "$site" "$family" "$major" "$cpu" "$stage" "$reason" >&2
    fi
    if [ -n "$work" ]; then rm -rf "$work"; fi
  }
  work=
  trap finish_install EXIT
  trap 'stage=; exit 1' HUP INT TERM
  case "$(uname -m)" in
    x86_64) cpu=x64 ;;
    aarch64|arm64) cpu=arm64 ;;
    i?86) cpu=x86 ;;
  esac
  case "$(uname -s)" in
    Darwin)
      family=macos
      version=$(SYSTEM_VERSION_COMPAT=0 /usr/bin/sw_vers -productVersion 2>/dev/null || :)
      product=${version%%.*}
      case "$product" in
        [1-9]|[1-9][0-9])
          major=mac_$product
          if [ "$product" -lt 12 ]; then
            reason=UNSUPPORTED_OS
            printf '%s\n' 'Aglit Computer Use requires macOS 12 or later on an Apple silicon Mac.' >&2
            return 1
          fi ;;
      esac
      if [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" != 1 ]; then
        reason=UNSUPPORTED_ARCH
        printf '%s\n' 'Aglit Computer Use requires an Apple silicon Mac or a Windows x64 PC.' >&2
        return 1
      fi
      cpu=arm64 ;;
    *)
      if [ "$(uname -s)" = Linux ]; then
        family=linux
        kernel=$(uname -r)
        case "${kernel%%.*}" in [1-9]|[1-9][0-9]) major=kernel_${kernel%%.*} ;; esac
      fi
      reason=UNSUPPORTED_OS
      printf '%s\n' 'Aglit Computer Use currently requires an Apple silicon Mac or a Windows x64 PC.' >&2
      return 1 ;;
  esac
  stage=TERMINAL
  if ! ( : </dev/tty ) 2>/dev/null; then
    printf '%s\n' 'Run the Aglit installer in an interactive terminal.' >&2
    return 1
  fi
  stage=FOLDER
  umask 077
  printf '%s\n' 'Installing Aglit for this Mac. Keep Terminal open while setup downloads.' >&2
  root="$HOME/Library/Application Support/Aglit CLI/$channel"
  bin="$HOME/.local/bin"
  mkdir -p "$root" "$bin"
  work=$(mktemp -d "$root/install.XXXXXXXX")
  stage=NODE
  version=22.23.5
  node="$root/node-$version"
  if [ ! -x "$node" ]; then
    printf '%s\n' 'Downloading and verifying the tools Aglit needs…' >&2
    archive="node-v$version-darwin-arm64.tar.gz"
    curl -fsSL --proto '=https' --retry 2 -o "$work/$archive" "https://nodejs.org/dist/v$version/$archive"
    (cd "$work" && printf '%s  %s\n' 'e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d' "$archive" | /usr/bin/shasum -a 256 -c -)
    /usr/bin/tar -xzOf "$work/$archive" "node-v$version-darwin-arm64/bin/node" >"$work/node"
    chmod 700 "$work/node"
    mv -f "$work/node" "$node"
  fi
  printf '%s\n' 'Getting the Aglit command and starting guided setup…' >&2
  stage=RELEASE
  origin=https://unpkg.com/@aglit-ai/cli
  marker='(^|[;,}])((if[[:space:]]*\(require\.main[[:space:]]*===[[:space:]]*module\)[[:space:]]*)|(require\.main[[:space:]]*===[[:space:]]*module[[:space:]]*&&[[:space:]]*))[A-Za-z_$][A-Za-z0-9_$]*\(process\.argv\[2\],[[:space:]]*process\.argv\[3\]\)\.catch\('
  if ! curl -fsSL --proto '=https' --retry 2 -o "$work/bootstrap.cjs" "$origin@$tag/src/runtime-download.cjs" ||
      ! grep -Eq "$marker" "$work/bootstrap.cjs"; then
    curl -fsSL --proto '=https' --retry 2 -o "$work/bootstrap.cjs" "$origin@$shared_tag/src/runtime-download.cjs"
  fi
  if ! grep -Eq "$marker" "$work/bootstrap.cjs" 2>/dev/null; then
    printf '%s\n' 'The selected release does not include the terminal installer yet.' >&2
    return 1
  fi
  stage=HANDOFF
  if "$node" "$work/bootstrap.cjs" "$root" "$channel" </dev/tty >&2; then
    result=0
    stage=LAUNCHER
  else
    result=$?
    stage=
    if [ "$result" -eq 126 ] || [ "$result" -eq 127 ]; then stage=HANDOFF; fi
  fi
  if [ ! -f "$root/$command.cjs" ]; then
    printf '%s\n' 'Aglit could not install the command. Check your connection and run the installer again.' >&2
    return 1
  fi
  cat >"$work/command" <<AGLIT_COMMAND
#!/bin/sh
exec "\$HOME/Library/Application Support/Aglit CLI/$channel/node-$version" "\$HOME/Library/Application Support/Aglit CLI/$channel/$command.cjs" "\$@"
AGLIT_COMMAND
  chmod 755 "$work/command"
  mv -f "$work/command" "$bin/$command"
  case ":$PATH:" in
    *":$bin:"*) ;;
    *)
      case "${SHELL##*/}" in
        zsh) profile="${ZDOTDIR:-$HOME}/.zshrc" ;;
        bash) profile="$HOME/.bash_profile" ;;
        *) profile= ;;
      esac
      if [ -n "$profile" ]; then
        line='export PATH="$HOME/.local/bin:$PATH"'
        if ! grep -Fqx "$line" "$profile" 2>/dev/null; then
          printf '\n%s\n' "$line" >>"$profile"
        fi
      fi
      printf 'Open a new Terminal window to use %s, or run "$HOME/.local/bin/%s" here.\n' "$command" "$command" >&2
      ;;
  esac
  if [ "$result" -ne 0 ]; then
    printf 'Setup did not finish. To resume in this window, run "$HOME/.local/bin/%s" init\n' "$command" >&2
  fi
  return "$result"
}
install_aglit "$@"
