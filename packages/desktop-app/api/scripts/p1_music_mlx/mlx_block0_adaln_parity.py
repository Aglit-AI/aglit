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


def rms_norm(x: mx.array, eps: float) -> mx.array:
    # Match diffusers RMSNorm behavior closely by doing norm math in fp32.
    x32 = x.astype(mx.float32)
    mean2 = mx.mean(x32 * x32, axis=-1, keepdims=True)
    y = x32 * mx.rsqrt(mean2 + eps)
    return y.astype(x.dtype)


def main() -> None:
    parser = argparse.ArgumentParser(description="MLX parity check for block0 AdaLN + RMSNorm.")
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
    weights = np.load(wx_path)
    weights_index = json.loads(wi_path.read_text(encoding="utf-8"))

    # Inputs
    hidden_states = mx.array(fx["hidden_states"])
    temb = mx.array(fx["temb"])

    # Parameter
    sst_key = weights_index.get("scale_shift_table")
    if not sst_key:
        raise RuntimeError("scale_shift_table not found in weights_index.json")
    scale_shift_table = mx.array(weights[sst_key])  # [6, dim]

    # Expected intermediates
    exp = {
        "shift_msa": fx["shift_msa"],
        "scale_msa": fx["scale_msa"],
        "gate_msa": fx["gate_msa"],
        "shift_mlp": fx["shift_mlp"],
        "scale_mlp": fx["scale_mlp"],
        "gate_mlp": fx["gate_mlp"],
        "norm1_out": fx["norm1_out"],
        "norm1_adaln": fx["norm1_adaln"],
    }

    t0 = time.time()
    N = hidden_states.shape[0]
    adaln = mx.expand_dims(scale_shift_table, axis=0) + mx.reshape(temb, (N, 6, -1))
    shift_msa, scale_msa, gate_msa, shift_mlp, scale_mlp, gate_mlp = mx.split(adaln, 6, axis=1)

    # RMSNorm + AdaLN application (step 1+2 pre-attn)
    norm1_out = rms_norm(hidden_states, eps=1e-6)
    norm1_adaln = norm1_out * (1.0 + scale_msa) + shift_msa
    mx.eval(
        shift_msa,
        scale_msa,
        gate_msa,
        shift_mlp,
        scale_mlp,
        gate_mlp,
        norm1_out,
        norm1_adaln,
    )
    ms = int((time.time() - t0) * 1000)

    results = {}
    ok_all = True
    for name, got in [
        ("shift_msa", shift_msa),
        ("scale_msa", scale_msa),
        ("gate_msa", gate_msa),
        ("shift_mlp", shift_mlp),
        ("scale_mlp", scale_mlp),
        ("gate_mlp", gate_mlp),
        ("norm1_out", norm1_out),
        ("norm1_adaln", norm1_adaln),
    ]:
        ok, stats = compare_arrays(
            got=np.array(got),
            expected=exp[name],
            atol=args.atol,
            rtol=args.rtol,
        )
        results[name] = {"ok": ok, "stats": stats.__dict__}
        ok_all = ok_all and ok

    print(
        json.dumps(
            {
                "ok": ok_all,
                "device": str(mx.default_device()),
                "ms": ms,
                "checks": results,
            },
            indent=2,
            sort_keys=True,
        )
    )
    if not ok_all:
        raise SystemExit(1)


if __name__ == "__main__":
    main()

