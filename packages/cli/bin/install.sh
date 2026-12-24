#!/bin/sh

set -eu
install_aglit() {
  channel=${1:-production}
  case "$channel" in
    production) shared_tag=latest; command=aglit ;;
    staging) shared_tag=staging; command=aglit-staging ;;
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
            printf '%s\n' 'Aglit Computer Use requires macOS 12 or later.' >&2
            return 1
          elif [ "$product" -lt 14 ]; then
            printf '%s\n' 'The CLI can install on this Mac. Remote Control requires macOS 14 or later.' >&2
          fi ;;
      esac
      # A translated Terminal reports x86_64 on Apple silicon.
      if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || :)" = 1 ]; then cpu=arm64; fi
      case "$cpu" in
        x64|arm64) tag=$shared_tag-darwin-$cpu ;;
        *) reason=UNSUPPORTED_ARCH; printf '%s\n' 'Aglit requires a 64-bit Mac.' >&2; return 1 ;;
      esac ;;
    Linux)
      family=linux
      tag=$shared_tag-linux-$cpu
      kernel=$(uname -r)
      case "${kernel%%.*}" in [1-9]|[1-9][0-9]) major=kernel_${kernel%%.*} ;; esac
      if [ "$cpu" != x64 ] && [ "$cpu" != arm64 ]; then
        reason=UNSUPPORTED_ARCH
        printf '%s\n' 'Aglit Computer Use on Linux requires an x86-64 or ARM64 (aarch64) computer.' >&2
        return 1
      fi
      # The official Node.js builds Aglit downloads link against glibc 2.28 or later.
      if ldd --version 2>&1 | grep -qi musl; then
        reason=UNSUPPORTED_OS
        printf '%s\n' 'Aglit Computer Use on Linux requires a glibc distribution (for example Debian, Ubuntu or Fedora), not musl.' >&2
        return 1
      fi ;;
    *)
      reason=UNSUPPORTED_OS
      printf '%s\n' 'Public releases are available for Apple silicon Macs and Windows x64 PCs.' >&2
      return 1 ;;
  esac
  # Preview platforms require their own release. Avoid downloading Node
  # or touching an existing installation when the tag is absent.
  if [ "$family" = linux ] || [ "$cpu" = x64 ]; then
    if [ "$(curl -sS --proto '=https' --max-time 20 -o /dev/null -w '%{http_code}' "https://registry.npmjs.org/@aglit-ai%2fcli/$tag" 2>/dev/null || :)" = 404 ]; then
      reason=UNSUPPORTED_OS
      preview='Intel Macs'
      if [ "$family" = linux ]; then preview=Linux; fi
      printf 'Aglit for %s is not available yet on the %s channel.\n' "$preview" "$channel" >&2
      return 1
    fi
  fi
  stage=TERMINAL
  if ! ( : </dev/tty ) 2>/dev/null; then
    printf '%s\n' 'Run the Aglit installer in an interactive terminal.' >&2
    return 1
  fi
  stage=FOLDER
  umask 077
  if [ "$family" = linux ]; then
    printf '%s\n' 'Installing Aglit for this Linux computer. Keep this terminal open while setup downloads.' >&2
    # Screen control needs an X11 session (Xorg or Xvfb). Wayland sessions can
    # only reach X11 apps through Xwayland. Missing tools are reported, not installed.
    if [ "${XDG_SESSION_TYPE:-}" = wayland ]; then
      printf '%s\n' 'Note: this is a Wayland session. Aglit screen control currently needs an X11 session; choose "Xorg" at login.' >&2
    fi
    missing=
    for tool in xdotool wmctrl xrandr; do
      command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"
    done
    if [ -n "$missing" ]; then
      printf 'Note: install%s for screen control (Debian/Ubuntu: sudo apt install xdotool wmctrl x11-xserver-utils).\n' "$missing" >&2
    fi
    root="${XDG_DATA_HOME:-$HOME/.local/share}/Aglit CLI/$channel"
  else
    printf '%s\n' 'Installing Aglit for this Mac. Keep Terminal open while setup downloads.' >&2
    root="$HOME/Library/Application Support/Aglit CLI/$channel"
  fi
  case "$root" in /*) ;; *) printf '%s\n' 'XDG_DATA_HOME must be an absolute path.' >&2; return 1 ;; esac
  bin="$HOME/.local/bin"
  mkdir -p "$root" "$bin"
  work=$(mktemp -d "$root/install.XXXXXXXX")
  stage=NODE
  version=22.23.5
  node="$root/node-$version"
  if [ "$family-$cpu" = macos-x64 ]; then node="$node-x64"; fi
  if [ ! -x "$node" ]; then
    printf '%s\n' 'Downloading and verifying the tools Aglit needs…' >&2
    # Checksums are pinned from https://nodejs.org/dist/v$version/SHASUMS256.txt.
    case "$family-$cpu" in
      macos-x64) target=darwin-x64; digest=c53383238206b9ae4db23c5d8a63645e2e753bec8ab51a49cc81939aa64e9422 ;;
      macos-arm64) target=darwin-arm64; digest=e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d ;;
      linux-x64) target=linux-x64; digest=c54118104acc524633b5abe106bbf44a53126ec8b4e5fa105cb92b5d7de8a1a1 ;;
      linux-arm64) target=linux-arm64; digest=8bd3dc69eee8f3f226315a80d7d1d4faccf217a4c8fae500168ac2e38f3bdba3 ;;
      *) reason=UNSUPPORTED_ARCH; return 1 ;;
    esac
    archive="node-v$version-$target.tar.gz"
    curl -fsSL --proto '=https' --retry 2 -o "$work/$archive" "https://nodejs.org/dist/v$version/$archive"
    if [ "$family" = linux ]; then
      (cd "$work" && printf '%s  %s\n' "$digest" "$archive" | sha256sum -c - >/dev/null)
      tar -xzOf "$work/$archive" "node-v$version-$target/bin/node" >"$work/node"
    else
      (cd "$work" && printf '%s  %s\n' "$digest" "$archive" | /usr/bin/shasum -a 256 -c -)
      /usr/bin/tar -xzOf "$work/$archive" "node-v$version-$target/bin/node" >"$work/node"
    fi
    chmod 700 "$work/node"
    mv -f "$work/node" "$node"
  fi
  printf '%s\n' 'Getting the Aglit command and starting guided setup…' >&2
  stage=RELEASE
  origin=https://unpkg.com/@aglit-ai/cli
  marker='(^|[;,}])((if[[:space:]]*\(require\.main[[:space:]]*===[[:space:]]*module\)[[:space:]]*)|(require\.main[[:space:]]*===[[:space:]]*module[[:space:]]*&&[[:space:]]*))[A-Za-z_$][A-Za-z0-9_$]*\(process\.argv\[2\],[[:space:]]*process\.argv\[3\]\)\.catch\('
  # The release step writes this package's exact version and the SHA-256 of its
  # src/runtime-download.cjs here. Both are empty in an unreleased copy. Staging
  # shares the production installer, so its bootstrap still follows the tag.
  bootstrap_version=''
  bootstrap_sha256=''
  if [ "$channel" = production ] && [ -n "$bootstrap_version" ] && [ -n "$bootstrap_sha256" ]; then
    curl -fsSL --proto '=https' --retry 2 -o "$work/bootstrap.cjs" "$origin@$bootstrap_version/src/runtime-download.cjs"
    if [ "$family" = linux ]; then
      actual=$(sha256sum <"$work/bootstrap.cjs")
    else
      actual=$(/usr/bin/shasum -a 256 <"$work/bootstrap.cjs")
    fi
    actual=${actual%% *}
    if [ "$actual" != "$bootstrap_sha256" ]; then
      reason=INTEGRITY
      printf 'The Aglit setup script for release %s differs from its checksum (expected %s, got %s). Nothing was run.\n' \
        "$bootstrap_version" "$bootstrap_sha256" "$actual" >&2
      return 1
    fi
  elif ! curl -fsSL --proto '=https' --retry 2 -o "$work/bootstrap.cjs" "$origin@$tag/src/runtime-download.cjs" ||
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
  if [ "$family" = linux ]; then
    # The root is resolved now (XDG_DATA_HOME may differ in later shells); quote it for sh.
    quoted=$(printf '%s' "$root" | sed "s/'/'\\\\''/g")
    printf '#!/bin/sh\nexec '"'"'%s/node-%s'"'"' '"'"'%s/%s.cjs'"'"' "$@"\n' "$quoted" "$version" "$quoted" "$command" >"$work/command"
  else
    cat >"$work/command" <<AGLIT_COMMAND
#!/bin/sh
exec "\$HOME/Library/Application Support/Aglit CLI/$channel/${node##*/}" "\$HOME/Library/Application Support/Aglit CLI/$channel/$command.cjs" "\$@"
AGLIT_COMMAND
  fi
  chmod 755 "$work/command"
  mv -f "$work/command" "$bin/$command"
  case ":$PATH:" in
    *":$bin:"*) ;;
    *)
      case "${SHELL##*/}" in
        zsh) profile="${ZDOTDIR:-$HOME}/.zshrc" ;;
        bash) if [ "$family" = linux ]; then profile="$HOME/.bashrc"; else profile="$HOME/.bash_profile"; fi ;;
        *) if [ "$family" = linux ]; then profile="$HOME/.profile"; else profile=; fi ;;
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
