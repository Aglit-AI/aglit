#!/usr/bin/env python3
from __future__ import annotations

import argparse
import gc
import json
import time
from pathlib import Path

import numpy as np

from mlx_ace_paths import default_model_state_path, find_config_and_weights, load_json
from mlx_parity_utils import compare_arrays
from mlx_transformer_stack import TransformerStackWeights, stack_forward
from mlx_weights_loader import (
    parse_blocks,
    parse_cfg,
    load_block_weights_np,
    required_block_suffixes,
)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Parity: sequential torch LinearTransformerBlock stack vs MLX stack_forward."
    )
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument("--seq-len", type=int, default=32)
    parser.add_argument("--ctx-len", type=int, default=32)
    parser.add_argument("--blocks", default="0-3", help='Block indices, e.g. "0-3,7,9-10" or "all".')
    parser.add_argument("--torch-device", default="mps", choices=["mps", "cpu"])
    parser.add_argument("--atol", type=float, default=0.06)
    parser.add_argument("--rtol", type=float, default=0.06)
    parser.add_argument("--attn-fp32", action="store_true", help="Compute MLX cross-attn in fp32 matmul.")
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
    import mlx.core as mx  # pylint: disable=import-error
    from safetensors import safe_open  # pylint: disable=import-error

    from acestep.models.ace_step_transformer import Qwen2RotaryEmbedding  # pylint: disable=import-error
    from acestep.models.attention import LinearTransformerBlock  # pylint: disable=import-error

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
    hs_np = rng.standard_normal((1, args.seq_len, dim), dtype=np.float32).astype(np.float16)
    enc_np = rng.standard_normal((1, args.ctx_len, dim), dtype=np.float32).astype(np.float16)
    temb_np = rng.standard_normal((1, 6 * dim), dtype=np.float32).astype(np.float16)

    hs_t = torch.from_numpy(hs_np).to(device=torch_device)
    enc_t = torch.from_numpy(enc_np).to(device=torch_device)
    temb_t = torch.from_numpy(temb_np).to(device=torch_device)

    hs_mx = mx.array(hs_np)
    enc_mx = mx.array(enc_np)
    temb_mx = mx.array(temb_np)

    # Rotary cos/sin via torch rotary (matches ACE-Step).
    rotary = Qwen2RotaryEmbedding(
        dim=tcfg.attention_head_dim,
        max_position_embeddings=max(args.seq_len, args.ctx_len, 64),
        base=tcfg.rope_theta,
    ).to(device=torch_device)
    with torch.no_grad():
        cos_t, sin_t = rotary(
            torch.empty(
                (1, tcfg.num_attention_heads, args.seq_len, tcfg.attention_head_dim),
                dtype=torch.float16,
                device=torch_device,
            ),
            seq_len=args.seq_len,
        )
        cos_cross_t, sin_cross_t = rotary(
            torch.empty(
                (1, tcfg.num_attention_heads, args.ctx_len, tcfg.attention_head_dim),
                dtype=torch.float16,
                device=torch_device,
            ),
            seq_len=args.ctx_len,
        )
    freqs = (cos_t, sin_t)
    freqs_cross = (cos_cross_t, sin_cross_t)
    cos_mx = mx.array(cos_t.detach().to("cpu").numpy())
    sin_mx = mx.array(sin_t.detach().to("cpu").numpy())
    cos_cross_mx = mx.array(cos_cross_t.detach().to("cpu").numpy())
    sin_cross_mx = mx.array(sin_cross_t.detach().to("cpu").numpy())

    suffixes = required_block_suffixes()

    # Load blocks once.
    torch_blocks: list[LinearTransformerBlock] = []
    mlx_blocks = []

    t_load0 = time.time()
    with safe_open(str(st_path), framework="np", device="cpu") as st:
        for bi in blocks:
            # Torch block (loads from numpy arrays into tensors).
            np_state = load_block_weights_np(st=st, block_index=bi, suffixes=suffixes)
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

            # MLX block weights
            from mlx_block import BlockWeights  # local import for type
            from mlx_lite_la_attention import LiteLAWeights
            from mlx_sdp_attention import SDPAWeights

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

            # Reduce temp arrays
            del np_state, state
            gc.collect()

    ms_load = int((time.time() - t_load0) * 1000)

    # Torch stack forward
    with torch.no_grad():
        t0 = time.time()
        out_t = hs_t
        for blk in torch_blocks:
            out_t = blk(
                hidden_states=out_t,
                encoder_hidden_states=enc_t,
                attention_mask=None,
                encoder_attention_mask=None,
                rotary_freqs_cis=freqs,
                rotary_freqs_cis_cross=freqs_cross,
                temb=temb_t,
            )
        ms_torch = int((time.time() - t0) * 1000)
    out_np = out_t.detach().to("cpu").numpy()

    # MLX stack forward
    t1 = time.time()
    out_mx = stack_forward(
        hidden_states=hs_mx,
        encoder_hidden_states=enc_mx,
        temb=temb_mx,
        cos=cos_mx,
        sin=sin_mx,
        cos_cross=cos_cross_mx,
        sin_cross=sin_cross_mx,
        weights=TransformerStackWeights(blocks=mlx_blocks),
        attn_fp32=bool(args.attn_fp32),
    )
    mx.eval(out_mx)
    ms_mlx = int((time.time() - t1) * 1000)

    ok, stats = compare_arrays(got=np.array(out_mx), expected=out_np, atol=args.atol, rtol=args.rtol)

    result = {
        "ok": ok,
        "stats": stats.__dict__,
        "ms": {"load": ms_load, "torch": ms_torch, "mlx": ms_mlx},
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

