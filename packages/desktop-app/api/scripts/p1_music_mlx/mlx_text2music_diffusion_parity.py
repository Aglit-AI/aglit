#!/usr/bin/env python3
from __future__ import annotations

"""
Parity harness: a tiny "text2music diffusion" loop (no guidance, no repaint),
running Torch vs MLX for a few steps.

This validates that:
- MLX decode_forward() matches the Torch decode composition per step
- MLX FlowMatchEuler scheduler step matches Torch scheduler step

This is still not end-to-end audio generation (no DCAE/vocoder, no text/lyric encode).
We feed random encoder_hidden_states directly.
"""

import argparse
import gc
import json
import time
from pathlib import Path

import numpy as np

from mlx_ace_paths import default_model_state_path, find_config_and_weights, load_json
from mlx_parity_utils import compare_arrays
from mlx_ace_step_decode import (
    DecodeWeights,
    FinalLayerWeights,
    PatchEmbedWeights,
    TimestepEmbedderWeights,
    decode_forward,
)
from mlx_transformer_stack import TransformerStackWeights
from mlx_weights_loader import parse_blocks, parse_cfg, required_block_suffixes
from mlx_scheduler_flow_match_euler_discrete import FlowMatchEulerDiscreteSchedulerMLX
from mlx_apg_guidance import MomentumBufferMLX, apg_forward as apg_forward_mlx, cfg_forward as cfg_forward_mlx


