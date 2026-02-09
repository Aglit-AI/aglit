#!/usr/bin/env python3
"""
Run an MLX-only parity check for ACE-Step LinearTransformerBlock (block0)
against fixtures exported from PyTorch.

This is intended to validate our MLX block implementation without importing
torch in this environment.
"""

from __future__ import annotations

import argparse
import time
from pathlib import Path

import numpy as np

import mlx.core as mx

from mlx_block import BlockWeights, block_forward
from mlx_lite_la_attention import LiteLAWeights
from mlx_parity_utils import compare_arrays, load_meta
from mlx_sdp_attention import SDPAWeights


def _load_npz(path: Path) -> dict:
    with np.load(str(path)) as f:
        return {k: f[k] for k in f.files}


def main() -> None:
    parser = argparse.ArgumentParser(description="MLX-only block0 parity using exported fixtures.")
    parser.add_argument(
        "--fixtures-dir",
        default="/tmp/p1_music_mlx_fixtures/block0_forward",
        help="Directory containing fixture.npz and weights.npz (from export_torch_fixtures.py).",
    )
    parser.add_argument("--atol", type=float, default=0.06)
    parser.add_argument("--rtol", type=float, default=0.06)
    parser.add_argument(
        "--attn-fp32",
        action="store_true",
        help="Compute cross-attn matmuls/softmax in fp32 (slower, closer to torch-cpu).",
    )
    args = parser.parse_args()

    fixtures_dir = Path(args.fixtures_dir).expanduser().resolve()
    fx = _load_npz(fixtures_dir / "fixture.npz")
    w = _load_npz(fixtures_dir / "weights.npz")
    meta = load_meta(fixtures_dir / "meta.json")

    hs = mx.array(fx["hidden_states"])
    enc = mx.array(fx["encoder_hidden_states"])
    temb = mx.array(fx["temb"])
    cos = mx.array(fx["cos"])
    sin = mx.array(fx["sin"])
    cos_cross = mx.array(fx["cos_cross"])
    sin_cross = mx.array(fx["sin_cross"])

    weights = BlockWeights(
        scale_shift_table=mx.array(w["w__scale_shift_table"]),
        self_attn=LiteLAWeights(
            to_q_w=mx.array(w["w__attn__to_q__weight"]),
            to_q_b=mx.array(w["w__attn__to_q__bias"]),
            to_k_w=mx.array(w["w__attn__to_k__weight"]),
            to_k_b=mx.array(w["w__attn__to_k__bias"]),
            to_v_w=mx.array(w["w__attn__to_v__weight"]),
            to_v_b=mx.array(w["w__attn__to_v__bias"]),
            to_out_w=mx.array(w["w__attn__to_out__0__weight"]),
            to_out_b=mx.array(w["w__attn__to_out__0__bias"]),
        ),
        cross_attn=SDPAWeights(
            to_q_w=mx.array(w["w__cross_attn__to_q__weight"]),
            to_q_b=mx.array(w["w__cross_attn__to_q__bias"]),
            to_k_w=mx.array(w["w__cross_attn__to_k__weight"]),
            to_k_b=mx.array(w["w__cross_attn__to_k__bias"]),
            to_v_w=mx.array(w["w__cross_attn__to_v__weight"]),
            to_v_b=mx.array(w["w__cross_attn__to_v__bias"]),
            to_out_w=mx.array(w["w__cross_attn__to_out__0__weight"]),
            to_out_b=mx.array(w["w__cross_attn__to_out__0__bias"]),
        ),
        ff_inv_w=mx.array(w["w__ff__inverted_conv__conv__weight"]),
        ff_inv_b=mx.array(w["w__ff__inverted_conv__conv__bias"]),
        ff_depth_w=mx.array(w["w__ff__depth_conv__conv__weight"]),
        ff_depth_b=mx.array(w["w__ff__depth_conv__conv__bias"]),
        ff_point_w=mx.array(w["w__ff__point_conv__conv__weight"]),
    )

    # Warm up GPU kernels.
    mx.eval(
        block_forward(
            hidden_states=hs,
            encoder_hidden_states=enc,
            temb=temb,
            cos=cos,
            sin=sin,
            cos_cross=cos_cross,
            sin_cross=sin_cross,
            weights=weights,
            attn_fp32=bool(args.attn_fp32),
        )
    )

    t0 = time.time()
    out = block_forward(
        hidden_states=hs,
        encoder_hidden_states=enc,
        temb=temb,
        cos=cos,
        sin=sin,
        cos_cross=cos_cross,
        sin_cross=sin_cross,
        weights=weights,
        attn_fp32=bool(args.attn_fp32),
    )
    mx.eval(out)
    elapsed_ms = (time.time() - t0) * 1000.0

    expected = fx["out"]
    ok, stats = compare_arrays(got=np.array(out), expected=expected, atol=args.atol, rtol=args.rtol)

    print(
        {
            "ok": ok,
            "elapsed_ms": elapsed_ms,
            "device": str(mx.default_device()),
            "meta": {
                "fixture": meta.get("fixture"),
                "seed": meta.get("seed"),
                "params": meta.get("params"),
            },
            "stats": {
                "max_abs": stats.max_abs,
                "mean_abs": stats.mean_abs,
                "max_rel": stats.max_rel,
                "mean_rel": stats.mean_rel,
            },
        }
    )


if __name__ == "__main__":
    main()

