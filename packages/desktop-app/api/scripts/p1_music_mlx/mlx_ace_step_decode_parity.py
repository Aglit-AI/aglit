#!/usr/bin/env python3
from __future__ import annotations

"""
Parity test: Torch "decode path" vs MLX decode_forward().

This validates that our MLX implementation can reproduce the same output as a
Torch composition using ACE-Step's original weights:
- timestep embedding (diffusers Timesteps + TimestepEmbedding)
- t_block (AdaLN temb)
- patch embed convs + groupnorm
- transformer block stack (subset selectable)
- final layer (RMSNorm + AdaLN + Linear + unpatchify)

It intentionally bypasses the *encode* path (speaker/genre/lyric) by feeding
precomputed encoder_hidden_states directly.
"""

import argparse
import gc
import json
import time
from pathlib import Path

import numpy as np

from mlx_ace_paths import default_model_state_path, find_config_and_weights, load_json
from mlx_parity_utils import compare_arrays
from mlx_transformer_stack import TransformerStackWeights
from mlx_weights_loader import (
    parse_blocks,
    parse_cfg,
    required_block_suffixes,
)


def _rms_norm_torch(x, eps: float = 1e-6):
    x32 = x.float()
    mean2 = (x32 * x32).mean(dim=-1, keepdim=True)
    y = x32 * (mean2 + eps).rsqrt()
    return y.to(dtype=x.dtype)


def _t2i_modulate(x, shift, scale):
    return x * (1 + scale) + shift


