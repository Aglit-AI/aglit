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

from mlx_lite_la_attention import LiteLAWeights, lite_la_attention_forward  # noqa: E402
from mlx_parity_utils import compare_arrays  # noqa: E402
from mlx_sdp_attention import SDPAWeights, sdp_cross_attention_forward  # noqa: E402


def rms_norm(x: mx.array, eps: float) -> mx.array:
    x32 = x.astype(mx.float32)
    mean2 = mx.mean(x32 * x32, axis=-1, keepdims=True)
    y = x32 * mx.rsqrt(mean2 + eps)
    return y.astype(x.dtype)


def silu(x: mx.array) -> mx.array:
    return x * mx.sigmoid(x)


def conv1d_nlc(
    x_nlc: mx.array,
    w_torch: mx.array,
    b: mx.array | None,
    *,
    stride: int = 1,
    padding: int = 0,
    dilation: int = 1,
    groups: int = 1,
) -> mx.array:
    w = mx.transpose(w_torch, (0, 2, 1)).astype(mx.float32)
    x32 = x_nlc.astype(mx.float32)
    y = mx.conv1d(x32, w, stride=stride, padding=padding, dilation=dilation, groups=groups)
    if b is not None:
        y = y + b.astype(mx.float32)
    return y.astype(x_nlc.dtype)


def _w(weights_npz, weights_index, key: str) -> mx.array:
    npz_key = weights_index.get(key)
    if not npz_key:
        raise KeyError(f"missing weight key: {key}")
    return mx.array(weights_npz[npz_key])


