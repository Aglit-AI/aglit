#!/usr/bin/env bash
# Install a user-space CPython on a managed Mac physical host.
# Managed bootstrap and Tart fanout must not invoke /usr/bin/python3 when
# Xcode Command Line Tools are missing: that stub pops a GUI installer and fails.
set -euo pipefail

PYTHON_VERSION="${AGLIT_MANAGED_MAC_HOST_PYTHON_VERSION:-3.12.13}"
STANDALONE_RELEASE="${AGLIT_MANAGED_MAC_HOST_PYTHON_RELEASE:-20260303}"
PREFIX="${HOME}/.local/opt/python-3.12"
LINK="${HOME}/.local/bin/python3"

python_usable() {
  local bin="$1"
  local out
  [[ -x "$bin" ]] || return 1
  case "$bin" in
    /usr/bin/python3 | /usr/bin/python)
      xcode-select -p >/dev/null 2>&1 || return 1
      ;;
  esac
  out="$("$bin" -c 'import ssl,sys; print("%s.%s" % sys.version_info[:2])' 2>/dev/null)" || return 1
  [[ "$out" == 3.* ]]
}

if python_usable "$LINK"; then
  echo "Managed host python already usable: $LINK ($("$LINK" -V 2>&1))"
  exit 0
fi

for candidate in \
  "${HOME}/.local/opt/python-3.12/bin/python3" \
  /opt/homebrew/bin/python3 \
  /usr/local/bin/python3; do
  if python_usable "$candidate"; then
    mkdir -p "${HOME}/.local/bin"
    ln -sfn "$candidate" "$LINK"
    echo "Linked managed host python: $LINK -> $candidate"
    exit 0
  fi
done

arch="$(uname -m)"
case "$arch" in
  arm64) triple="aarch64-apple-darwin" ;;
  x86_64) triple="x86_64-apple-darwin" ;;
  *)
    echo "Unsupported managed Mac host architecture for standalone python: $arch" >&2
    exit 1
    ;;
esac

filename="cpython-${PYTHON_VERSION}+${STANDALONE_RELEASE}-${triple}-install_only_stripped.tar.gz"
url="https://github.com/astral-sh/python-build-standalone/releases/download/${STANDALONE_RELEASE}/${filename}"
workdir="$(mktemp -d "${TMPDIR:-/tmp}/aglit-host-python.XXXXXX")"
cleanup() { rm -rf "$workdir"; }
trap cleanup EXIT

echo "Installing user-space CPython ${PYTHON_VERSION} for managed Mac host bootstrap (no Xcode CLT)..."
curl -fL --retry 3 --retry-delay 2 -o "${workdir}/${filename}" "$url"
tar -xzf "${workdir}/${filename}" -C "$workdir"
if [[ ! -x "${workdir}/python/bin/python3" ]]; then
  echo "Standalone python archive did not contain python/bin/python3" >&2
  exit 1
fi

mkdir -p "${HOME}/.local/opt" "${HOME}/.local/bin"
rm -rf "$PREFIX"
mv "${workdir}/python" "$PREFIX"
if command -v xattr >/dev/null 2>&1; then
  xattr -dr com.apple.quarantine "$PREFIX" >/dev/null 2>&1 || true
fi
ln -sfn "${PREFIX}/bin/python3" "$LINK"

if ! python_usable "$LINK"; then
  echo "Installed $LINK but it is not a usable Python 3 interpreter" >&2
  exit 1
fi
echo "Installed managed host python: $LINK ($("$LINK" -V 2>&1))"
