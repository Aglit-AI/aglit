#!/bin/sh
# aglit-dev for a team Mac that has no Dev runtime of its own (Brian, Milly, Miki).
#
# Dev runs on Agle (and Mike). This forwards every aglit-dev command to Agle's Dev
# runtime over Aglit SSH from this Mac's Staging app, so an agent here can list, send
# and wait on Dev chats exactly as on Agle:
#     aglit-dev chats send --employee EMPLOYEE_ID --model MODEL --file prompt.md
# `aglit-dev console` opens the Dev Console in this Mac's Chrome, the profile agents
# drive. That profile keeps its own Dev sign-in (email code from the team inbox the
# first time); this command does not sign it in.
# Install: copy to ~/.local/bin/aglit-dev and chmod 700. Source: scripts/dev/aglit-dev-remote.sh
set -eu
agle="${AGLIT_DEV_HOST_DEVICE:-8be24723-a29f-4067-b952-2bc195a435e7}"
if [ "${1:-}" = console ]; then
  shift; query=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --employee) query="${query}${query:+&}employeeId=$2"; shift 2;;
      --device) query="${query}${query:+&}deviceId=$2"; shift 2;;
      *) shift;;
    esac
  done
  case "$query" in *[!A-Za-z0-9=\&._:-]*) echo "Provide exact --employee and --device IDs." >&2; exit 1;; esac
  url="https://console.dev.aglit.ai/chats${query:+?$query}"
  if [ -d "/Applications/Google Chrome.app" ]; then open -a "Google Chrome" "$url"; browser=chrome; else open "$url"; browser=default; fi
  printf '{\n  "opened": true,\n  "url": "%s",\n  "browser": "%s",\n  "signed_in": null,\n  "next": "If the page shows Sign in, use Email with the team account and the code from the team inbox; the session then stays in this Chrome profile."\n}\n' "$url" "$browser"
  exit 0
fi
quote() { printf "'%s'" "$(printf %s "$1" | sed "s/'/'\\\\''/g")"; }
command="PATH=\$HOME/.local/bin:/opt/homebrew/bin:\$PATH aglit-dev"
while [ $# -gt 0 ]; do
  if [ "$1" = --file ] && [ $# -ge 2 ]; then
    # The file is on this Mac; send its text.
    [ -f "$2" ] || { echo "No such file: $2" >&2; exit 1; }
    command="$command --message $(quote "$(cat "$2")")"; shift 2
  else command="$command $(quote "$1")"; shift
  fi
done
exec aglit-staging ssh "$agle" --command "$command"
