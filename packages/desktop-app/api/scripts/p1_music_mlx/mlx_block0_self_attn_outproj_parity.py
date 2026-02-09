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


def linear_fp32_acc(x: mx.array, w: mx.array, b: mx.array) -> mx.array:
    y = mx.matmul(x.astype(mx.float32), mx.transpose(w.astype(mx.float32))) + b.astype(mx.float32)
    return y.astype(x.dtype)


def _w(weights_npz, weights_index, key: str) -> mx.array:
    npz_key = weights_index.get(key)
    if not npz_key:
        raise KeyError(f"missing weight key: {key}")
    return mx.array(weights_npz[npz_key])


def main() -> None:
    parser = argparse.ArgumentParser(description="MLX parity check for LiteLA out projection.")
    parser.add_argument(
        "--fixture-dir",
        default="/tmp/p1_music_mlx_fixtures/block0_forward",
        help="Folder containing fixture.npz, weights.npz, weights_index.json",
    )
    parser.add_argument("--atol", type=float, default=2e-3)
    parser.add_argument("--rtol", type=float, default=2e-3)
    args = parser.parse_args()

    fixture_dir = Path(args.fixture_dir).expanduser().resolve()
    fx_path = fixture_dir / "fixture.npz"
    wx_path = fixture_dir / "weights.npz"
    wi_path = fixture_dir / "weights_index.json"
    if not fx_path.exists():
        raise FileNotFoundError(f"missing fixture: {fx_path}")
    if not wx_path.exists():
        raise FileNotFoundError(f"missing weights: {wx_path}")
    if not wi_path.exists():
        raise FileNotFoundError(f"missing weights index: {wi_path}")

    fx = np.load(fx_path)
    weights_npz = np.load(wx_path)
    weights_index = json.loads(wi_path.read_text(encoding="utf-8"))

    pre = mx.array(fx["attn_pre_outproj"])
    expected = fx["attn_out"]

    w = _w(weights_npz, weights_index, "attn.to_out.0.weight")
    b = _w(weights_npz, weights_index, "attn.to_out.0.bias")

    t0 = time.time()
    got = linear_fp32_acc(pre, w, b)
    mx.eval(got)
    ms = int((time.time() - t0) * 1000)

    ok, stats = compare_arrays(got=np.array(got), expected=expected, atol=args.atol, rtol=args.rtol)
    print(
        json.dumps(
            {
                "ok": ok,
                "device": str(mx.default_device()),
                "ms": ms,
                "stats": stats.__dict__,
            },
            indent=2,
            sort_keys=True,
        )
    )
    if not ok:
        raise SystemExit(1)


if __name__ == "__main__":
    main()

