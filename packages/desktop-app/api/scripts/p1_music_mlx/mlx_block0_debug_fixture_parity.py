#!/usr/bin/env python3
"""
MLX-only parity for block0 with *intermediate* comparisons.

Fixtures are exported via:
  export_torch_fixtures.py --fixture block0_debug --out-dir /tmp/p1_music_mlx_fixtures2
"""

from __future__ import annotations

import argparse
import time
from pathlib import Path

import numpy as np

import mlx.core as mx

from mlx_block import BlockWeights, block_forward_debug
from mlx_lite_la_attention import LiteLAWeights
from mlx_parity_utils import compare_arrays
from mlx_sdp_attention import SDPAWeights


def _load_npz(path: Path) -> dict:
    with np.load(str(path)) as f:
        return {k: f[k] for k in f.files}


def main() -> None:
    parser = argparse.ArgumentParser(description="MLX-only block0 debug parity using exported fixtures.")
    parser.add_argument(
        "--fixtures-dir",
        default="/tmp/p1_music_mlx_fixtures2/block0_debug",
        help="Directory containing fixture.npz and weights.npz (from export_torch_fixtures.py block0_debug).",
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

    # Warm up.
    mx.eval(
        block_forward_debug(
            hidden_states=hs,
            encoder_hidden_states=enc,
            temb=temb,
            cos=cos,
            sin=sin,
            cos_cross=cos_cross,
            sin_cross=sin_cross,
            weights=weights,
            attn_fp32=bool(args.attn_fp32),
        )["out"]
    )

    t0 = time.time()
    got = block_forward_debug(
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
    mx.eval(got["out"])
    elapsed_ms = (time.time() - t0) * 1000.0

    keys = [
        "norm1_out",
        "norm1_adaln",
        "self_attn_out",
        "hs_after_self",
        "cross_attn_out",
        "hs_after_cross",
        "norm2_out",
        "norm2_adaln",
        "ff_out",
        "out",
    ]

    results = {
        "elapsed_ms": elapsed_ms,
        "device": str(mx.default_device()),
        "ok": True,
        "per_key": {},
    }
    for k in keys:
        ok, stats = compare_arrays(
            got=np.array(got[k]),
            expected=fx[k],
            atol=args.atol,
            rtol=args.rtol,
        )
        results["per_key"][k] = {
            "ok": ok,
            "max_abs": stats.max_abs,
            "mean_abs": stats.mean_abs,
            "max_rel": stats.max_rel,
            "mean_rel": stats.mean_rel,
        }
        results["ok"] = bool(results["ok"] and ok)

    print(results)


if __name__ == "__main__":
    main()

