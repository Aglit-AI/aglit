#!/usr/bin/env python3
"""Recover a stalled managed macOS capture service after repeated slow frames."""

import fcntl
import json
import os
import re
import subprocess
import time
from pathlib import Path

SLOW_MS = 4000
SLOW_FRAMES = 3
COOLDOWN_SECONDS = 30 * 60
MAX_NEW_LOG_BYTES = 1024 * 1024
CAPTURE_RE = re.compile(rb"SingleFrameCapture total took (\d+)ms")
PUBLISHER_EVENTS = ("publisher-bootstrap-started {", "publisher-state {")


def publisher_is_closed(log_path: Path) -> bool:
    """Fail closed unless the last publisher lifecycle event says closed."""
    try:
        with log_path.open("rb") as handle:
            handle.seek(max(0, log_path.stat().st_size - MAX_NEW_LOG_BYTES))
            lines = handle.read().decode("utf-8", errors="replace").splitlines()
    except OSError:
        return False
    for line in reversed(lines):
        if "publisher-bootstrap-started {" in line:
            return False
        marker = "publisher-state {"
        if marker not in line:
            continue
        try:
            return json.loads("{" + line.split(marker, 1)[1]).get("state") == "closed"
        except (ValueError, TypeError):
            return False
    return False


def check_once(capture_log: Path, publisher_log: Path, state_path: Path, *, now=None, runner=None):
    now = time.time() if now is None else now
    runner = subprocess.run if runner is None else runner
    state_path.parent.mkdir(parents=True, exist_ok=True)
    lock_path = state_path.with_suffix(".lock")
    with lock_path.open("a+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            state = json.loads(state_path.read_text())
        except (OSError, ValueError):
            state = {}
        try:
            stat = capture_log.stat()
        except OSError:
            return "capture log unavailable"
        identity = f"{stat.st_dev}:{stat.st_ino}"
        offset = int(state.get("offset", stat.st_size))
        if state.get("log_identity") != identity or offset > stat.st_size:
            offset = stat.st_size
            state["slow_count"] = 0
        state["log_identity"] = identity
        if stat.st_size - offset > MAX_NEW_LOG_BYTES:
            offset = stat.st_size
            state["slow_count"] = 0
        with capture_log.open("rb") as handle:
            handle.seek(offset)
            data = handle.read(MAX_NEW_LOG_BYTES)
        complete = data.rfind(b"\n") + 1
        state["offset"] = offset + complete
        for line in data[:complete].splitlines():
            match = CAPTURE_RE.search(line)
            if match:
                duration = int(match.group(1))
                state["slow_count"] = int(state.get("slow_count", 0)) + 1 if duration >= SLOW_MS else 0
                if duration < SLOW_MS and state.pop("awaiting_recovery_sample", False):
                    print(f"replayd recovery confirmed: capture {duration}ms", flush=True)
        result = "no recovery needed"
        if int(state.get("slow_count", 0)) >= SLOW_FRAMES:
            if now - float(state.get("last_attempt", 0)) < COOLDOWN_SECONDS:
                result = "recovery cooling down"
            elif not publisher_is_closed(publisher_log):
                result = "slow capture; waiting for publisher to close"
            else:
                state["last_attempt"] = now
                state["slow_count"] = 0
                target = f"gui/{os.getuid()}/com.apple.replayd"
                completed = runner(
                    ["/bin/launchctl", "kickstart", "-k", target],
                    capture_output=True, text=True, timeout=20, check=False,
                )
                if completed.returncode == 0:
                    state["awaiting_recovery_sample"] = True
                    result = "restarted replayd after repeated slow captures"
                else:
                    result = f"replayd restart failed ({completed.returncode}): {completed.stderr.strip()[:300]}"
        temporary = state_path.with_suffix(".tmp")
        temporary.write_text(json.dumps(state))
        os.replace(temporary, state_path)
        return result


def main():
    home = Path.home()
    log_dir = home / "Library" / "Logs" / "Aglit AI"
    state_path = home / "Library" / "Application Support" / "Aglit AI" / "managed-replayd-watchdog.json"
    try:
        result = check_once(
            log_dir / "screen-capture-helper.log",
            log_dir / "managed-startup.out.log",
            state_path,
        )
    except Exception as error:
        print(f"replayd watchdog error: {error}", flush=True)
        return
    if result != "no recovery needed":
        print(result, flush=True)


if __name__ == "__main__":
    main()
