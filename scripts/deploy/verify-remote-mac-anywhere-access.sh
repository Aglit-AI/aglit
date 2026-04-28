#!/usr/bin/env bash

set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/deploy/verify-remote-mac-anywhere-access.sh \
    --host <ssh-host> \
    --device-id <stable-device-id> \
    --workspace-auth-url <url> [--workspace-auth-url <url> ...]

Verify that a shared remote Mac is healthy for Anywhere Access and vanity workspace auth.

Checks performed:
  1. SSH into the remote host and verify the remote-access server port is reachable.
  2. Probe the remote-access server workspace auth route directly on the host and ensure it returns JSON.
  3. Probe each vanity workspace auth URL locally and ensure the result is JSON with an HTTP
     status of 200 or 401. HTML error pages, 404s, and 502s fail the check.

Options:
  --host <ssh-host>                  Required SSH destination, for example aglit@host
  --device-id <stable-device-id>     Required stable device ID used by vanity routing
  --workspace-auth-url <url>         Required, repeatable vanity workspace auth URL
  --remote-port <port>               Remote access server port on the host
                                     Default: 49118
  --vanity-timeout-seconds <n>       Seconds to wait for vanity auth routes to settle
                                     Default: 120
  --help                             Show this help

Example:
  scripts/deploy/verify-remote-mac-anywhere-access.sh \
    --host allen@aglit.ai \
    --device-id 8430af16469281ea \
    --workspace-auth-url 'https://xai.aglit.ai/remote-access/workspaces/api/chats/auth?workspaceId=aglref_46fb942c6f30c888a746928b04a33b7a&deviceId=8430af16469281ea' \
    --workspace-auth-url 'https://meridian.aglit.ai/remote-access/workspaces/api/chats/auth?workspaceId=aglref_5f8c08585cbc4ba986391f82d2c78a07&deviceId=8430af16469281ea'
EOF
}

HOST=""
DEVICE_ID=""
REMOTE_PORT="49118"
VANITY_TIMEOUT_SECONDS="120"
WORKSPACE_AUTH_URLS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --host)
      HOST="${2:-}"
      shift 2
      ;;
    --device-id)
      DEVICE_ID="${2:-}"
      shift 2
      ;;
    --workspace-auth-url)
      WORKSPACE_AUTH_URLS+=("${2:-}")
      shift 2
      ;;
    --remote-port)
      REMOTE_PORT="${2:-}"
      shift 2
      ;;
    --vanity-timeout-seconds)
      VANITY_TIMEOUT_SECONDS="${2:-}"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ -z "$HOST" || -z "$DEVICE_ID" || ${#WORKSPACE_AUTH_URLS[@]} -eq 0 ]]; then
  echo "--host, --device-id, and at least one --workspace-auth-url are required" >&2
  usage >&2
  exit 1
fi

if ! [[ "$REMOTE_PORT" =~ ^[0-9]+$ ]]; then
  echo "--remote-port must be an integer" >&2
  exit 1
fi

if ! [[ "$VANITY_TIMEOUT_SECONDS" =~ ^[0-9]+$ ]]; then
  echo "--vanity-timeout-seconds must be an integer" >&2
  exit 1
fi

echo "Verifying remote-access server on $HOST:$REMOTE_PORT for device $DEVICE_ID"

ssh "$HOST" "python3 - <<'PY' '$REMOTE_PORT'
import json
import socket
import sys
import urllib.error
import urllib.request

port = int(sys.argv[1])
sock = socket.socket()
sock.settimeout(3)
try:
    sock.connect(('127.0.0.1', port))
finally:
    sock.close()

probe_url = f'http://127.0.0.1:{port}/remote-access/workspaces/api/chats/auth?workspaceId=aglref_probe&deviceId=probe-device'
req = urllib.request.Request(probe_url)
try:
    with urllib.request.urlopen(req, timeout=10) as response:
        body = response.read().decode()
        status = response.status
except urllib.error.HTTPError as error:
    body = error.read().decode()
    status = error.code

try:
    parsed = json.loads(body)
except Exception as exc:
    raise SystemExit(f'remote-access server returned non-JSON response on port {port}: status={status} body={body[:300]!r}') from exc

print(json.dumps({
    'status': status,
    'keys': sorted(parsed.keys())[:10],
}, indent=2))
PY"

for vanity_url in "${WORKSPACE_AUTH_URLS[@]}"; do
  echo "Verifying vanity workspace auth URL: $vanity_url"
  python3 - <<'PY' "$vanity_url" "$VANITY_TIMEOUT_SECONDS"
import json
import time
import sys
import urllib.error
import urllib.request

url = sys.argv[1]
timeout_s = int(sys.argv[2])
deadline = time.time() + timeout_s
last_error = 'unknown'

while time.time() < deadline:
    req = urllib.request.Request(
        url,
        headers={
            'Accept': 'application/json',
            # Cloudflare occasionally classifies urllib's default UA differently than a browser.
            'User-Agent': 'Mozilla/5.0 (compatible; AglitRemoteVerify/1.0; +https://app.aglit.ai)',
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            body = response.read().decode()
            status = response.status
    except urllib.error.HTTPError as error:
        body = error.read().decode()
        status = error.code
    except Exception as exc:
        last_error = f'request failed: {exc!r}'
        time.sleep(5)
        continue

    try:
        parsed = json.loads(body)
    except Exception:
        last_error = f'non-JSON response: status={status} body={body[:300]!r}'
        time.sleep(5)
        continue

    if status not in (200, 401, 403):
        last_error = f'unhealthy status={status} body={body[:300]!r}'
        time.sleep(5)
        continue

    if 'Cannot GET' in body or 'error code: 1010' in body.lower():
        last_error = f'edge/html failure: status={status} body={body[:300]!r}'
        time.sleep(5)
        continue

    if parsed.get('error') == 'tunnel_unreachable':
        last_error = f'tunnel still warming: status={status} body={body[:300]!r}'
        time.sleep(5)
        continue

    print(json.dumps({
        'status': status,
        'authMode': parsed.get('authMode'),
        'deviceId': parsed.get('deviceId'),
        'availableDevices': len(parsed.get('availableDevices') or []),
    }, indent=2))
    sys.exit(0)

raise SystemExit(f'vanity URL unhealthy after {timeout_s}s: {last_error}')
PY
done

echo "Anywhere Access verification passed."
