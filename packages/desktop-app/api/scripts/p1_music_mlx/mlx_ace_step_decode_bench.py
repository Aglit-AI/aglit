#!/usr/bin/env python3
from __future__ import annotations

"""
MLX-only benchmark for the ACEStepTransformer2DModel *decode path* implemented in MLX.

This is not end-to-end music generation; it benchmarks the transformer forward:
latent -> patch_embed -> transformer blocks -> final_layer.
"""

import argparse
import json
import time
from pathlib import Path

import numpy as np

from mlx_ace_paths import default_model_state_path, find_config_and_weights, load_json
from mlx_ace_step_decode import (
    DecodeWeights,
    FinalLayerWeights,
    PatchEmbedWeights,
    TimestepEmbedderWeights,
    decode_forward,
    final_layer_forward,
    patch_embed_forward,
    timestep_embedding,
    timestep_embedder_forward,
)
from mlx_transformer_stack import TransformerStackWeights
from mlx_weights_loader import SafeTensorsNumpyReader, parse_blocks, parse_cfg, required_block_suffixes


def main() -> None:
    parser = argparse.ArgumentParser(description="MLX bench: ACE-Step decode path forward.")
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument("--width", type=int, default=256)
    parser.add_argument("--height", type=int, default=16)
    parser.add_argument("--ctx-len", type=int, default=128)
    parser.add_argument("--blocks", default="0-3", help='Block indices, e.g. "0-3" or "all".')
    parser.add_argument("--timestep", type=int, default=500)
    parser.add_argument("--attn-fp32", action="store_true", help="Compute MLX cross-attn matmuls in fp32.")
    parser.add_argument(
        "--parity-fp32",
        action="store_true",
        help="Use slower fp32-accumulation paths intended for torch fixture parity (not benchmarking).",
    )
    parser.add_argument("--quant-bits", type=int, default=0, help="Weight-only quantization bits (0 disables).")
    parser.add_argument("--quant-group-size", type=int, default=64, help="Quantization group size.")
    parser.add_argument("--quant-mode", default="affine", help='Quantization mode (default: "affine").')
    parser.add_argument(
        "--profile",
        action="store_true",
        help="Include stage-level timing breakdown for a single forward (adds overhead).",
    )
    parser.add_argument(
        "--profile-blocks",
        action="store_true",
        help="When profiling, measure each transformer block individually (very slow, diagnostic only).",
    )
    parser.add_argument(
        "--compile",
        action="store_true",
        help="Use mx.compile on the full forward. May improve kernel fusion, may increase warmup time.",
    )
    parser.add_argument(
        "--report-memory",
        action="store_true",
        help="Include MLX Metal memory stats (active/cache/peak) in output JSON.",
    )
    parser.add_argument("--warmup-runs", type=int, default=1)
    parser.add_argument("--bench-runs", type=int, default=3)
    parser.add_argument("--checkpoint-path", default="", help="ACE-Step checkpoints path.")
    args = parser.parse_args()

    import mlx.core as mx  # pylint: disable=import-error
    # Strict GPU-only: fail if MLX is not using Metal.
    try:
        mx.set_default_device(mx.gpu)
    except Exception:
        pass
    dev = str(mx.default_device())
    if "gpu" not in dev.lower():
        raise SystemExit("mlx default device is not gpu: " + dev)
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
    latent_np = rng.standard_normal((1, 8, int(args.height), int(args.width)), dtype=np.float32).astype(np.float16)
    enc_np = rng.standard_normal((1, int(args.ctx_len), dim), dtype=np.float32).astype(np.float16)

    latent_mx = mx.array(latent_np)
    enc_mx = mx.array(enc_np)
    timestep_mx = mx.array(np.array([int(args.timestep)], dtype=np.int64))

    suffixes = required_block_suffixes()

    # Load weights (torch-free, but handles bf16 in safetensors).
    t_load0 = time.time()
    with SafeTensorsNumpyReader(str(st_path)) as st:
        pe_conv0_w = st.get_tensor("proj_in.early_conv_layers.0.weight")
        pe_conv0_b = st.get_tensor("proj_in.early_conv_layers.0.bias")
        pe_gn_w = st.get_tensor("proj_in.early_conv_layers.1.weight")
        pe_gn_b = st.get_tensor("proj_in.early_conv_layers.1.bias")
        pe_conv2_w = st.get_tensor("proj_in.early_conv_layers.2.weight")
        pe_conv2_b = st.get_tensor("proj_in.early_conv_layers.2.bias")

        te_l1_w = st.get_tensor("timestep_embedder.linear_1.weight")
        te_l1_b = st.get_tensor("timestep_embedder.linear_1.bias")
        te_l2_w = st.get_tensor("timestep_embedder.linear_2.weight")
        te_l2_b = st.get_tensor("timestep_embedder.linear_2.bias")

        tblock_w = st.get_tensor("t_block.1.weight")
        tblock_b = st.get_tensor("t_block.1.bias")

        fl_ss = st.get_tensor("final_layer.scale_shift_table")
        fl_w = st.get_tensor("final_layer.linear.weight")
        fl_b = st.get_tensor("final_layer.linear.bias")

        # Blocks
        from mlx_block import BlockWeights  # pylint: disable=import-error
        from mlx_lite_la_attention import LiteLAWeights  # pylint: disable=import-error
        from mlx_sdp_attention import SDPAWeights  # pylint: disable=import-error

        mlx_blocks = []
        for bi in blocks:
            prefix = f"transformer_blocks.{bi}."
            np_state = {suf: st.get_tensor(prefix + suf) for suf in suffixes}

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

    weights = DecodeWeights(
        timestep_embedder=TimestepEmbedderWeights(
            linear_1_w=mx.array(te_l1_w),
            linear_1_b=mx.array(te_l1_b),
            linear_2_w=mx.array(te_l2_w),
            linear_2_b=mx.array(te_l2_b),
        ),
        t_block_w=mx.array(tblock_w),
        t_block_b=mx.array(tblock_b),
        patch_embed=PatchEmbedWeights(
            conv0_w=mx.array(pe_conv0_w),
            conv0_b=mx.array(pe_conv0_b),
            gn_w=mx.array(pe_gn_w),
            gn_b=mx.array(pe_gn_b),
            conv2_w=mx.array(pe_conv2_w),
            conv2_b=mx.array(pe_conv2_b),
        ),
        transformer_stack=TransformerStackWeights(blocks=mlx_blocks),
        final_layer=FinalLayerWeights(
            scale_shift_table=mx.array(fl_ss),
            linear_w=mx.array(fl_w),
            linear_b=mx.array(fl_b),
            out_channels=8,
            patch_h=16,
            patch_w=1,
        ),
        rope_theta=float(tcfg.rope_theta),
        attention_head_dim=int(tcfg.attention_head_dim),
    )

    stage_ms = None
    block_ms = None
    if bool(args.profile):
        # Stage-level breakdown for one forward. We eval() after each stage to get accurate timings.
        from mlx_rotary import qwen2_rotary_cos_sin  # local import
        from mlx_transformer_stack import stack_forward  # local import

        t0 = time.time()
        t_256 = timestep_embedding(timestep_mx, dim=256, flip_sin_to_cos=True, downscale_freq_shift=0.0)
        embedded_timestep = timestep_embedder_forward(t_256, weights=weights.timestep_embedder).astype(mx.float16)
        mx.eval(embedded_timestep)
        mx.synchronize()
        ms_time = int((time.time() - t0) * 1000)

        t2 = time.time()
        hidden_states = patch_embed_forward(latent_mx, weights=weights.patch_embed, parity_fp32=bool(args.parity_fp32))
        mx.eval(hidden_states)
        mx.synchronize()
        ms_patch = int((time.time() - t2) * 1000)

        t3 = time.time()
        cos, sin = qwen2_rotary_cos_sin(
            seq_len=int(hidden_states.shape[1]),
            dim=int(weights.attention_head_dim),
            base=float(weights.rope_theta),
            dtype=mx.float16,
        )
        cos_cross, sin_cross = qwen2_rotary_cos_sin(
            seq_len=int(enc_mx.shape[1]),
            dim=int(weights.attention_head_dim),
            base=float(weights.rope_theta),
            dtype=mx.float16,
        )
        mx.eval(cos)
        mx.eval(cos_cross)
        mx.synchronize()
        ms_rope = int((time.time() - t3) * 1000)

        t4 = time.time()
        # We don't have a cheap hook to measure just t_block here without duplicating code,
        # so profile focuses on the main forward stages.
        if bool(args.profile_blocks):
            from mlx_block import block_forward  # local import

            x = hidden_states
            per: list[int] = []
            for blk_w in weights.transformer_stack.blocks:
                tb0 = time.time()
                x = block_forward(
                    hidden_states=x,
                    encoder_hidden_states=enc_mx,
                    temb=mx.zeros((1, 6 * dim), dtype=mx.float16),
                    cos=cos,
                    sin=sin,
                    cos_cross=cos_cross,
                    sin_cross=sin_cross,
                    weights=blk_w,
                    eps=float(weights.eps),
                    attn_fp32=bool(args.attn_fp32),
                    parity_fp32=bool(args.parity_fp32),
                )
                mx.eval(x)
                mx.synchronize()
                per.append(int((time.time() - tb0) * 1000))
            hs2 = x
            block_ms = per
            ms_blocks = int((time.time() - t4) * 1000)
        else:
            hs2 = stack_forward(
                hidden_states=hidden_states,
                encoder_hidden_states=enc_mx,
                temb=mx.zeros((1, 6 * dim), dtype=mx.float16),
                cos=cos,
                sin=sin,
                cos_cross=cos_cross,
                sin_cross=sin_cross,
                weights=weights.transformer_stack,
                eps=float(weights.eps),
                attn_fp32=bool(args.attn_fp32),
                parity_fp32=bool(args.parity_fp32),
            )
            mx.eval(hs2)
            mx.synchronize()
            ms_blocks = int((time.time() - t4) * 1000)

        t5 = time.time()
        y = final_layer_forward(
            hs2,
            mx.zeros((1, dim), dtype=mx.float16),
            output_length=int(args.width),
            weights=weights.final_layer,
            eps=float(weights.eps),
            parity_fp32=bool(args.parity_fp32),
        )
        mx.eval(y)
        mx.synchronize()
        ms_final = int((time.time() - t5) * 1000)

        stage_ms = {
            "timestep_embed": ms_time,
            "patch_embed": ms_patch,
            "rope_tables": ms_rope,
            "blocks": ms_blocks,
            "final_layer": ms_final,
        }

    # Warmups
    def forward(latent, enc, timestep):
        from mlx_quant import QuantConfig

        quant = None
        if int(args.quant_bits) > 0:
            quant = QuantConfig(
                bits=int(args.quant_bits),
                group_size=int(args.quant_group_size),
                mode=str(args.quant_mode),
            )
        return decode_forward(
            latent,
            timestep=timestep,
            encoder_hidden_states=enc,
            output_length=int(args.width),
            weights=weights,
            attn_fp32=bool(args.attn_fp32),
            parity_fp32=bool(args.parity_fp32),
            quant=quant,
        )

    if bool(args.compile):
        forward = mx.compile(forward)

    # Ensure a clean queue before timing.
    mx.synchronize()

    for _ in range(max(0, int(args.warmup_runs))):
        y = forward(latent_mx, enc_mx, timestep_mx)
        mx.eval(y)
        mx.synchronize()

    # Bench
    ms_runs = []
    for _ in range(max(1, int(args.bench_runs))):
        mx.synchronize()
        t0 = time.time()
        y = forward(latent_mx, enc_mx, timestep_mx)
        mx.eval(y)
        mx.synchronize()
        ms_runs.append(int((time.time() - t0) * 1000))

    mlx_meta = {"default_device": str(mx.default_device())}
    if bool(args.report_memory) and hasattr(mx, "metal"):
        try:
            mlx_meta["memory"] = {
                "active_bytes": int(mx.metal.get_active_memory()),
                "cache_bytes": int(mx.metal.get_cache_memory()),
                "peak_bytes": int(mx.metal.get_peak_memory()),
            }
        except Exception:
            pass

    out = {
        "ms": {"load": ms_load, "runs": ms_runs, "min": min(ms_runs), "median": int(np.median(ms_runs))},
        "stage_ms": stage_ms,
        "block_ms": block_ms,
        "args": vars(args),
        "config": {
            "dim": dim,
            "heads": tcfg.num_attention_heads,
            "head_dim": tcfg.attention_head_dim,
            "rope_theta": tcfg.rope_theta,
            "blocks": blocks,
        },
        "mlx": mlx_meta,
    }
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
