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
from mlx_sdp_attention import SDPAWeights, sdp_cross_attention_forward  # noqa: E402


def _w(weights_npz, weights_index, key: str) -> mx.array:
    npz_key = weights_index.get(key)
    if not npz_key:
        raise KeyError(f"missing weight key: {key}")
    return mx.array(weights_npz[npz_key])


def main() -> None:
    parser = argparse.ArgumentParser(description="MLX parity check for block0 cross-attention (SDPA).")
    parser.add_argument(
        "--fixture-dir",
        default="/tmp/p1_music_mlx_fixtures/block0_forward",
        help="Folder containing fixture.npz, weights.npz, weights_index.json",
    )
    parser.add_argument("--atol", type=float, default=3e-2)
    parser.add_argument("--rtol", type=float, default=3e-2)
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

    # Golden inputs
    hs_after_self = mx.array(fx["hs_after_self"])
    encoder_hidden_states = mx.array(fx["encoder_hidden_states"])
    cos = mx.array(fx["cos"])
    sin = mx.array(fx["sin"])
    cos_cross = mx.array(fx["cos_cross"])
    sin_cross = mx.array(fx["sin_cross"])
    expected = fx["cross_attn_out"]

    dim = hs_after_self.shape[-1]
    head_dim = cos.shape[-1]
    heads = int(dim // head_dim)

    weights = SDPAWeights(
        to_q_w=_w(weights_npz, weights_index, "cross_attn.to_q.weight"),
        to_q_b=_w(weights_npz, weights_index, "cross_attn.to_q.bias"),
        to_k_w=_w(weights_npz, weights_index, "cross_attn.to_k.weight"),
        to_k_b=_w(weights_npz, weights_index, "cross_attn.to_k.bias"),
        to_v_w=_w(weights_npz, weights_index, "cross_attn.to_v.weight"),
        to_v_b=_w(weights_npz, weights_index, "cross_attn.to_v.bias"),
        to_out_w=_w(weights_npz, weights_index, "cross_attn.to_out.0.weight"),
        to_out_b=_w(weights_npz, weights_index, "cross_attn.to_out.0.bias"),
    )

    t0 = time.time()
    got = sdp_cross_attention_forward(
        hidden_states=hs_after_self,
        encoder_hidden_states=encoder_hidden_states,
        weights=weights,
        heads=heads,
        cos=cos,
        sin=sin,
        cos_cross=cos_cross,
        sin_cross=sin_cross,
        attn_compute_dtype=mx.float32,
        softmax_dtype=mx.float32,
    )
    mx.eval(got)
    ms = int((time.time() - t0) * 1000)

    ok, stats = compare_arrays(got=np.array(got), expected=expected, atol=args.atol, rtol=args.rtol)
    print(
        json.dumps(
            {
                "ok": ok,
                "device": str(mx.default_device()),
                "ms": ms,
                "params": {"heads": heads, "head_dim": head_dim, "dim": dim},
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
