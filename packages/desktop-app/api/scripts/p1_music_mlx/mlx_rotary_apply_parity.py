#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import mlx.core as mx
import numpy as np

import sys

_SCRIPT_DIR = Path(__file__).resolve().parent
if str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

from mlx_parity_utils import compare_arrays  # noqa: E402
from mlx_rotary import apply_rotary_emb, qwen2_rotary_cos_sin  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="MLX parity check for rotary apply fixture.")
    parser.add_argument(
        "--fixture-dir",
        default="/tmp/p1_music_mlx_fixtures/rotary_apply",
        help="Folder containing fixture.npz and meta.json",
    )
    parser.add_argument("--atol", type=float, default=2e-3)
    parser.add_argument("--rtol", type=float, default=2e-3)
    args = parser.parse_args()

    fixture_dir = Path(args.fixture_dir).expanduser().resolve()
    npz_path = fixture_dir / "fixture.npz"
    meta_path = fixture_dir / "meta.json"
    if not npz_path.exists():
        raise FileNotFoundError(f"missing fixture: {npz_path}")
    if not meta_path.exists():
        raise FileNotFoundError(f"missing meta: {meta_path}")

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    data = np.load(npz_path)
    x_np = data["x"]
    cos_np = data["cos"]
    sin_np = data["sin"]
    y_expected = data["y"]

    x = mx.array(x_np)
    cos = mx.array(cos_np)
    sin = mx.array(sin_np)

    # Compute with provided cos/sin (direct parity).
    t0 = time.time()
    y = apply_rotary_emb(x, cos, sin)
    mx.eval(y)
    ms_apply = int((time.time() - t0) * 1000)

    # Optional: verify our rotary generation matches the fixture's cos/sin.
    params = meta.get("params") or {}
    head_dim = int(params.get("head_dim", cos_np.shape[-1]))
    rope_theta = float(params.get("rope_theta", 1000000.0))
    seq_len = int(params.get("seq_len", cos_np.shape[0]))
    t1 = time.time()
    cos2, sin2 = qwen2_rotary_cos_sin(seq_len=seq_len, dim=head_dim, base=rope_theta, dtype=cos.dtype)
    mx.eval(cos2, sin2)
    ms_gen = int((time.time() - t1) * 1000)

    ok, stats = compare_arrays(got=np.array(y), expected=y_expected, atol=args.atol, rtol=args.rtol)
    ok_cos, stats_cos = compare_arrays(got=np.array(cos2), expected=cos_np, atol=args.atol, rtol=args.rtol)
    ok_sin, stats_sin = compare_arrays(got=np.array(sin2), expected=sin_np, atol=args.atol, rtol=args.rtol)

    print(
        json.dumps(
            {
                "ok": ok,
                "device": str(mx.default_device()),
                "ms": {"apply": ms_apply, "gen_cos_sin": ms_gen},
                "stats": {
                    "apply": stats.__dict__,
                    "cos": stats_cos.__dict__,
                    "sin": stats_sin.__dict__,
                },
                "ok_subtests": {"cos": ok_cos, "sin": ok_sin},
            },
            indent=2,
            sort_keys=True,
        )
    )
    if not ok:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
