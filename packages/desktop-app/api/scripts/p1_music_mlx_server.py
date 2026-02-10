#!/usr/bin/env python3
"""
Long-lived MLX runner for p1_music (ACE-Step).

Why this exists:
- `p1_music_mlx_runner.py` can run as a one-shot script, but it still has to load multi-GB
  weights and torch-side encoders. Keeping a warm process is the only way to hit steady-state
  latencies that feel "MLX fast".

Protocol:
- Reads newline-delimited JSON on stdin.
- Each line must be: {"request": "/abs/path/to/request.json"}
- Writes exactly one JSON line to stdout per request (success or error).
- All logs/progress go to stderr.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description="Warm MLX server for p1_music.")
    parser.add_argument(
        "--runtime-path",
        required=True,
        help="ACE-Step runtime root (contains acestep/). Used to validate incoming requests.",
    )
    args = parser.parse_args()

    runtime_path = str(Path(args.runtime_path).expanduser().resolve())

    # HuggingFace tokenizers + subprocess (ffmpeg/afconvert) in a long-lived server can
    # deadlock unless parallelism is disabled. This server frequently spawns subprocesses
    # for audio decode/clip while also using tokenizers for prompt embedding.
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

    # Import runner from the app repo (this script sits next to it).
    # Runner handles sys.path injection for the ACE-Step runtime and MLX port modules.
    from p1_music_mlx_runner import run_payload  # pylint: disable=import-error,import-outside-toplevel

    for raw in sys.stdin:
        line = (raw or "").strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
            request_path = str(msg.get("request") or "").strip()
            if not request_path:
                raise ValueError("missing request path (expected {'request': '/abs/path.json'})")

            req_file = Path(request_path).expanduser().resolve()
            if not req_file.exists():
                raise FileNotFoundError(f"request file not found: {req_file}")

            payload = json.loads(req_file.read_text(encoding="utf-8"))

            # Best-effort validation: keep callers honest about runtime path.
            if payload.get("runtime_path") and str(Path(payload["runtime_path"]).expanduser().resolve()) != runtime_path:
                raise ValueError(
                    f"runtime_path mismatch: request={payload.get('runtime_path')} server={runtime_path}"
                )

            out = run_payload(payload)
            sys.stdout.write(json.dumps(out) + "\n")
            sys.stdout.flush()
        except Exception as err:
            sys.stdout.write(json.dumps({"success": False, "error": str(err)}) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
