#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np

from mlx_ace_paths import default_model_state_path, find_config_and_weights, load_json
from mlx_rotary import qwen2_rotary_cos_sin
from mlx_transformer_stack import TransformerStackWeights, stack_forward
from mlx_weights_loader import (
    parse_blocks,
    parse_cfg,
    SafeTensorsNumpyReader,
    load_block_weights_np,
    required_block_suffixes,
)


def main() -> None:
    parser = argparse.ArgumentParser(description="MLX-only benchmark for ACE-Step transformer block stack.")
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument("--seq-len", type=int, default=32)
    parser.add_argument("--ctx-len", type=int, default=32)
    parser.add_argument("--blocks", default="0-3", help='Block indices, e.g. "0-3,7,9-10" or "all".')
    parser.add_argument("--attn-fp32", action="store_true", help="Compute MLX cross-attn matmuls in fp32.")
    parser.add_argument("--warmup-runs", type=int, default=1)
    parser.add_argument("--bench-runs", type=int, default=3)
    parser.add_argument("--runtime-path", default="", help="ACE-Step runtime path (only used to locate model state).")
    parser.add_argument("--checkpoint-path", default="", help="ACE-Step checkpoints path.")
    args = parser.parse_args()

    import mlx.core as mx  # pylint: disable=import-error
    # Use a custom safetensors reader to avoid torch and handle BF16 weights.

    model_state = load_json(default_model_state_path()) if default_model_state_path().exists() else {}
    checkpoint_path = Path(args.checkpoint_path or model_state.get("checkpointPath") or "").expanduser().resolve()
    if not checkpoint_path.exists():
        raise FileNotFoundError(f"checkpoint_path not found: {checkpoint_path}")

    cfg_path, st_path = find_config_and_weights(checkpoint_path)
    cfg = load_json(cfg_path)
    tcfg = parse_cfg(cfg)
    dim = tcfg.dim
    blocks = parse_blocks(args.blocks, tcfg.num_layers)
    if not blocks:
        raise ValueError(f"No valid blocks from --blocks={args.blocks} with num_layers={tcfg.num_layers}")

    rng = np.random.default_rng(args.seed)
    hs_np = rng.standard_normal((1, args.seq_len, dim), dtype=np.float32).astype(np.float16)
    enc_np = rng.standard_normal((1, args.ctx_len, dim), dtype=np.float32).astype(np.float16)
    temb_np = rng.standard_normal((1, 6 * dim), dtype=np.float32).astype(np.float16)

    hs_mx = mx.array(hs_np)
    enc_mx = mx.array(enc_np)
    temb_mx = mx.array(temb_np)

    cos_mx, sin_mx = qwen2_rotary_cos_sin(
        seq_len=args.seq_len, dim=tcfg.attention_head_dim, base=tcfg.rope_theta, dtype=mx.float16
    )
    cos_cross_mx, sin_cross_mx = qwen2_rotary_cos_sin(
        seq_len=args.ctx_len, dim=tcfg.attention_head_dim, base=tcfg.rope_theta, dtype=mx.float16
    )

    from mlx_block import BlockWeights  # pylint: disable=import-error
    from mlx_lite_la_attention import LiteLAWeights  # pylint: disable=import-error
    from mlx_sdp_attention import SDPAWeights  # pylint: disable=import-error

    suffixes = required_block_suffixes()
    mlx_blocks = []

    t_load0 = time.time()
    with SafeTensorsNumpyReader(str(st_path)) as st:
        for bi in blocks:
            np_state = load_block_weights_np(st=st, block_index=bi, suffixes=suffixes)

            def mxw(name: str):
                return mx.array(np_state[name])

            mlx_blocks.append(
                BlockWeights(
                    scale_shift_table=mxw("scale_shift_table"),
                    self_attn=LiteLAWeights(
                        to_q_w=mxw("attn.to_q.weight"),
                        to_q_b=mxw("attn.to_q.bias"),
                        to_k_w=mxw("attn.to_k.weight"),
                        to_k_b=mxw("attn.to_k.bias"),
                        to_v_w=mxw("attn.to_v.weight"),
                        to_v_b=mxw("attn.to_v.bias"),
                        to_out_w=mxw("attn.to_out.0.weight"),
                        to_out_b=mxw("attn.to_out.0.bias"),
                    ),
                    cross_attn=SDPAWeights(
                        to_q_w=mxw("cross_attn.to_q.weight"),
                        to_q_b=mxw("cross_attn.to_q.bias"),
                        to_k_w=mxw("cross_attn.to_k.weight"),
                        to_k_b=mxw("cross_attn.to_k.bias"),
                        to_v_w=mxw("cross_attn.to_v.weight"),
                        to_v_b=mxw("cross_attn.to_v.bias"),
                        to_out_w=mxw("cross_attn.to_out.0.weight"),
                        to_out_b=mxw("cross_attn.to_out.0.bias"),
                    ),
                    ff_inv_w=mxw("ff.inverted_conv.conv.weight"),
                    ff_inv_b=mxw("ff.inverted_conv.conv.bias"),
                    ff_depth_w=mxw("ff.depth_conv.conv.weight"),
                    ff_depth_b=mxw("ff.depth_conv.conv.bias"),
                    ff_point_w=mxw("ff.point_conv.conv.weight"),
                )
            )
    ms_load = int((time.time() - t_load0) * 1000)

    weights = TransformerStackWeights(blocks=mlx_blocks)

    # Warmups
    for _ in range(max(0, int(args.warmup_runs))):
        y = stack_forward(
            hidden_states=hs_mx,
            encoder_hidden_states=enc_mx,
            temb=temb_mx,
            cos=cos_mx,
            sin=sin_mx,
            cos_cross=cos_cross_mx,
            sin_cross=sin_cross_mx,
            weights=weights,
            attn_fp32=bool(args.attn_fp32),
        )
        mx.eval(y)

    # Bench
    ms_runs = []
    for _ in range(max(1, int(args.bench_runs))):
        t0 = time.time()
        y = stack_forward(
            hidden_states=hs_mx,
            encoder_hidden_states=enc_mx,
            temb=temb_mx,
            cos=cos_mx,
            sin=sin_mx,
            cos_cross=cos_cross_mx,
            sin_cross=sin_cross_mx,
            weights=weights,
            attn_fp32=bool(args.attn_fp32),
        )
        mx.eval(y)
        ms_runs.append(int((time.time() - t0) * 1000))

    out = {
        "ms": {"load": ms_load, "runs": ms_runs, "min": min(ms_runs), "median": int(np.median(ms_runs))},
        "args": vars(args),
        "config": {
            "dim": dim,
            "heads": tcfg.num_attention_heads,
            "head_dim": tcfg.attention_head_dim,
            "rope_theta": tcfg.rope_theta,
            "blocks": blocks,
        },
    }
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