def _torch_unpatchify(x_btc, *, width: int, out_channels: int = 8, patch_h: int = 16, patch_w: int = 1):
    # Mirrors T2IFinalLayer.unpatchfy().
    b, t, _ = x_btc.shape
    new_height, new_width = 1, t
    x = x_btc.reshape(b, new_height, new_width, patch_h, patch_w, out_channels).contiguous()
    # einsum("nhwpqc->nchpwq") but avoid einsum for clarity:
    x = x.permute(0, 5, 1, 3, 2, 4).contiguous()
    out = x.reshape(b, out_channels, new_height * patch_h, new_width * patch_w).contiguous()
    if width > new_width:
        # Pad last dim (width) on the right.
        import torch.nn.functional as F  # local import

        out = F.pad(out, (0, width - new_width, 0, 0), "constant", 0)
    elif width < new_width:
        out = out[:, :, :, :width]
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="Parity: Torch decode path vs MLX decode_forward (ACE-Step).")
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument("--width", type=int, default=32, help="Latent width (sequence length).")
    parser.add_argument("--height", type=int, default=16, help="Latent height (should be 16 for ACE-Step).")
    parser.add_argument("--ctx-len", type=int, default=32, help="Encoder context length.")
    parser.add_argument("--blocks", default="0-3", help='Block indices, e.g. "0-3,7,9-10" or "all".')
    parser.add_argument("--torch-device", default="mps", choices=["mps", "cpu"])
    parser.add_argument("--atol", type=float, default=0.08)
    parser.add_argument("--rtol", type=float, default=0.08)
    parser.add_argument("--attn-fp32", action="store_true", help="Compute MLX cross-attn matmuls in fp32.")
    parser.add_argument(
        "--mlx-fast",
        action="store_true",
        help="Use MLX fast path (fp16 accum + mx.fast.scaled_dot_product_attention).",
    )
    parser.add_argument(
        "--accum-fp32",
        action="store_true",
        help="Keep linear/conv accumulations in fp32 while still using fast attention path.",
    )
    parser.add_argument(
        "--mask-last",
        type=int,
        default=0,
        help="Mask the last N encoder tokens (encoder_attention_mask=0).",
    )
    parser.add_argument("--timestep", type=int, default=500)
    parser.add_argument("--runtime-path", default="", help="ACE-Step runtime path (contains acestep/).")
    parser.add_argument("--checkpoint-path", default="", help="ACE-Step checkpoints path.")
    parser.add_argument("--out-json", default="", help="Optional output JSON file.")
    args = parser.parse_args()

    model_state = load_json(default_model_state_path()) if default_model_state_path().exists() else {}
    runtime_path = Path(args.runtime_path or model_state.get("runtimePath") or "").expanduser().resolve()
    checkpoint_path = Path(args.checkpoint_path or model_state.get("checkpointPath") or "").expanduser().resolve()
    if not runtime_path.exists():
        raise FileNotFoundError(f"runtime_path not found: {runtime_path}")
    if not checkpoint_path.exists():
        raise FileNotFoundError(f"checkpoint_path not found: {checkpoint_path}")

    import sys

    sys.path.insert(0, str(runtime_path))
    import torch  # pylint: disable=import-error
    import torch.nn.functional as F  # pylint: disable=import-error
    import mlx.core as mx  # pylint: disable=import-error
    from safetensors import safe_open  # pylint: disable=import-error

    from diffusers.models.embeddings import TimestepEmbedding, Timesteps  # pylint: disable=import-error
    from acestep.models.ace_step_transformer import Qwen2RotaryEmbedding  # pylint: disable=import-error
    from acestep.models.attention import LinearTransformerBlock  # pylint: disable=import-error

    from mlx_ace_step_decode import (
        DecodeWeights,
        FinalLayerWeights,
        PatchEmbedWeights,
        TimestepEmbedderWeights,
        decode_forward,
        patch_embed_forward,
        timestep_embedding,
        timestep_embedder_forward,
    )
    from mlx_block import BlockWeights  # pylint: disable=import-error
    from mlx_lite_la_attention import LiteLAWeights  # pylint: disable=import-error
    from mlx_sdp_attention import SDPAWeights  # pylint: disable=import-error

    # Config
    cfg_path, st_path = find_config_and_weights(checkpoint_path)
    cfg = load_json(cfg_path)
    tcfg = parse_cfg(cfg)
    dim = tcfg.dim
    blocks = parse_blocks(args.blocks, tcfg.num_layers)
    if not blocks:
        raise ValueError(f"No valid blocks from --blocks={args.blocks} with num_layers={tcfg.num_layers}")

    # Torch device
    torch_device = torch.device("cpu")
    if args.torch_device == "mps":
        if not (hasattr(torch.backends, "mps") and torch.backends.mps.is_available()):
            raise RuntimeError("--torch-device=mps requested but torch MPS is not available")
        torch_device = torch.device("mps")

    # Deterministic inputs on CPU, then copy.
    rng = np.random.default_rng(args.seed)
    latent_np = rng.standard_normal((1, 8, int(args.height), int(args.width)), dtype=np.float32).astype(np.float16)
    enc_np = rng.standard_normal((1, int(args.ctx_len), dim), dtype=np.float32).astype(np.float16)
    enc_mask_np = np.ones((1, int(args.ctx_len)), dtype=np.float32)
    if int(args.mask_last) > 0:
        n = min(int(args.mask_last), int(args.ctx_len))
        enc_mask_np[:, -n:] = 0.0

    latent_t = torch.from_numpy(latent_np).to(device=torch_device, dtype=torch.float16)
    enc_t = torch.from_numpy(enc_np).to(device=torch_device, dtype=torch.float16)
    enc_mask_t = torch.from_numpy(enc_mask_np).to(device=torch_device, dtype=torch.float16)
    timestep_t = torch.tensor([int(args.timestep)], device=torch_device, dtype=torch.int64)
    # ACE-Step cross-attn path expects an attention_mask even when it is all-ones.
    attn_mask_t = torch.ones((1, int(args.width)), device=torch_device, dtype=torch.float16)

    latent_mx = mx.array(latent_np)
    enc_mx = mx.array(enc_np)
    enc_mask_mx = mx.array(enc_mask_np)
    timestep_mx = mx.array(np.array([int(args.timestep)], dtype=np.int64))

    # Rotary cos/sin via torch rotary (matches ACE-Step).
    rotary = Qwen2RotaryEmbedding(
        dim=tcfg.attention_head_dim,
        max_position_embeddings=max(int(args.width), int(args.ctx_len), 64),
        base=tcfg.rope_theta,
    ).to(device=torch_device)
    with torch.no_grad():
        cos_t, sin_t = rotary(
            torch.empty(
                (1, tcfg.num_attention_heads, int(args.width), tcfg.attention_head_dim),
                dtype=torch.float16,
                device=torch_device,
            ),
            seq_len=int(args.width),
        )
        cos_cross_t, sin_cross_t = rotary(
            torch.empty(
                (1, tcfg.num_attention_heads, int(args.ctx_len), tcfg.attention_head_dim),
                dtype=torch.float16,
                device=torch_device,
            ),
            seq_len=int(args.ctx_len),
        )
    freqs = (cos_t, sin_t)
    freqs_cross = (cos_cross_t, sin_cross_t)

    suffixes = required_block_suffixes()

    # Load weights once.
    torch_blocks: list[LinearTransformerBlock] = []
    mlx_blocks = []

    # Patch/embed/time/final weights (non-block).
    # Use torch tensors to robustly handle bf16 weights (numpy doesn't support bf16 by default).
    def load_block_weights_pt(*, st, block_index: int, suffixes):
        prefix = f"transformer_blocks.{block_index}."
        out = {}
        for suf in suffixes:
            t = st.get_tensor(prefix + suf).to(dtype=torch.float16)
            out[suf] = t.detach().cpu().numpy()
        return out

    with safe_open(str(st_path), framework="pt", device="cpu") as st:
        # Parse a few key tensors needed for both sides.
        pe_conv0_w = st.get_tensor("proj_in.early_conv_layers.0.weight").to(dtype=torch.float16).cpu().numpy()
        pe_conv0_b = st.get_tensor("proj_in.early_conv_layers.0.bias").to(dtype=torch.float16).cpu().numpy()
        pe_gn_w = st.get_tensor("proj_in.early_conv_layers.1.weight").to(dtype=torch.float16).cpu().numpy()
        pe_gn_b = st.get_tensor("proj_in.early_conv_layers.1.bias").to(dtype=torch.float16).cpu().numpy()
        pe_conv2_w = st.get_tensor("proj_in.early_conv_layers.2.weight").to(dtype=torch.float16).cpu().numpy()
        pe_conv2_b = st.get_tensor("proj_in.early_conv_layers.2.bias").to(dtype=torch.float16).cpu().numpy()

        te_l1_w = st.get_tensor("timestep_embedder.linear_1.weight").to(dtype=torch.float16).cpu().numpy()
        te_l1_b = st.get_tensor("timestep_embedder.linear_1.bias").to(dtype=torch.float16).cpu().numpy()
        te_l2_w = st.get_tensor("timestep_embedder.linear_2.weight").to(dtype=torch.float16).cpu().numpy()
        te_l2_b = st.get_tensor("timestep_embedder.linear_2.bias").to(dtype=torch.float16).cpu().numpy()

        tblock_w = st.get_tensor("t_block.1.weight").to(dtype=torch.float16).cpu().numpy()
        tblock_b = st.get_tensor("t_block.1.bias").to(dtype=torch.float16).cpu().numpy()

        fl_ss = st.get_tensor("final_layer.scale_shift_table").to(dtype=torch.float16).cpu().numpy()
        fl_w = st.get_tensor("final_layer.linear.weight").to(dtype=torch.float16).cpu().numpy()
        fl_b = st.get_tensor("final_layer.linear.bias").to(dtype=torch.float16).cpu().numpy()

        # Blocks
        t_load0 = time.time()
        for bi in blocks:
            np_state = load_block_weights_pt(st=st, block_index=bi, suffixes=suffixes)
            state = {f"transformer_blocks.{bi}.{k}": torch.from_numpy(v) for k, v in np_state.items()}
            # Create a block with matching config and load only matching keys.
            blk = LinearTransformerBlock(
                dim=dim,
                num_attention_heads=tcfg.num_attention_heads,
                attention_head_dim=tcfg.attention_head_dim,
                mlp_ratio=tcfg.mlp_ratio,
                add_cross_attention=True,
                add_cross_attention_dim=dim,
                qk_norm=None,
            )
            # The block expects keys without the "transformer_blocks.{i}." prefix, so strip.
            stripped = {k.split(".", 2)[-1]: v for k, v in state.items()}
            blk.load_state_dict(stripped, strict=False)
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

            del np_state, state, stripped
            gc.collect()
        ms_load_blocks = int((time.time() - t_load0) * 1000)

    # Torch: time embedding modules (diffusers)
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

    # Torch: patch embed modules
    conv0 = torch.nn.Conv2d(
        in_channels=latent_t.shape[1],
        out_channels=int(pe_conv0_w.shape[0]),
        kernel_size=(int(pe_conv0_w.shape[2]), int(pe_conv0_w.shape[3])),
        stride=(16, 1),
        padding=(0, 0),
        bias=True,
    ).to(device=torch_device, dtype=torch.float16)
    conv0.weight.data.copy_(torch.from_numpy(pe_conv0_w))
    conv0.bias.data.copy_(torch.from_numpy(pe_conv0_b))
    gn = torch.nn.GroupNorm(num_groups=32, num_channels=int(pe_gn_w.shape[0]), eps=1e-6, affine=True).to(
        device=torch_device, dtype=torch.float16
    )
    gn.weight.data.copy_(torch.from_numpy(pe_gn_w))
    gn.bias.data.copy_(torch.from_numpy(pe_gn_b))
    conv2 = torch.nn.Conv2d(
        in_channels=int(pe_conv2_w.shape[1]),
        out_channels=int(pe_conv2_w.shape[0]),
        kernel_size=(1, 1),
        stride=(1, 1),
        padding=(0, 0),
        bias=True,
    ).to(device=torch_device, dtype=torch.float16)
    conv2.weight.data.copy_(torch.from_numpy(pe_conv2_w))
    conv2.bias.data.copy_(torch.from_numpy(pe_conv2_b))

    # Torch forward
    with torch.no_grad():
        t0 = time.time()
        emb_256 = time_proj(timestep_t).to(dtype=torch.float16)
        embedded_timestep = timestep_embedder(emb_256)  # [B, dim]
        temb = F.linear(F.silu(embedded_timestep), torch.from_numpy(tblock_w).to(device=torch_device), torch.from_numpy(tblock_b).to(device=torch_device))

        # Patch embed: [B,C,H,W] -> [B,T,dim]
        hs = conv2(gn(conv0(latent_t)))
        hs = hs.flatten(2).transpose(1, 2).contiguous()

        out_t = hs
        for blk in torch_blocks:
            out_t = blk(
                hidden_states=out_t,
                encoder_hidden_states=enc_t,
                attention_mask=attn_mask_t,
                encoder_attention_mask=enc_mask_t,
                rotary_freqs_cis=freqs,
                rotary_freqs_cis_cross=freqs_cross,
                temb=temb,
            )

        # Final layer
        ss = torch.from_numpy(fl_ss).to(device=torch_device, dtype=torch.float16)[None, :, :] + embedded_timestep[:, None, :]
        shift, scale = ss.chunk(2, dim=1)
        x = _t2i_modulate(_rms_norm_torch(out_t, eps=1e-6), shift, scale)
        x = F.linear(
            x,
            torch.from_numpy(fl_w).to(device=torch_device, dtype=torch.float16),
            torch.from_numpy(fl_b).to(device=torch_device, dtype=torch.float16),
        )
        torch_out = _torch_unpatchify(x, width=int(args.width), out_channels=8, patch_h=16, patch_w=1)
        ms_torch = int((time.time() - t0) * 1000)

    torch_np = torch_out.detach().to("cpu").numpy()

    def _stage_stats(got: np.ndarray, exp: np.ndarray) -> dict:
        diff = np.abs(got.astype(np.float32) - exp.astype(np.float32))
        denom = np.maximum(np.abs(exp.astype(np.float32)), 1e-6)
        rel = diff / denom
        return {
            "max_abs": float(np.max(diff)),
            "mean_abs": float(np.mean(diff)),
            "max_rel": float(np.max(rel)),
            "mean_rel": float(np.mean(rel)),
        }

    # MLX forward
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

    # Stage-by-stage debug: helps pinpoint parity break quickly.
    stages: dict[str, dict] = {}
    try:
        # embedded_timestep
        t256_mx = timestep_embedding(
            timestep_mx, dim=256, flip_sin_to_cos=True, downscale_freq_shift=0.0
        )
        emb_mx = timestep_embedder_forward(t256_mx, weights=w_mlx.timestep_embedder).astype(mx.float16)
        mx.eval(emb_mx)
        stages["embedded_timestep"] = _stage_stats(np.array(emb_mx), embedded_timestep.detach().to("cpu").numpy())

        # patch embed tokens
        hs_mx2 = patch_embed_forward(
            latent_mx, weights=w_mlx.patch_embed, accum_fp32=(not bool(args.mlx_fast) or bool(args.accum_fp32))
        )
        mx.eval(hs_mx2)
        stages["patch_embed"] = _stage_stats(np.array(hs_mx2), hs.detach().to("cpu").numpy())
    except Exception as err:
        stages["debug_error"] = {"error": str(err)}

    t1 = time.time()
    out_mx = decode_forward(
        latent_mx,
        timestep=timestep_mx,
        encoder_hidden_states=enc_mx,
        encoder_attention_mask=enc_mask_mx,
        output_length=int(args.width),
        weights=w_mlx,
        attn_fp32=bool(args.attn_fp32),
        parity_fp32=(not bool(args.mlx_fast)),
        accum_fp32=bool(args.accum_fp32),
    )
    mx.eval(out_mx)
    ms_mlx = int((time.time() - t1) * 1000)

    ok, stats = compare_arrays(got=np.array(out_mx), expected=torch_np, atol=args.atol, rtol=args.rtol)

    result = {
        "ok": ok,
        "stats": stats.__dict__,
        "stages": stages,
        "ms": {"load_blocks": ms_load_blocks, "torch": ms_torch, "mlx": ms_mlx},
        "args": vars(args),
        "config": {
            "num_layers": tcfg.num_layers,
            "dim": dim,
            "heads": tcfg.num_attention_heads,
            "head_dim": tcfg.attention_head_dim,
            "rope_theta": tcfg.rope_theta,
            "blocks": blocks,
        },
    }
    print(json.dumps(result, indent=2))

    if args.out_json:
        Path(args.out_json).expanduser().resolve().write_text(
            json.dumps(result, indent=2) + "\n", encoding="utf-8"
        )


if __name__ == "__main__":
    main()
