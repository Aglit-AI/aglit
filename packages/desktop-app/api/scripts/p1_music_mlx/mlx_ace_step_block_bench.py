#!/usr/bin/env python3
from __future__ import annotations

"""
MLX-only microbench for a single ACE-Step transformer block.

Goal: localize the slow path (self-attn vs cross-attn vs FFN) under realistic shapes.
"""

import argparse
import json
import time
from pathlib import Path

import numpy as np

from mlx_ace_paths import find_config_and_weights, load_json
from mlx_block import BlockWeights, conv1d_nlc, rms_norm, silu
from mlx_lite_la_attention import LiteLAWeights, lite_la_attention_forward
from mlx_rotary import qwen2_rotary_cos_sin
from mlx_sdp_attention import SDPAWeights, sdp_cross_attention_forward
from mlx_weights_loader import SafeTensorsNumpyReader, parse_blocks, parse_cfg, required_block_suffixes


def main() -> None:
    parser = argparse.ArgumentParser(description="MLX bench: single ACE-Step transformer block forward.")
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument("--seq-len", type=int, default=256)
    parser.add_argument("--ctx-len", type=int, default=128)
    parser.add_argument("--block", default="0", help='Block index, e.g. "0" or "12".')
    parser.add_argument("--attn-fp32", action="store_true", help="Compute cross-attn matmuls in fp32.")
    parser.add_argument("--parity-fp32", action="store_true", help="Use fp32 accumulation parity paths.")
    parser.add_argument("--warmup-runs", type=int, default=1)
    parser.add_argument("--bench-runs", type=int, default=3)
    parser.add_argument("--checkpoint-path", required=True, help="ACE-Step checkpoints snapshot path.")
    args = parser.parse_args()

    import mlx.core as mx  # pylint: disable=import-error

    # Strict GPU-only.
    try:
        mx.set_default_device(mx.gpu)
    except Exception:
        pass
    dev = str(mx.default_device())
    if "gpu" not in dev.lower():
        raise SystemExit("mlx default device is not gpu: " + dev)

    ckpt = Path(args.checkpoint_path).expanduser().resolve()
    cfg_path, st_path = find_config_and_weights(ckpt)
    cfg = load_json(cfg_path)
    tcfg = parse_cfg(cfg)
    dim = int(tcfg.dim)
    head_dim = int(tcfg.attention_head_dim)
    heads = int(dim // head_dim)

    blocks = parse_blocks(str(args.block), tcfg.num_layers)
    if len(blocks) != 1:
        raise ValueError(f"--block must select exactly 1 block; got {blocks}")
    bi = int(blocks[0])

    rng = np.random.default_rng(int(args.seed))
    hs_np = rng.standard_normal((1, int(args.seq_len), dim), dtype=np.float32).astype(np.float16)
    enc_np = rng.standard_normal((1, int(args.ctx_len), dim), dtype=np.float32).astype(np.float16)
    temb_np = rng.standard_normal((1, 6 * dim), dtype=np.float32).astype(np.float16)

    hs = mx.array(hs_np)
    enc = mx.array(enc_np)
    temb = mx.array(temb_np)

    cos, sin = qwen2_rotary_cos_sin(
        seq_len=int(args.seq_len),
        dim=head_dim,
        base=float(tcfg.rope_theta),
        dtype=mx.float16,
    )
    cos_cross, sin_cross = qwen2_rotary_cos_sin(
        seq_len=int(args.ctx_len),
        dim=head_dim,
        base=float(tcfg.rope_theta),
        dtype=mx.float16,
    )

    suffixes = required_block_suffixes()
    t_load0 = time.time()
    with SafeTensorsNumpyReader(str(st_path)) as st:
        prefix = f"transformer_blocks.{bi}."
        np_state = {suf: st.get_tensor(prefix + suf) for suf in suffixes}

        def mxw(name: str):
            return mx.array(np_state[name])

        weights = BlockWeights(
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
    ms_load = int((time.time() - t_load0) * 1000)

    def block_forward_profile(hidden_states: mx.array) -> tuple[mx.array, dict[str, int]]:
        eps = 1e-6
        accum_dtype = mx.float32 if bool(args.parity_fp32) else mx.float16

        # AdaLN params
        n = hidden_states.shape[0]
        t0 = time.time()
        adaln = mx.expand_dims(weights.scale_shift_table, axis=0) + mx.reshape(temb, (n, 6, -1))
        shift_msa, scale_msa, gate_msa, shift_mlp, scale_mlp, gate_mlp = mx.split(adaln, 6, axis=1)
        norm1_out = rms_norm(hidden_states, eps=eps, parity_fp32=bool(args.parity_fp32))
        norm1 = norm1_out * (1.0 + scale_msa) + shift_msa
        mx.eval(norm1)
        mx.synchronize()
        ms_norm1 = int((time.time() - t0) * 1000)

        t1 = time.time()
        attn_out = lite_la_attention_forward(
            hidden_states=norm1,
            weights=weights.self_attn,
            heads=heads,
            cos=cos,
            sin=sin,
            parity_fp32=bool(args.parity_fp32),
        )
        hs_after_self = hidden_states + (gate_msa * attn_out)
        mx.eval(hs_after_self)
        mx.synchronize()
        ms_self = int((time.time() - t1) * 1000)

        if bool(args.attn_fp32):
            attn_compute_dtype = mx.float32
            softmax_dtype = mx.float32
        else:
            attn_compute_dtype = mx.float16
            softmax_dtype = mx.float32

        t2 = time.time()
        cross_out = sdp_cross_attention_forward(
            hidden_states=hs_after_self,
            encoder_hidden_states=enc,
            weights=weights.cross_attn,
            heads=heads,
            cos=cos,
            sin=sin,
            cos_cross=cos_cross,
            sin_cross=sin_cross,
            attn_compute_dtype=attn_compute_dtype,
            softmax_dtype=softmax_dtype,
            parity_fp32=bool(args.parity_fp32),
        )
        hs_after_cross = hs_after_self + cross_out
        mx.eval(hs_after_cross)
        mx.synchronize()
        ms_cross = int((time.time() - t2) * 1000)

        t3 = time.time()
        norm2_out = rms_norm(hs_after_cross, eps=eps, parity_fp32=bool(args.parity_fp32))
        norm2 = norm2_out * (1.0 + scale_mlp) + shift_mlp

        x = conv1d_nlc(norm2, weights.ff_inv_w, weights.ff_inv_b, padding=0, groups=1, accum_dtype=accum_dtype)
        x = silu(x)
        x = conv1d_nlc(
            x,
            weights.ff_depth_w,
            weights.ff_depth_b,
            padding=1,
            groups=int(x.shape[-1]),
            accum_dtype=accum_dtype,
        )
        x_main, gate = mx.split(x, 2, axis=-1)
        gate = silu(gate)
        ff_out = conv1d_nlc(x_main * gate, weights.ff_point_w, None, padding=0, groups=1, accum_dtype=accum_dtype)
        out = hs_after_cross + (gate_mlp * ff_out)
        mx.eval(out)
        mx.synchronize()
        ms_ffn = int((time.time() - t3) * 1000)

        return out, {"norm1+adaln": ms_norm1, "self_attn": ms_self, "cross_attn": ms_cross, "ffn": ms_ffn}

    # Warmup
    for _ in range(max(0, int(args.warmup_runs))):
        y, _ = block_forward_profile(hs)
        mx.eval(y)
        mx.synchronize()

    ms_runs = []
    ms_breakdowns = []
    for _ in range(max(1, int(args.bench_runs))):
        t0 = time.time()
        y, breakdown = block_forward_profile(hs)
        mx.eval(y)
        mx.synchronize()
        ms_runs.append(int((time.time() - t0) * 1000))
        ms_breakdowns.append(breakdown)

    out = {
        "ms": {"load": ms_load, "runs": ms_runs, "min": min(ms_runs), "median": int(np.median(ms_runs))},
        "breakdown_ms": ms_breakdowns[-1] if ms_breakdowns else None,
        "args": vars(args),
        "config": {"dim": dim, "heads": heads, "head_dim": head_dim, "rope_theta": float(tcfg.rope_theta), "block": bi},
    }
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
