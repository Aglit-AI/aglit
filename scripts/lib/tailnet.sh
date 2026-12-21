# Source this file: resolves the fleet's Tailscale MagicDNS suffix at run time.
#   . "$(dirname "$0")/../lib/tailnet.sh"; host=$(tailnet_host mike) || exit 1
# Order: AGLIT_TAILNET_SUFFIX, then `tailscale status --json` .MagicDNSSuffix.
# Same contract as scripts/lib/tailnet.cjs.
tailnet_suffix() {
  _tn_value=${AGLIT_TAILNET_SUFFIX:-}
  if [ -z "$_tn_value" ]; then
    for _tn_cli in tailscale /Applications/Tailscale.app/Contents/MacOS/Tailscale; do
      _tn_value=$("$_tn_cli" status --json 2>/dev/null | python3 -c 'import json,sys;print(json.load(sys.stdin).get("MagicDNSSuffix") or "")' 2>/dev/null) || _tn_value=
      [ -n "$_tn_value" ] && break
    done
  fi
  _tn_value=$(printf '%s' "$_tn_value" | tr 'A-Z' 'a-z' | sed 's/^\.*//; s/\.*$//')
  case "$_tn_value" in
    *[!a-z0-9.-]*|'') ;;
    *.ts.net) printf '%s\n' "$_tn_value"; return 0 ;;
  esac
  echo "Tailnet suffix unavailable: set AGLIT_TAILNET_SUFFIX (<tailnet>.ts.net) or make 'tailscale status --json' work" >&2
  return 1
}
tailnet_host() { _tn_suffix=$(tailnet_suffix) || return 1; printf '%s.%s\n' "$1" "$_tn_suffix"; }
