#!/usr/bin/env python3
from __future__ import annotations

import argparse
import gc
import json
import re
import time
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np


def _default_model_state_path() -> Path:
    return (
        Path.home()
        / "Library/Application Support/Aglit AI (Dev)/audio-models/ace_step_legacy_edit/model-state.json"
    )


def _load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def _parse_blocks(expr: str, max_layers: int) -> List[int]:
    expr = (expr or "").strip()
    if expr in ("", "all"):
        return list(range(max_layers))
    # Formats: "0-3", "0,1,2", "0-3,7,9-10"
    blocks: List[int] = []
    for part in expr.split(","):
        part = part.strip()
        if not part:
            continue
        m = re.match(r"^(\d+)\s*-\s*(\d+)$", part)
        if m:
            a = int(m.group(1))
            b = int(m.group(2))
            if b < a:
                a, b = b, a
            blocks.extend(list(range(a, b + 1)))
        else:
            blocks.append(int(part))
    blocks = sorted(set([b for b in blocks if 0 <= b < max_layers]))
    return blocks


def _find_config_and_weights(checkpoint_path: Path) -> Tuple[Path, Path]:
    cfgs = list(checkpoint_path.glob("**/ace_step_transformer/config.json"))
    if not cfgs:
        raise FileNotFoundError(f"Could not find ace_step_transformer/config.json under {checkpoint_path}")
    cfgs.sort(key=lambda p: len(str(p)))
    cfg_path = cfgs[0]
    st_path = cfg_path.parent / "diffusion_pytorch_model.safetensors"
    if not st_path.exists():
        raise FileNotFoundError(f"Could not find diffusion_pytorch_model.safetensors next to {cfg_path}")
    return cfg_path, st_path


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Block sweep parity: Torch block forward vs MLX block forward."
    )
    parser.add_argument("--out-json", default="", help="Optional output JSON file for results.")
    parser.add_argument(
        "--torch-device",
        default="mps",
        choices=["mps", "cpu"],
        help="Run torch reference on this device (mps recommended).",
    )
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument("--seq-len", type=int, default=32)
    parser.add_argument("--ctx-len", type=int, default=32)
    parser.add_argument("--blocks", default="0-3", help='Block indices, e.g. "0-3,7,9-10" or "all".')
    parser.add_argument("--atol", type=float, default=0.06)
    parser.add_argument("--rtol", type=float, default=0.06)
    parser.add_argument(
        "--attn-fp32",
        action="store_true",
        help="Compute cross-attn matmuls/softmax in fp32 (closer to torch-cpu). Default: fp16 matmul + fp32 softmax.",
    )
    parser.add_argument(
        "--torch-manual-cross-attn",
        action="store_true",
        help="Use a manual float32 SDPA implementation for torch cross-attn (avoids backend kernel drift).",
    )
    parser.add_argument(
        "--torch-manual-self-attn",
        action="store_true",
        help="Use a manual float32 implementation for torch self-attn LiteLA path (avoids kernel drift).",
    )
    parser.add_argument(
        "--checkpoint-path",
        default="",
        help="ACE-Step checkpoints path. Defaults from model-state.json if present.",
    )
    parser.add_argument(
        "--runtime-path",
        default="",
        help="ACE-Step runtime path (contains acestep/). Defaults from model-state.json if present.",
    )
    args = parser.parse_args()

    model_state = _load_json(_default_model_state_path()) if _default_model_state_path().exists() else {}
    runtime_path = Path(args.runtime_path or model_state.get("runtimePath") or "").expanduser().resolve()
    checkpoint_path = Path(args.checkpoint_path or model_state.get("checkpointPath") or "").expanduser().resolve()
    if not runtime_path.exists():
        raise FileNotFoundError(f"runtime_path not found: {runtime_path}")
    if not checkpoint_path.exists():
        raise FileNotFoundError(f"checkpoint_path not found: {checkpoint_path}")

    # Torch + MLX are expected to be available in this Python env.
    import torch  # pylint: disable=import-error
    import mlx.core as mx  # pylint: disable=import-error
    from safetensors import safe_open  # pylint: disable=import-error

    import sys

    sys.path.insert(0, str(runtime_path))
    from acestep.models.ace_step_transformer import Qwen2RotaryEmbedding  # pylint: disable=import-error
    from acestep.models.attention import LinearTransformerBlock  # pylint: disable=import-error

    # Local MLX impl
    script_dir = Path(__file__).resolve().parent
    if str(script_dir) not in sys.path:
        sys.path.insert(0, str(script_dir))

    from mlx_block import BlockWeights, block_forward, block_forward_debug  # noqa: E402
    from mlx_lite_la_attention import LiteLAWeights  # noqa: E402
    from mlx_sdp_attention import SDPAWeights  # noqa: E402
    from mlx_parity_utils import compare_arrays  # noqa: E402

    cfg_path, st_path = _find_config_and_weights(checkpoint_path)
    cfg = _load_json(cfg_path)
    num_layers = int(cfg.get("num_layers", 24))
    head_dim = int(cfg.get("attention_head_dim", 128))
    heads = int(cfg.get("num_attention_heads", 20))
    dim = heads * head_dim
    rope_theta = float(cfg.get("rope_theta", 1000000.0))

    blocks = _parse_blocks(args.blocks, num_layers)
    if not blocks:
        raise ValueError(f"No valid blocks from --blocks={args.blocks} with num_layers={num_layers}")

    # Torch device
    torch_device = torch.device("cpu")
    if args.torch_device == "mps":
        if not (hasattr(torch.backends, "mps") and torch.backends.mps.is_available()):
            raise RuntimeError("--torch-device=mps requested but torch MPS is not available")
        torch_device = torch.device("mps")

    # Inputs are generated on CPU for determinism, then copied to torch/mx.
    rng = np.random.default_rng(args.seed)
    hidden_states_np = rng.standard_normal((1, args.seq_len, dim), dtype=np.float32).astype(np.float16)
    encoder_hidden_states_np = rng.standard_normal((1, args.ctx_len, dim), dtype=np.float32).astype(np.float16)
    temb_np = rng.standard_normal((1, 6 * dim), dtype=np.float32).astype(np.float16)

    # Rotary cos/sin computed via torch impl on the chosen torch device, then shared.
    rotary = Qwen2RotaryEmbedding(dim=head_dim, max_position_embeddings=max(args.seq_len, args.ctx_len, 64), base=rope_theta)
    rotary = rotary.to(device=torch_device)
    with torch.no_grad():
        cos_t, sin_t = rotary(torch.empty((1, heads, args.seq_len, head_dim), dtype=torch.float16, device=torch_device), seq_len=args.seq_len)
        cos_cross_t, sin_cross_t = rotary(torch.empty((1, heads, args.ctx_len, head_dim), dtype=torch.float16, device=torch_device), seq_len=args.ctx_len)
    cos_np = cos_t.detach().to("cpu").numpy()
    sin_np = sin_t.detach().to("cpu").numpy()
    cos_cross_np = cos_cross_t.detach().to("cpu").numpy()
    sin_cross_np = sin_cross_t.detach().to("cpu").numpy()

    # Shared MLX inputs
    hs_mx = mx.array(hidden_states_np)
    enc_mx = mx.array(encoder_hidden_states_np)
    temb_mx = mx.array(temb_np)
    cos_mx = mx.array(cos_np)
    sin_mx = mx.array(sin_np)
    cos_cross_mx = mx.array(cos_cross_np)
    sin_cross_mx = mx.array(sin_cross_np)

    # Torch inputs
    hs_torch = torch.from_numpy(hidden_states_np).to(device=torch_device)
    enc_torch = torch.from_numpy(encoder_hidden_states_np).to(device=torch_device)
    temb_torch = torch.from_numpy(temb_np).to(device=torch_device)
    freqs = (cos_t, sin_t)
    freqs_cross = (cos_cross_t, sin_cross_t)

    needed_suffixes = [
        "scale_shift_table",
        # self attn
        "attn.to_q.weight",
        "attn.to_q.bias",
        "attn.to_k.weight",
        "attn.to_k.bias",
        "attn.to_v.weight",
        "attn.to_v.bias",
        "attn.to_out.0.weight",
        "attn.to_out.0.bias",
        # cross attn
        "cross_attn.to_q.weight",
        "cross_attn.to_q.bias",
        "cross_attn.to_k.weight",
        "cross_attn.to_k.bias",
        "cross_attn.to_v.weight",
        "cross_attn.to_v.bias",
        "cross_attn.to_out.0.weight",
        "cross_attn.to_out.0.bias",
        # ffn
        "ff.inverted_conv.conv.weight",
        "ff.inverted_conv.conv.bias",
        "ff.depth_conv.conv.weight",
        "ff.depth_conv.conv.bias",
        "ff.point_conv.conv.weight",
    ]

    results = {
        "config": {
            "num_layers": num_layers,
            "dim": dim,
            "heads": heads,
            "head_dim": head_dim,
            "rope_theta": rope_theta,
        },
        "args": {
            "torch_device": args.torch_device,
            "seed": args.seed,
            "seq_len": args.seq_len,
            "ctx_len": args.ctx_len,
            "blocks": blocks,
            "atol": args.atol,
            "rtol": args.rtol,
        },
        "blocks": [],
    }

    t_sweep0 = time.time()

    with safe_open(str(st_path), framework="pt", device="cpu") as f:
        for bi in blocks:
            prefix = f"transformer_blocks.{bi}."
            state: Dict[str, torch.Tensor] = {}
            for suf in needed_suffixes:
                key = prefix + suf
                state[suf] = f.get_tensor(key)

            # Torch reference
            blk = LinearTransformerBlock(
                dim=dim,
                num_attention_heads=heads,
                attention_head_dim=head_dim,
                mlp_ratio=float(cfg.get("mlp_ratio", 2.5)),
                add_cross_attention=True,
                add_cross_attention_dim=dim,
                qk_norm=None,
            )
            blk.load_state_dict(state, strict=False)
            blk = blk.to(device=torch_device, dtype=torch.float16).eval()

            if args.torch_manual_self_attn:
                class _ManualSelfAttnProcessor:
                    def apply_rotary_emb(self, x: torch.Tensor, freqs_cis):
                        cos, sin = freqs_cis
                        cos = cos[None, None]
                        sin = sin[None, None]
                        cos, sin = cos.to(x.device), sin.to(x.device)
                        x_real, x_imag = x.reshape(*x.shape[:-1], -1, 2).unbind(-1)
                        x_rotated = torch.stack([-x_imag, x_real], dim=-1).flatten(3)
                        out = (x.float() * cos + x_rotated.float() * sin).to(x.dtype)
                        return out

                    def _linear_fp32acc(self, x: torch.Tensor, lin: torch.nn.Linear) -> torch.Tensor:
                        # Match our MLX reference: fp32 matmul + bias, cast back to input dtype.
                        y = torch.matmul(x.float(), lin.weight.float().t())
                        if lin.bias is not None:
                            y = y + lin.bias.float()
                        return y.to(dtype=x.dtype)

                    def __call__(
                        self,
                        attn,
                        hidden_states: torch.Tensor,
                        encoder_hidden_states: torch.Tensor = None,
                        attention_mask=None,  # noqa: ARG002
                        encoder_attention_mask=None,  # noqa: ARG002
                        rotary_freqs_cis=None,
                        rotary_freqs_cis_cross=None,  # noqa: ARG002
                        *a,  # noqa: ARG002
                        **kw,  # noqa: ARG002
                    ):
                        # Mirrors CustomLiteLAProcessor2_0 for the self-attn path with
                        # encoder_hidden_states=None and no masks.
                        bsz, seq_len, _ = hidden_states.shape
                        inner_dim = hidden_states.shape[-1]
                        head_dim = inner_dim // attn.heads

                        q = self._linear_fp32acc(hidden_states, attn.to_q)
                        k = self._linear_fp32acc(hidden_states, attn.to_k)
                        v = self._linear_fp32acc(hidden_states, attn.to_v)

                        # q: [B, H, D, S]
                        q = q.transpose(-1, -2).reshape(bsz, attn.heads, head_dim, -1)
                        # k: [B, H, S, D]
                        k = (
                            k.transpose(-1, -2)
                            .reshape(bsz, attn.heads, head_dim, -1)
                            .transpose(-1, -2)
                        )
                        # v: [B, H, D, S]
                        v = v.transpose(-1, -2).reshape(bsz, attn.heads, head_dim, -1)

                        # RoPE: query is [B, H, D, S] -> [B, H, S, D]
                        if rotary_freqs_cis is not None:
                            q_rope = q.permute(0, 1, 3, 2)
                            q_rope = self.apply_rotary_emb(q_rope, rotary_freqs_cis)
                            k = self.apply_rotary_emb(k, rotary_freqs_cis)
                            q = q_rope.permute(0, 1, 3, 2)

                        # Kernel func: ReLU
                        q = torch.relu(q)
                        k = torch.relu(k)

                        q32 = q.float()
                        k32 = k.float()
                        v32 = v.float()

                        # Pad D axis by 1 on the right.
                        v_pad = torch.nn.functional.pad(v32, (0, 0, 0, 1), mode="constant", value=1.0)
                        vk = torch.matmul(v_pad, k32)       # [B, H, D+1, D]
                        hs = torch.matmul(vk, q32)          # [B, H, D+1, S]

                        hs = hs[:, :, :-1] / (hs[:, :, -1:] + 1e-15)
                        hs = hs.reshape(bsz, attn.heads * head_dim, -1).permute(0, 2, 1)
                        hs = hs.to(dtype=hidden_states.dtype)

                        # Output projection
                        out = self._linear_fp32acc(hs, attn.to_out[0])
                        out = attn.to_out[1](out)
                        return out, None

                blk.attn.processor = _ManualSelfAttnProcessor()

            if args.torch_manual_cross_attn:
                import math

                class _ManualCrossAttnProcessor:
                    def apply_rotary_emb(self, x: torch.Tensor, freqs_cis):
                        cos, sin = freqs_cis
                        cos = cos[None, None]
                        sin = sin[None, None]
                        cos, sin = cos.to(x.device), sin.to(x.device)
                        x_real, x_imag = x.reshape(*x.shape[:-1], -1, 2).unbind(-1)
                        x_rotated = torch.stack([-x_imag, x_real], dim=-1).flatten(3)
                        out = (x.float() * cos + x_rotated.float() * sin).to(x.dtype)
                        return out

                    def __call__(
                        self,
                        attn,
                        hidden_states: torch.Tensor,
                        encoder_hidden_states: torch.Tensor = None,
                        attention_mask=None,  # noqa: ARG002
                        encoder_attention_mask=None,  # noqa: ARG002
                        rotary_freqs_cis=None,
                        rotary_freqs_cis_cross=None,
                        *a,  # noqa: ARG002
                        **kw,  # noqa: ARG002
                    ):
                        # Mirrors CustomerAttnProcessor2_0 but replaces SDP kernel with
                        # float32 matmul + softmax for deterministic reference.
                        residual = hidden_states
                        bsz, seq_len, _ = hidden_states.shape
                        if encoder_hidden_states is None:
                            encoder_hidden_states = hidden_states

                        q = attn.to_q(hidden_states)
                        k = attn.to_k(encoder_hidden_states)
                        v = attn.to_v(encoder_hidden_states)

                        inner_dim = k.shape[-1]
                        head_dim = inner_dim // attn.heads
                        q = q.view(bsz, -1, attn.heads, head_dim).transpose(1, 2)
                        k = k.view(bsz, -1, attn.heads, head_dim).transpose(1, 2)
                        v = v.view(bsz, -1, attn.heads, head_dim).transpose(1, 2)

                        if rotary_freqs_cis is not None:
                            q = self.apply_rotary_emb(q, rotary_freqs_cis)
                            if not attn.is_cross_attention:
                                k = self.apply_rotary_emb(k, rotary_freqs_cis)
                            elif rotary_freqs_cis_cross is not None and hasattr(attn, "add_k_proj"):
                                k = self.apply_rotary_emb(k, rotary_freqs_cis_cross)

                        scale = 1.0 / math.sqrt(head_dim)
                        scores = torch.matmul(q.float(), k.float().transpose(-1, -2)) * scale
                        probs = torch.softmax(scores, dim=-1)
                        out = torch.matmul(probs, v.float()).to(q.dtype)
                        out = out.transpose(1, 2).reshape(bsz, seq_len, attn.heads * head_dim)
                        out = attn.to_out[0](out)
                        out = attn.to_out[1](out)
                        if getattr(attn, "residual_connection", False):
                            out = out + residual
                        out = out / getattr(attn, "rescale_output_factor", 1.0)
                        return out

                blk.cross_attn.processor = _ManualCrossAttnProcessor()

            with torch.no_grad():
                t0 = time.time()
                out_t = blk(
                    hidden_states=hs_torch,
                    encoder_hidden_states=enc_torch,
                    attention_mask=None,
                    encoder_attention_mask=None,
                    rotary_freqs_cis=freqs,
                    rotary_freqs_cis_cross=freqs_cross,
                    temb=temb_torch,
                )
                torch.cuda.synchronize() if torch_device.type == "cuda" else None
                ms_torch = int((time.time() - t0) * 1000)

            out_np = out_t.detach().to("cpu").numpy()

            # MLX weights
            def mxw(suffix: str) -> mx.array:
                t = state[suffix]
                # safetensors can store bf16; MLX may not accept it. Cast to fp16.
                if t.dtype == torch.bfloat16:
                    t = t.to(dtype=torch.float16)
                return mx.array(t.numpy())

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

            # MLX forward
            t1 = time.time()
            out_mx = block_forward(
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
            import mlx.core as mx2  # noqa: F401

            mx.eval(out_mx)
            ms_mlx = int((time.time() - t1) * 1000)

            ok, stats = compare_arrays(got=np.array(out_mx), expected=out_np, atol=args.atol, rtol=args.rtol)

            debug = None
            if not ok:
                # Localize which stage diverged.
                dbg = block_forward_debug(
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
                mx.eval(*dbg.values())

                # Torch stage outputs (mirroring LinearTransformerBlock.forward)
                with torch.no_grad():
                    N = hs_torch.shape[0]
                    shift_msa, scale_msa, gate_msa, shift_mlp, scale_mlp, gate_mlp = (
                        blk.scale_shift_table[None] + temb_torch.reshape(N, 6, -1)
                    ).chunk(6, dim=1)
                    norm1_out_t = blk.norm1(hs_torch)
                    norm1_adaln_t = norm1_out_t * (1 + scale_msa) + shift_msa
                    self_attn_out_t = blk.attn(
                        hidden_states=norm1_adaln_t,
                        attention_mask=None,
                        encoder_hidden_states=None,
                        encoder_attention_mask=None,
                        rotary_freqs_cis=freqs,
                        rotary_freqs_cis_cross=None,
                    )[0]
                    hs_after_self_t = hs_torch + (gate_msa * self_attn_out_t)
                    cross_attn_out_t = blk.cross_attn(
                        hidden_states=hs_after_self_t,
                        attention_mask=None,
                        encoder_hidden_states=enc_torch,
                        encoder_attention_mask=None,
                        rotary_freqs_cis=freqs,
                        rotary_freqs_cis_cross=freqs_cross,
                    )
                    hs_after_cross_t = hs_after_self_t + cross_attn_out_t
                    norm2_out_t = blk.norm2(hs_after_cross_t)
                    norm2_adaln_t = norm2_out_t * (1 + scale_mlp) + shift_mlp
                    ff_out_t = blk.ff(norm2_adaln_t)
                    out_t2 = hs_after_cross_t + (gate_mlp * ff_out_t)

                def _cmp(name: str, got_arr: np.ndarray, exp_t: torch.Tensor):
                    ok2, st2 = compare_arrays(
                        got=got_arr,
                        expected=exp_t.detach().to("cpu").numpy(),
                        atol=args.atol,
                        rtol=args.rtol,
                    )
                    return {"ok": ok2, "max_abs": st2.max_abs, "mean_abs": st2.mean_abs}

                debug = {
                    "norm1_out": _cmp("norm1_out", np.array(dbg["norm1_out"]), norm1_out_t),
                    "norm1_adaln": _cmp("norm1_adaln", np.array(dbg["norm1_adaln"]), norm1_adaln_t),
                    "self_attn_out": _cmp("self_attn_out", np.array(dbg["self_attn_out"]), self_attn_out_t),
                    "hs_after_self": _cmp("hs_after_self", np.array(dbg["hs_after_self"]), hs_after_self_t),
                    "cross_attn_out": _cmp("cross_attn_out", np.array(dbg["cross_attn_out"]), cross_attn_out_t),
                    "hs_after_cross": _cmp("hs_after_cross", np.array(dbg["hs_after_cross"]), hs_after_cross_t),
                    "norm2_out": _cmp("norm2_out", np.array(dbg["norm2_out"]), norm2_out_t),
                    "norm2_adaln": _cmp("norm2_adaln", np.array(dbg["norm2_adaln"]), norm2_adaln_t),
                    "ff_out": _cmp("ff_out", np.array(dbg["ff_out"]), ff_out_t),
                    "out": _cmp("out", np.array(dbg["out"]), out_t2),
                }

            results["blocks"].append(
                {
                    "block": bi,
                    "ok": ok,
                    "ms": {"torch": ms_torch, "mlx": ms_mlx},
                    "stats": stats.__dict__,
                    "debug": debug,
                }
            )

            # Reduce peak RAM between blocks.
            del blk, out_t, out_mx, weights, state
            gc.collect()

    results["ms_total"] = int((time.time() - t_sweep0) * 1000)
    results["ok"] = all(b["ok"] for b in results["blocks"])

    text = json.dumps(results, indent=2, sort_keys=True)
    print(text)
    if args.out_json:
        Path(args.out_json).expanduser().resolve().write_text(text + "\n", encoding="utf-8")

    if not results["ok"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