def main() -> None:
    parser = argparse.ArgumentParser(description="Parity: tiny diffusion loop (Torch vs MLX).")
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument("--steps", type=int, default=5)
    parser.add_argument("--omega", type=float, default=10.0)
    parser.add_argument("--width", type=int, default=16)
    parser.add_argument("--height", type=int, default=16)
    parser.add_argument("--ctx-len", type=int, default=16)
    parser.add_argument("--blocks", default="0-3")
    parser.add_argument("--torch-device", default="cpu", choices=["cpu", "mps"])
    parser.add_argument("--attn-fp32", action="store_true", help="Use fp32 matmul for MLX cross-attn.")
    parser.add_argument("--cfg-type", default="none", choices=["none", "cfg", "apg"])
    parser.add_argument("--guidance-scale", type=float, default=15.0)
    parser.add_argument("--atol", type=float, default=0.12)
    parser.add_argument("--rtol", type=float, default=0.12)
    args = parser.parse_args()

    model_state = load_json(default_model_state_path()) if default_model_state_path().exists() else {}
    runtime_path = Path(model_state.get("runtimePath") or "").expanduser().resolve()
    checkpoint_path = Path(model_state.get("checkpointPath") or "").expanduser().resolve()
    if not runtime_path.exists():
        raise FileNotFoundError(f"runtimePath not found: {runtime_path}")
    if not checkpoint_path.exists():
        raise FileNotFoundError(f"checkpointPath not found: {checkpoint_path}")

    import sys

    sys.path.insert(0, str(runtime_path))

    import torch  # pylint: disable=import-error
    import torch.nn.functional as F  # pylint: disable=import-error
    import mlx.core as mx  # pylint: disable=import-error
    from safetensors import safe_open  # pylint: disable=import-error

    from diffusers.models.embeddings import TimestepEmbedding, Timesteps  # pylint: disable=import-error
    from acestep.models.attention import LinearTransformerBlock  # pylint: disable=import-error
    from acestep.models.ace_step_transformer import Qwen2RotaryEmbedding  # pylint: disable=import-error
    from acestep.schedulers.scheduling_flow_match_euler_discrete import (  # pylint: disable=import-error
        FlowMatchEulerDiscreteScheduler,
    )
    from acestep.apg_guidance import (  # pylint: disable=import-error
        MomentumBuffer,
        apg_forward,
        cfg_forward,
    )

    from mlx_block import BlockWeights  # pylint: disable=import-error
    from mlx_lite_la_attention import LiteLAWeights  # pylint: disable=import-error
    from mlx_sdp_attention import SDPAWeights  # pylint: disable=import-error

    cfg_path, st_path = find_config_and_weights(checkpoint_path)
    cfg = load_json(cfg_path)
    tcfg = parse_cfg(cfg)
    dim = tcfg.dim
    blocks = parse_blocks(args.blocks, tcfg.num_layers)
    if not blocks:
        raise ValueError(f"No valid blocks from --blocks={args.blocks} with num_layers={tcfg.num_layers}")

    torch_device = torch.device("cpu")
    if args.torch_device == "mps":
        if not (hasattr(torch.backends, "mps") and torch.backends.mps.is_available()):
            raise RuntimeError("--torch-device=mps requested but torch MPS is not available")
        torch_device = torch.device("mps")

    rng = np.random.default_rng(args.seed)
    latent_np = rng.standard_normal((1, 8, int(args.height), int(args.width)), dtype=np.float32).astype(np.float16)
    enc_np = rng.standard_normal((1, int(args.ctx_len), dim), dtype=np.float32).astype(np.float16)
    enc_null_np = np.zeros_like(enc_np)

    lat_t = torch.from_numpy(latent_np).to(device=torch_device, dtype=torch.float16)
    enc_t = torch.from_numpy(enc_np).to(device=torch_device, dtype=torch.float16)
    enc_null_t = torch.from_numpy(enc_null_np).to(device=torch_device, dtype=torch.float16)
    lat_mx = mx.array(latent_np)
    enc_mx = mx.array(enc_np)
    enc_null_mx = mx.array(enc_null_np)

    suffixes = required_block_suffixes()

    # Load weights from safetensors using pt framework (handles bf16).
    t_load0 = time.time()
    torch_blocks: list[LinearTransformerBlock] = []
    mlx_blocks = []
    with safe_open(str(st_path), framework="pt", device="cpu") as st:
        def t(key: str) -> np.ndarray:
            return st.get_tensor(key).to(dtype=torch.float16).cpu().numpy()

        pe_conv0_w = t("proj_in.early_conv_layers.0.weight")
        pe_conv0_b = t("proj_in.early_conv_layers.0.bias")
        pe_gn_w = t("proj_in.early_conv_layers.1.weight")
        pe_gn_b = t("proj_in.early_conv_layers.1.bias")
        pe_conv2_w = t("proj_in.early_conv_layers.2.weight")
        pe_conv2_b = t("proj_in.early_conv_layers.2.bias")

        te_l1_w = t("timestep_embedder.linear_1.weight")
        te_l1_b = t("timestep_embedder.linear_1.bias")
        te_l2_w = t("timestep_embedder.linear_2.weight")
        te_l2_b = t("timestep_embedder.linear_2.bias")

        tblock_w = t("t_block.1.weight")
        tblock_b = t("t_block.1.bias")

        fl_ss = t("final_layer.scale_shift_table")
        fl_w = t("final_layer.linear.weight")
        fl_b = t("final_layer.linear.bias")

        for bi in blocks:
            prefix = f"transformer_blocks.{bi}."
            np_state = {suf: st.get_tensor(prefix + suf).to(dtype=torch.float16).cpu().numpy() for suf in suffixes}
            state = {k: torch.from_numpy(v) for k, v in np_state.items()}

            blk = LinearTransformerBlock(
                dim=dim,
                num_attention_heads=tcfg.num_attention_heads,
                attention_head_dim=tcfg.attention_head_dim,
                mlp_ratio=tcfg.mlp_ratio,
                add_cross_attention=True,
                add_cross_attention_dim=dim,
                qk_norm=None,
            )
            blk.load_state_dict(state, strict=False)
            blk = blk.to(device=torch_device, dtype=torch.float16).eval()
            torch_blocks.append(blk)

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

            del np_state, state
            gc.collect()

    ms_load = int((time.time() - t_load0) * 1000)

    # Torch decode composition (same as parity script but returns model_output only).
    time_proj = Timesteps(num_channels=256, flip_sin_to_cos=True, downscale_freq_shift=0).to(device=torch_device)
    timestep_embedder = TimestepEmbedding(in_channels=256, time_embed_dim=dim).to(device=torch_device)
    timestep_embedder.load_state_dict(
        {
            "linear_1.weight": torch.from_numpy(te_l1_w),
            "linear_1.bias": torch.from_numpy(te_l1_b),
            "linear_2.weight": torch.from_numpy(te_l2_w),
            "linear_2.bias": torch.from_numpy(te_l2_b),
        },
        strict=True,
    )
    timestep_embedder = timestep_embedder.to(device=torch_device, dtype=torch.float16).eval()

    conv0 = torch.nn.Conv2d(8, int(pe_conv0_w.shape[0]), kernel_size=(16, 1), stride=(16, 1), padding=(0, 0), bias=True)
    conv0 = conv0.to(device=torch_device, dtype=torch.float16)
    conv0.weight.data.copy_(torch.from_numpy(pe_conv0_w))
    conv0.bias.data.copy_(torch.from_numpy(pe_conv0_b))

    gn = torch.nn.GroupNorm(num_groups=32, num_channels=int(pe_gn_w.shape[0]), eps=1e-6, affine=True).to(
        device=torch_device, dtype=torch.float16
    )
    gn.weight.data.copy_(torch.from_numpy(pe_gn_w))
    gn.bias.data.copy_(torch.from_numpy(pe_gn_b))

    conv2 = torch.nn.Conv2d(int(pe_conv2_w.shape[1]), int(pe_conv2_w.shape[0]), kernel_size=1, stride=1, padding=0, bias=True)
    conv2 = conv2.to(device=torch_device, dtype=torch.float16)
    conv2.weight.data.copy_(torch.from_numpy(pe_conv2_w))
    conv2.bias.data.copy_(torch.from_numpy(pe_conv2_b))

    fl_ss_t = torch.from_numpy(fl_ss).to(device=torch_device, dtype=torch.float16)
    fl_w_t = torch.from_numpy(fl_w).to(device=torch_device, dtype=torch.float16)
    fl_b_t = torch.from_numpy(fl_b).to(device=torch_device, dtype=torch.float16)

    # Rotary embeddings (match ACE-Step). Only depends on lengths.
    rotary = Qwen2RotaryEmbedding(
        dim=int(tcfg.attention_head_dim),
        max_position_embeddings=max(int(args.width), int(args.ctx_len), 64),
        base=float(tcfg.rope_theta),
    ).to(device=torch_device)
    with torch.no_grad():
        cos_t, sin_t = rotary(
            torch.empty(
                (1, int(tcfg.num_attention_heads), int(args.width), int(tcfg.attention_head_dim)),
                dtype=torch.float16,
                device=torch_device,
            ),
            seq_len=int(args.width),
        )
        cos_cross_t, sin_cross_t = rotary(
            torch.empty(
                (1, int(tcfg.num_attention_heads), int(args.ctx_len), int(tcfg.attention_head_dim)),
                dtype=torch.float16,
                device=torch_device,
            ),
            seq_len=int(args.ctx_len),
        )
    freqs = (cos_t, sin_t)
    freqs_cross = (cos_cross_t, sin_cross_t)

    def torch_decode(latents: torch.Tensor, *, encoder_hidden_states: torch.Tensor, timestep_scalar: torch.Tensor) -> torch.Tensor:
        # timestep_scalar: scalar tensor on device
        timestep = timestep_scalar.expand(latents.shape[0])
        emb_256 = time_proj(timestep).to(dtype=torch.float16)
        embedded_timestep = timestep_embedder(emb_256)  # [B, dim]
        temb = F.linear(F.silu(embedded_timestep), torch.from_numpy(tblock_w).to(device=torch_device), torch.from_numpy(tblock_b).to(device=torch_device))

        hs = conv2(gn(conv0(latents)))
        hs = hs.flatten(2).transpose(1, 2).contiguous()

        out = hs
        for blk in torch_blocks:
            out = blk(
                hidden_states=out,
                encoder_hidden_states=encoder_hidden_states,
                attention_mask=None,
                encoder_attention_mask=None,
                rotary_freqs_cis=freqs,
                rotary_freqs_cis_cross=freqs_cross,
                temb=temb,
            )

        # Final layer (same as in model): RMSNorm + AdaLN + Linear + unpatchify
        x32 = out.float()
        mean2 = (x32 * x32).mean(dim=-1, keepdim=True)
        norm = (x32 * (mean2 + 1e-6).rsqrt()).to(dtype=out.dtype)
        ss = fl_ss_t[None, :, :] + embedded_timestep[:, None, :]
        shift, scale = ss.chunk(2, dim=1)
        x = norm * (1 + scale) + shift
        x = F.linear(x, fl_w_t, fl_b_t)
        # unpatchify (B,T,patch*out_ch) -> (B,out_ch,patch_h,T)
        b, t, _ = x.shape
        x = x.reshape(b, 1, t, 16, 1, 8).permute(0, 5, 1, 3, 2, 4).contiguous().reshape(b, 8, 16, t)
        return x

    # MLX decode weights bundle
    w_mlx = DecodeWeights(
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

    # Schedulers
    sch_t = FlowMatchEulerDiscreteScheduler(num_train_timesteps=1000, shift=3.0)
    sch_t.set_timesteps(num_inference_steps=int(args.steps), device=torch_device)
    sch_m = FlowMatchEulerDiscreteSchedulerMLX(num_train_timesteps=1000, shift=3.0)
    sch_m.set_timesteps(num_inference_steps=int(args.steps))

    # Guidance state
    mom_t = MomentumBuffer()
    mom_m = MomentumBufferMLX()

    per_step = []
    ok_all = True
    t_loop0 = time.time()
    for i in range(int(args.steps)):
        t = sch_t.timesteps[i]

        with torch.no_grad():
            noise_pred_t = torch_decode(lat_t, encoder_hidden_states=enc_t, timestep_scalar=t)
            if args.cfg_type != "none":
                noise_pred_un_t = torch_decode(lat_t, encoder_hidden_states=enc_null_t, timestep_scalar=t)
                if args.cfg_type == "cfg":
                    noise_pred_t = cfg_forward(noise_pred_t, noise_pred_un_t, float(args.guidance_scale))
                elif args.cfg_type == "apg":
                    noise_pred_t = apg_forward(
                        pred_cond=noise_pred_t,
                        pred_uncond=noise_pred_un_t,
                        guidance_scale=float(args.guidance_scale),
                        momentum_buffer=mom_t,
                    )
            lat_t = sch_t.step(noise_pred_t, t, lat_t, omega=float(args.omega), return_dict=True).prev_sample

        timestep_scalar = float(t.detach().cpu().item())
        noise_pred_mx = decode_forward(
            lat_mx,
            timestep=mx.array(np.array([timestep_scalar], dtype=np.float32)),
            encoder_hidden_states=enc_mx,
            output_length=int(args.width),
            weights=w_mlx,
            attn_fp32=bool(args.attn_fp32),
        )
        if args.cfg_type != "none":
            noise_pred_un_mx = decode_forward(
                lat_mx,
                timestep=mx.array(np.array([timestep_scalar], dtype=np.float32)),
                encoder_hidden_states=enc_null_mx,
                output_length=int(args.width),
                weights=w_mlx,
                attn_fp32=bool(args.attn_fp32),
            )
            if args.cfg_type == "cfg":
                noise_pred_mx = cfg_forward_mlx(
                    cond_output=noise_pred_mx, uncond_output=noise_pred_un_mx, cfg_strength=float(args.guidance_scale)
                )
            elif args.cfg_type == "apg":
                noise_pred_mx = apg_forward_mlx(
                    pred_cond=noise_pred_mx,
                    pred_uncond=noise_pred_un_mx,
                    guidance_scale=float(args.guidance_scale),
                    momentum_buffer=mom_m,
                )
        lat_mx = sch_m.step(
            model_output=noise_pred_mx,
            timestep=float(t.detach().cpu().item()),
            sample=lat_mx,
            omega=float(args.omega),
            return_dict=True,
        ).prev_sample
        mx.eval(lat_mx)

        ok, stats = compare_arrays(
            got=np.array(lat_mx),
            expected=lat_t.detach().cpu().numpy(),
            atol=float(args.atol),
            rtol=float(args.rtol),
        )
        per_step.append({"i": i, "timestep": float(t.detach().cpu().item()), "ok": ok, "stats": stats.__dict__})
        ok_all = ok_all and ok

    ms_loop = int((time.time() - t_loop0) * 1000)

    result = {
        "ok": bool(ok_all),
        "ms": {"load": ms_load, "loop": ms_loop},
        "config": {"blocks": blocks, "dim": dim, "heads": tcfg.num_attention_heads, "head_dim": tcfg.attention_head_dim},
        "per_step": per_step,
    }
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
