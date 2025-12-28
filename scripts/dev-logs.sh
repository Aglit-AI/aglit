#!/bin/bash
# Dump dev logs for LLM analysis
# Usage: pnpm run dev:logs [--tail N] [--errors] [--pane NAME]

LOG_DIR="$HOME/.aglit-ai-dev/logs"
TAIL_LINES=200
ERRORS_ONLY=false
PANE_FILTER=""

# Parse arguments
while [[ $# -gt 0 ]]; do
  case $1 in
    --tail|-n)
      TAIL_LINES="$2"
      shift 2
      ;;
    --errors|-e)
      ERRORS_ONLY=true
      shift
      ;;
    --pane|-p)
      PANE_FILTER="$2"
      shift 2
      ;;
    --snapshot|-s)
      # Capture current tmux pane contents (live snapshot)
      echo "=== LIVE TMUX SNAPSHOT ==="
      echo ""
      for pane in 0 1 2 3; do
        case $pane in
          0) name="DESKTOP" ;;
          1) name="PUBLIC-API" ;;
          2) name="WEB" ;;
          3) name="MOBILE" ;;
        esac
        echo "### $name (pane $pane) ###"
        tmux capture-pane -t "aglit-dev:0.$pane" -p -S -100 2>/dev/null || echo "(pane not available)"
        echo ""
      done
      exit 0
      ;;
    --help|-h)
      echo "Usage: pnpm run dev:logs [OPTIONS]"
      echo ""
      echo "Options:"
      echo "  --tail, -n N     Show last N lines per log (default: 200)"
      echo "  --errors, -e     Show only error lines"
      echo "  --pane, -p NAME  Show only specific pane (desktop|api|web|mobile)"
      echo "  --snapshot, -s   Live snapshot of current tmux panes"
      echo "  --help, -h       Show this help"
      exit 0
      ;;
    *)
      shift
      ;;
  esac
done

# Function to print a log section
print_log() {
  local name="$1"
  local file="$2"

  if [[ -n "$PANE_FILTER" ]] && [[ "$name" != *"$PANE_FILTER"* ]]; then
    return
  fi

  echo "================================================================================"
  echo "=== $name ==="
  echo "================================================================================"

  if [[ ! -f "$file" ]]; then
    echo "(no log file found)"
    echo ""
    return
  fi

  if $ERRORS_ONLY; then
    # Filter for common error patterns
    tail -n "$TAIL_LINES" "$file" | grep -iE "(error|fail|exception|warn|ERR!|TypeError|SyntaxError|ReferenceError|Cannot|ENOENT|EACCES|refused)" || echo "(no errors found)"
  else
    tail -n "$TAIL_LINES" "$file"
  fi

  echo ""
}

echo "Dev Logs - Last $TAIL_LINES lines per service"
echo "Generated at: $(date)"
echo ""

print_log "DESKTOP" "$LOG_DIR/dev-desktop.log"
print_log "PUBLIC-API" "$LOG_DIR/dev-public-api.log"
print_log "WEB" "$LOG_DIR/dev-web.log"
print_log "MOBILE" "$LOG_DIR/dev-mobile.log"