def main() -> None:
    parser = argparse.ArgumentParser(description="MLX parity check for full block0 forward (end-to-end).")
    parser.add_argument(
        "--fixture-dir",
        default="/tmp/p1_music_mlx_fixtures/block0_forward",
        help="Folder containing fixture.npz, weights.npz, weights_index.json",
    )
    parser.add_argument("--atol", type=float, default=6e-2)
    parser.add_argument("--rtol", type=float, default=6e-2)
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

    hidden_states = mx.array(fx["hidden_states"])
    encoder_hidden_states = mx.array(fx["encoder_hidden_states"])
    temb = mx.array(fx["temb"])
    cos = mx.array(fx["cos"])
    sin = mx.array(fx["sin"])
    cos_cross = mx.array(fx["cos_cross"])
    sin_cross = mx.array(fx["sin_cross"])
    expected_out = fx["out"]
    expected_inter = {
        "shift_msa": fx["shift_msa"],
        "scale_msa": fx["scale_msa"],
        "gate_msa": fx["gate_msa"],
        "shift_mlp": fx["shift_mlp"],
        "scale_mlp": fx["scale_mlp"],
        "gate_mlp": fx["gate_mlp"],
        "norm1_out": fx["norm1_out"],
        "norm1_adaln": fx["norm1_adaln"],
        "attn_out": fx["attn_out"],
        "hs_after_self": fx["hs_after_self"],
        "cross_attn_out": fx["cross_attn_out"],
        "hs_after_cross": fx["hs_after_cross"],
        "norm2_out": fx["norm2_out"],
        "norm2_adaln": fx["norm2_adaln"],
        "ff_out": fx["ff_out"],
        "out": fx["out"],
    }

    dim = hidden_states.shape[-1]
    head_dim = cos.shape[-1]
    heads = int(dim // head_dim)

    # Weights for attn + cross_attn + ffn + AdaLN table.
    lite_weights = LiteLAWeights(
        to_q_w=_w(weights_npz, weights_index, "attn.to_q.weight"),
        to_q_b=_w(weights_npz, weights_index, "attn.to_q.bias"),
        to_k_w=_w(weights_npz, weights_index, "attn.to_k.weight"),
        to_k_b=_w(weights_npz, weights_index, "attn.to_k.bias"),
        to_v_w=_w(weights_npz, weights_index, "attn.to_v.weight"),
        to_v_b=_w(weights_npz, weights_index, "attn.to_v.bias"),
        to_out_w=_w(weights_npz, weights_index, "attn.to_out.0.weight"),
        to_out_b=_w(weights_npz, weights_index, "attn.to_out.0.bias"),
    )
    cross_weights = SDPAWeights(
        to_q_w=_w(weights_npz, weights_index, "cross_attn.to_q.weight"),
        to_q_b=_w(weights_npz, weights_index, "cross_attn.to_q.bias"),
        to_k_w=_w(weights_npz, weights_index, "cross_attn.to_k.weight"),
        to_k_b=_w(weights_npz, weights_index, "cross_attn.to_k.bias"),
        to_v_w=_w(weights_npz, weights_index, "cross_attn.to_v.weight"),
        to_v_b=_w(weights_npz, weights_index, "cross_attn.to_v.bias"),
        to_out_w=_w(weights_npz, weights_index, "cross_attn.to_out.0.weight"),
        to_out_b=_w(weights_npz, weights_index, "cross_attn.to_out.0.bias"),
    )
    sst = _w(weights_npz, weights_index, "scale_shift_table")  # [6, dim]

    inv_w = _w(weights_npz, weights_index, "ff.inverted_conv.conv.weight")
    inv_b = _w(weights_npz, weights_index, "ff.inverted_conv.conv.bias")
    dep_w = _w(weights_npz, weights_index, "ff.depth_conv.conv.weight")
    dep_b = _w(weights_npz, weights_index, "ff.depth_conv.conv.bias")
    pt_w = _w(weights_npz, weights_index, "ff.point_conv.conv.weight")

    t0 = time.time()

    # AdaLN params
    N = hidden_states.shape[0]
    adaln = mx.expand_dims(sst, axis=0) + mx.reshape(temb, (N, 6, -1))
    shift_msa, scale_msa, gate_msa, shift_mlp, scale_mlp, gate_mlp = mx.split(adaln, 6, axis=1)

    # Norm1 + modulate
    norm1_out = rms_norm(hidden_states, eps=1e-6)
    norm1 = norm1_out * (1.0 + scale_msa) + shift_msa

    # Self-attn (LiteLA)
    attn_out = lite_la_attention_forward(
        hidden_states=norm1,
        weights=lite_weights,
        heads=heads,
        cos=cos,
        sin=sin,
    )
    hs_after_self = hidden_states + (gate_msa * attn_out)

    # Cross-attn (SDPA) in fp32 to match exported fixtures closely.
    cross_out = sdp_cross_attention_forward(
        hidden_states=hs_after_self,
        encoder_hidden_states=encoder_hidden_states,
        weights=cross_weights,
        heads=heads,
        cos=cos,
        sin=sin,
        cos_cross=cos_cross,
        sin_cross=sin_cross,
        attn_compute_dtype=mx.float32,
        softmax_dtype=mx.float32,
    )
    hs_after_cross = hs_after_self + cross_out

    # Norm2 + modulate
    norm2_out = rms_norm(hs_after_cross, eps=1e-6)
    norm2 = norm2_out * (1.0 + scale_mlp) + shift_mlp

    # FFN (GLUMBConv)
    x = conv1d_nlc(norm2, inv_w, inv_b, padding=0, groups=1)
    x = silu(x)
    x = conv1d_nlc(x, dep_w, dep_b, padding=1, groups=int(x.shape[-1]))
    x_main, gate = mx.split(x, 2, axis=-1)
    gate = silu(gate)
    ff_out = conv1d_nlc(x_main * gate, pt_w, None, padding=0, groups=1)

    out = hs_after_cross + (gate_mlp * ff_out)

    mx.eval(out)
    ms = int((time.time() - t0) * 1000)

    # Report step-by-step deltas to guide the next implementation steps.
    checks = {}
    ok_all = True
    for name, got in [
        ("shift_msa", shift_msa),
        ("scale_msa", scale_msa),
        ("gate_msa", gate_msa),
        ("shift_mlp", shift_mlp),
        ("scale_mlp", scale_mlp),
        ("gate_mlp", gate_mlp),
        ("norm1_out", norm1_out),
        ("norm1_adaln", norm1),
        ("attn_out", attn_out),
        ("hs_after_self", hs_after_self),
        ("cross_attn_out", cross_out),
        ("hs_after_cross", hs_after_cross),
        ("norm2_out", norm2_out),
        ("norm2_adaln", norm2),
        ("ff_out", ff_out),
        ("out", out),
    ]:
        ok, st = compare_arrays(
            got=np.array(got),
            expected=expected_inter[name],
            atol=args.atol,
            rtol=args.rtol,
        )
        checks[name] = {"ok": ok, "max_abs": st.max_abs, "mean_abs": st.mean_abs}
        ok_all = ok_all and ok

    ok = ok_all
    stats = {"final": checks["out"], "checks": checks}
    print(
        json.dumps(
            {
                "ok": ok,
                "device": str(mx.default_device()),
                "ms": ms,
                "params": {"heads": heads, "head_dim": head_dim, "dim": dim},
                "stats": stats,
            },
            indent=2,
            sort_keys=True,
        )
    )
    if not ok:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
