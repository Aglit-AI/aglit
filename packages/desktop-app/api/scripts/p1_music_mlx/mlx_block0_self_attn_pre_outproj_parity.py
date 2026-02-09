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
from mlx_rotary import apply_rotary_emb  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="MLX parity check for LiteLA core pre-outproj tensor.")
    parser.add_argument(
        "--fixture-dir",
        default="/tmp/p1_music_mlx_fixtures/block0_forward",
        help="Folder containing fixture.npz",
    )
    parser.add_argument("--atol", type=float, default=2e-2)
    parser.add_argument("--rtol", type=float, default=2e-2)
    args = parser.parse_args()

    fixture_dir = Path(args.fixture_dir).expanduser().resolve()
    fx_path = fixture_dir / "fixture.npz"
    if not fx_path.exists():
        raise FileNotFoundError(f"missing fixture: {fx_path}")

    fx = np.load(fx_path)
    # Use golden q/k/v projections and rotary cos/sin to isolate attention core.
    q_lin = mx.array(fx["attn_q"])
    k_lin = mx.array(fx["attn_k"])
    v_lin = mx.array(fx["attn_v"])
    cos = mx.array(fx["cos"])
    sin = mx.array(fx["sin"])
    expected = fx["attn_pre_outproj"]

    bsz, seq_len, inner = q_lin.shape
    head_dim = int(cos.shape[-1])
    heads = int(inner // head_dim)

    t0 = time.time()
    # Match torch's CustomLiteLAProcessor2_0 core math.
    q = mx.reshape(mx.transpose(q_lin, (0, 2, 1)), (bsz, heads, head_dim, seq_len))  # [B,H,D,S]
    k = mx.reshape(mx.transpose(k_lin, (0, 2, 1)), (bsz, heads, head_dim, seq_len))
    k = mx.transpose(k, (0, 1, 3, 2))  # [B,H,S,D]
    v = mx.reshape(mx.transpose(v_lin, (0, 2, 1)), (bsz, heads, head_dim, seq_len))  # [B,H,D,S]

    q_rope = mx.transpose(q, (0, 1, 3, 2))  # [B,H,S,D]
    q_rope = apply_rotary_emb(q_rope, cos, sin)
    q = mx.transpose(q_rope, (0, 1, 3, 2))  # [B,H,D,S]
    k = apply_rotary_emb(k, cos, sin)  # [B,H,S,D]

    q = mx.maximum(q, 0.0).astype(mx.float32)
    k = mx.maximum(k, 0.0).astype(mx.float32)
    v = v.astype(mx.float32)

    # Pad v on D axis: [B,H,D+1,S]
    v_pad = mx.pad(v, [(0, 0), (0, 0), (0, 1), (0, 0)], constant_values=1.0)
    vk = mx.matmul(v_pad, k)  # [B,H,D+1,D]
    hs = mx.matmul(vk, q)  # [B,H,D+1,S]
    hs = hs[:, :, :-1, :] / (hs[:, :, -1:, :] + 1e-15)
    pre = mx.transpose(mx.reshape(hs, (bsz, heads * head_dim, seq_len)), (0, 2, 1)).astype(q_lin.dtype)

    mx.eval(pre)
    ms = int((time.time() - t0) * 1000)

    ok, stats = compare_arrays(got=np.array(pre), expected=expected, atol=args.atol, rtol=args.rtol)
    print(
        json.dumps(
            {
                "ok": ok,
                "device": str(mx.default_device()),
                "ms": ms,
                "params": {"heads": heads, "head_dim": head_dim, "inner": inner, "seq_len": seq_len},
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

