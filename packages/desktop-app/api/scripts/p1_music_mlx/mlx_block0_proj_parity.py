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
    # Match torch CPU fp16 linears via fp32 accumulate then cast back to fp16.
    y = mx.matmul(x.astype(mx.float32), mx.transpose(w.astype(mx.float32)))
    y = y + b.astype(mx.float32)
    return y.astype(x.dtype)


def _w(weights_npz, weights_index, key: str) -> mx.array:
    npz_key = weights_index.get(key)
    if not npz_key:
        raise KeyError(f"missing weight key: {key}")
    return mx.array(weights_npz[npz_key])


def main() -> None:
    parser = argparse.ArgumentParser(description="MLX parity check for block0 QKV projections.")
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

    norm1_adaln = mx.array(fx["norm1_adaln"])
    hs_after_self = mx.array(fx["hs_after_self"])
    enc = mx.array(fx["encoder_hidden_states"])

    exp = {
        "attn_q": fx["attn_q"],
        "attn_k": fx["attn_k"],
        "attn_v": fx["attn_v"],
        "cross_q": fx["cross_q"],
        "cross_k": fx["cross_k"],
        "cross_v": fx["cross_v"],
    }

    # Self-attn QKV
    t0 = time.time()
    attn_q = linear_fp32_acc(
        norm1_adaln,
        _w(weights_npz, weights_index, "attn.to_q.weight"),
        _w(weights_npz, weights_index, "attn.to_q.bias"),
    )
    attn_k = linear_fp32_acc(
        norm1_adaln,
        _w(weights_npz, weights_index, "attn.to_k.weight"),
        _w(weights_npz, weights_index, "attn.to_k.bias"),
    )
    attn_v = linear_fp32_acc(
        norm1_adaln,
        _w(weights_npz, weights_index, "attn.to_v.weight"),
        _w(weights_npz, weights_index, "attn.to_v.bias"),
    )

    # Cross-attn QKV
    cross_q = linear_fp32_acc(
        hs_after_self,
        _w(weights_npz, weights_index, "cross_attn.to_q.weight"),
        _w(weights_npz, weights_index, "cross_attn.to_q.bias"),
    )
    cross_k = linear_fp32_acc(
        enc,
        _w(weights_npz, weights_index, "cross_attn.to_k.weight"),
        _w(weights_npz, weights_index, "cross_attn.to_k.bias"),
    )
    cross_v = linear_fp32_acc(
        enc,
        _w(weights_npz, weights_index, "cross_attn.to_v.weight"),
        _w(weights_npz, weights_index, "cross_attn.to_v.bias"),
    )
    mx.eval(attn_q, attn_k, attn_v, cross_q, cross_k, cross_v)
    ms = int((time.time() - t0) * 1000)

    results = {}
    ok_all = True
    for name, got in [
        ("attn_q", attn_q),
        ("attn_k", attn_k),
        ("attn_v", attn_v),
        ("cross_q", cross_q),
        ("cross_k", cross_k),
        ("cross_v", cross_v),
    ]:
        ok, stats = compare_arrays(got=np.array(got), expected=exp[name], atol=args.atol, rtol=args.rtol)
        results[name] = {"ok": ok, "stats": stats.__dict__}
        ok_all = ok_all and ok

    print(
        json.dumps(
            {
                "ok": ok_all,
                "device": str(mx.default_device()),
                "ms": ms,
                "results": results,
            },
            indent=2,
            sort_keys=True,
        )
    )
    if not ok_all:
        raise SystemExit(1)


if __name__ == "__main__":
    main()

