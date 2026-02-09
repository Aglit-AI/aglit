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
    """
    Torch Conv1d weights are [Cout, Cin/groups, K].
    MLX conv1d expects:
      x: [N, L, Cin]
      w: [Cout, K, Cin/groups]
    """
    # Match torch CPU by accumulating conv math in fp32.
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
    parser = argparse.ArgumentParser(description="MLX parity check for block0 FFN (GLUMBConv).")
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

    # Use golden input to avoid propagating earlier diffs.
    norm2_adaln = mx.array(fx["norm2_adaln"])
    expected = fx["ff_out"]

    # Weights
    inv_w = _w(weights_npz, weights_index, "ff.inverted_conv.conv.weight")
    inv_b = _w(weights_npz, weights_index, "ff.inverted_conv.conv.bias")
    dep_w = _w(weights_npz, weights_index, "ff.depth_conv.conv.weight")
    dep_b = _w(weights_npz, weights_index, "ff.depth_conv.conv.bias")
    pt_w = _w(weights_npz, weights_index, "ff.point_conv.conv.weight")
    pt_b = None  # no bias

    # Infer hidden_features from point_conv input channels (torch weight: [out, in, 1])
    hidden_features = int(pt_w.shape[1])

    t0 = time.time()
    # inverted 1x1 conv + SiLU
    x = conv1d_nlc(norm2_adaln, inv_w, inv_b, stride=1, padding=0, groups=1)
    x = silu(x)
    # depthwise conv (groups = channels), no activation
    x = conv1d_nlc(x, dep_w, dep_b, stride=1, padding=1, groups=int(x.shape[-1]))
    # GLU: split channels in half
    x_main, gate = mx.split(x, 2, axis=-1)
    gate = silu(gate)
    x = x_main * gate
    # pointwise conv back to dim (no act)
    x = conv1d_nlc(x, pt_w, pt_b, stride=1, padding=0, groups=1)
    mx.eval(x)
    ms = int((time.time() - t0) * 1000)

    ok, stats = compare_arrays(got=np.array(x), expected=expected, atol=args.atol, rtol=args.rtol)
    print(
        json.dumps(
            {
                "ok": ok,
                "device": str(mx.default_device()),
                "ms": ms,
                "params": {"hidden_features": hidden_features},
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
