#!/usr/bin/env python3
"""
Export small PyTorch fixtures (inputs/outputs) from the ACE-Step runtime.

These fixtures are intended for later MLX parity tests. Keep them small and
deterministic to avoid OOM and to make debugging easy.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from typing import Any


def _default_model_state_path() -> Path:
    return (
        Path.home()
        / "Library/Application Support/Aglit AI (Dev)/audio-models/ace_step_legacy_edit/model-state.json"
    )


def _load_model_state(path: Path) -> dict[str, Any] | None:
    try:
        if not path.exists():
            return None
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def _find_ace_step_config_json(checkpoint_path: Path) -> Path:
    # Typical layout (HuggingFace snapshot cache):
    # checkpoints/models--ACE-Step--ACE-Step-v1-3.5B/snapshots/<hash>/ace_step_transformer/config.json
    matches = list(checkpoint_path.glob("**/ace_step_transformer/config.json"))
    if not matches:
        raise FileNotFoundError(f"Could not find ace_step_transformer/config.json under {checkpoint_path}")
    if len(matches) > 1:
        # Prefer the shortest path (usually the snapshot).
        matches.sort(key=lambda p: len(str(p)))
    return matches[0]


def _mkdir(path: Path) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    return path


def _write_json(path: Path, obj: Any) -> None:
    path.write_text(json.dumps(obj, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def _export_block0_weights_from_block(*, block, fixture_dir: Path) -> None:
    """
    Export a minimal set of weights needed by our MLX port from an *already-loaded*
    `LinearTransformerBlock`.
    """
    import numpy as np  # pylint: disable=import-error
    import torch  # pylint: disable=import-error

    weights_np: dict[str, np.ndarray] = {}
    weights_index: dict[str, str] = {}

    def _w(name: str, tensor: torch.Tensor | None) -> None:
        if tensor is None:
            return
        weights_np[name] = tensor.detach().cpu().numpy()
        weights_index[name] = name

    # AdaLN
    _w("w__scale_shift_table", getattr(block, "scale_shift_table", None))

    # Self-attn
    _w("w__attn__to_q__weight", block.attn.to_q.weight)
    _w("w__attn__to_q__bias", block.attn.to_q.bias)
    _w("w__attn__to_k__weight", block.attn.to_k.weight)
    _w("w__attn__to_k__bias", block.attn.to_k.bias)
    _w("w__attn__to_v__weight", block.attn.to_v.weight)
    _w("w__attn__to_v__bias", block.attn.to_v.bias)
    _w("w__attn__to_out__0__weight", block.attn.to_out[0].weight)
    _w("w__attn__to_out__0__bias", block.attn.to_out[0].bias)

    # Cross-attn (also include any "add_*" projection weights for completeness)
    _w("w__cross_attn__to_q__weight", block.cross_attn.to_q.weight)
    _w("w__cross_attn__to_q__bias", block.cross_attn.to_q.bias)
    _w("w__cross_attn__to_k__weight", block.cross_attn.to_k.weight)
    _w("w__cross_attn__to_k__bias", block.cross_attn.to_k.bias)
    _w("w__cross_attn__to_v__weight", block.cross_attn.to_v.weight)
    _w("w__cross_attn__to_v__bias", block.cross_attn.to_v.bias)
    _w("w__cross_attn__to_out__0__weight", block.cross_attn.to_out[0].weight)
    _w("w__cross_attn__to_out__0__bias", block.cross_attn.to_out[0].bias)
    _w(
        "w__cross_attn__add_q_proj__weight",
        getattr(getattr(block.cross_attn, "add_q_proj", None), "weight", None),
    )
    _w(
        "w__cross_attn__add_q_proj__bias",
        getattr(getattr(block.cross_attn, "add_q_proj", None), "bias", None),
    )
    _w(
        "w__cross_attn__add_k_proj__weight",
        getattr(getattr(block.cross_attn, "add_k_proj", None), "weight", None),
    )
    _w(
        "w__cross_attn__add_k_proj__bias",
        getattr(getattr(block.cross_attn, "add_k_proj", None), "bias", None),
    )
    _w(
        "w__cross_attn__add_v_proj__weight",
        getattr(getattr(block.cross_attn, "add_v_proj", None), "weight", None),
    )
    _w(
        "w__cross_attn__add_v_proj__bias",
        getattr(getattr(block.cross_attn, "add_v_proj", None), "bias", None),
    )
    _w(
        "w__cross_attn__to_add_out__weight",
        getattr(getattr(block.cross_attn, "to_add_out", None), "weight", None),
    )
    _w(
        "w__cross_attn__to_add_out__bias",
        getattr(getattr(block.cross_attn, "to_add_out", None), "bias", None),
    )

    # FFN (GLUMBConv)
    _w("w__ff__inverted_conv__conv__weight", block.ff.inverted_conv.conv.weight)
    _w("w__ff__inverted_conv__conv__bias", block.ff.inverted_conv.conv.bias)
    _w("w__ff__depth_conv__conv__weight", block.ff.depth_conv.conv.weight)
    _w("w__ff__depth_conv__conv__bias", block.ff.depth_conv.conv.bias)
    _w("w__ff__point_conv__conv__weight", block.ff.point_conv.conv.weight)

    np.savez_compressed(fixture_dir / "weights.npz", **weights_np)
    _write_json(fixture_dir / "weights_index.json", weights_index)


def _export_rotary_apply(*, runtime_path: Path, checkpoint_path: Path, out_dir: Path, seed: int) -> None:
    # Import from the ACE-Step runtime (not installed as a wheel).
    import sys

    sys.path.insert(0, str(runtime_path))

    import numpy as np  # pylint: disable=import-error
    import torch  # pylint: disable=import-error

    from acestep.models.ace_step_transformer import Qwen2RotaryEmbedding  # pylint: disable=import-error
    from acestep.models.customer_attention_processor import (  # pylint: disable=import-error
        CustomLiteLAProcessor2_0,
    )

    torch.manual_seed(seed)

    cfg_path = _find_ace_step_config_json(checkpoint_path)
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    head_dim = int(cfg.get("attention_head_dim", 128))
    rope_theta = float(cfg.get("rope_theta", 1000000.0))
    # Keep seq small for fixtures; we just want correctness of math + broadcasting.
    seq_len = 32
    num_heads = 4
    batch = 2

    dtype = torch.float16
    x = torch.randn((batch, num_heads, seq_len, head_dim), dtype=dtype)

    rotary = Qwen2RotaryEmbedding(
        dim=head_dim,
        max_position_embeddings=max(seq_len, 64),
        base=rope_theta,
    )
    cos, sin = rotary(x, seq_len=seq_len)
    proc = CustomLiteLAProcessor2_0()
    y = proc.apply_rotary_emb(x, (cos, sin))

    fixture_dir = _mkdir(out_dir / "rotary_apply")
    np.savez_compressed(
        fixture_dir / "fixture.npz",
        x=x.detach().cpu().numpy(),
        cos=cos.detach().cpu().numpy(),
        sin=sin.detach().cpu().numpy(),
        y=y.detach().cpu().numpy(),
    )
    _write_json(
        fixture_dir / "meta.json",
        {
            "fixture": "rotary_apply",
            "seed": seed,
            "runtime_path": str(runtime_path),
            "checkpoint_path": str(checkpoint_path),
            "ace_step_config_json": str(cfg_path),
            "params": {
                "head_dim": head_dim,
                "rope_theta": rope_theta,
                "batch": batch,
                "num_heads": num_heads,
                "seq_len": seq_len,
                "dtype": str(dtype),
            },
            "torch_version": getattr(torch, "__version__", None),
        },
    )


def _export_block0_forward(*, runtime_path: Path, checkpoint_path: Path, out_dir: Path, seed: int) -> None:
    """
    Export a golden reference for a single LinearTransformerBlock forward pass.

    This avoids loading the full 3.5B model by reading *only* block0 tensors from
    the safetensors checkpoint via safetensors.safe_open.
    """
    import sys

    sys.path.insert(0, str(runtime_path))

    import numpy as np  # pylint: disable=import-error
    import torch  # pylint: disable=import-error
    from safetensors import safe_open  # pylint: disable=import-error

    from acestep.models.ace_step_transformer import Qwen2RotaryEmbedding  # pylint: disable=import-error
    from acestep.models.attention import LinearTransformerBlock  # pylint: disable=import-error

    torch.manual_seed(seed)

    cfg_path = _find_ace_step_config_json(checkpoint_path)
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    head_dim = int(cfg.get("attention_head_dim", 128))
    num_heads = int(cfg.get("num_attention_heads", 20))
    rope_theta = float(cfg.get("rope_theta", 1000000.0))
    mlp_ratio = float(cfg.get("mlp_ratio", 4.0))
    dim = int(num_heads * head_dim)

    # Keep sequence sizes small but non-trivial.
    batch = 1
    seq_len = 32
    ctx_len = 32
    dtype = torch.float16

    # Build a block matching ACEStepTransformer2DModel construction.
    block = LinearTransformerBlock(
        dim=dim,
        num_attention_heads=num_heads,
        attention_head_dim=head_dim,
        mlp_ratio=mlp_ratio,
        add_cross_attention=True,
        add_cross_attention_dim=dim,
        qk_norm=None,
    ).eval()

    # Load just transformer_blocks.0.* tensors.
    model_path = cfg_path.parent / "diffusion_pytorch_model.safetensors"
    if not model_path.exists():
        # Typical path: .../ace_step_transformer/diffusion_pytorch_model.safetensors
        model_path = cfg_path.parent / "diffusion_pytorch_model.safetensors"
    if not model_path.exists():
        # Last resort: search within the same directory.
        candidates = list(cfg_path.parent.glob("*.safetensors"))
        if not candidates:
            raise FileNotFoundError(f"Could not find safetensors under {cfg_path.parent}")
        model_path = candidates[0]

    prefix = "transformer_blocks.0."
    state: dict[str, torch.Tensor] = {}
    with safe_open(str(model_path), framework="pt", device="cpu") as f:
        for key in f.keys():
            if key.startswith(prefix):
                state[key[len(prefix) :]] = f.get_tensor(key)

    load_result = block.load_state_dict(state, strict=False)
    # Ensure module weights match the fixture dtype; some submodules default to fp32.
    block = block.to(dtype).eval()

    # Generate deterministic inputs.
    hidden_states = torch.randn((batch, seq_len, dim), dtype=dtype)
    encoder_hidden_states = torch.randn((batch, ctx_len, dim), dtype=dtype)
    temb = torch.randn((batch, 6 * dim), dtype=dtype)

    rotary = Qwen2RotaryEmbedding(
        dim=head_dim,
        max_position_embeddings=max(seq_len, ctx_len, 64),
        base=rope_theta,
    )
    freqs = rotary(torch.empty((batch, num_heads, seq_len, head_dim), dtype=dtype), seq_len=seq_len)
    freqs_cross = rotary(
        torch.empty((batch, num_heads, ctx_len, head_dim), dtype=dtype), seq_len=ctx_len
    )

    with torch.no_grad():
        out = block(
            hidden_states=hidden_states,
            encoder_hidden_states=encoder_hidden_states,
            attention_mask=None,
            encoder_attention_mask=None,
            rotary_freqs_cis=freqs,
            rotary_freqs_cis_cross=freqs_cross,
            temb=temb,
        )

    fixture_dir = _mkdir(out_dir / "block0_forward")
    np.savez_compressed(
        fixture_dir / "fixture.npz",
        hidden_states=hidden_states.detach().cpu().numpy(),
        encoder_hidden_states=encoder_hidden_states.detach().cpu().numpy(),
        temb=temb.detach().cpu().numpy(),
        cos=freqs[0].detach().cpu().numpy(),
        sin=freqs[1].detach().cpu().numpy(),
        cos_cross=freqs_cross[0].detach().cpu().numpy(),
        sin_cross=freqs_cross[1].detach().cpu().numpy(),
        out=out.detach().cpu().numpy(),
    )
    _export_block0_weights_from_block(block=block, fixture_dir=fixture_dir)
    _write_json(
        fixture_dir / "meta.json",
        {
            "fixture": "block0_forward",
            "seed": seed,
            "runtime_path": str(runtime_path),
            "checkpoint_path": str(checkpoint_path),
            "ace_step_config_json": str(cfg_path),
            "ace_step_safetensors": str(model_path),
            "params": {
                "dim": dim,
                "head_dim": head_dim,
                "num_heads": num_heads,
                "mlp_ratio": mlp_ratio,
                "batch": batch,
                "seq_len": seq_len,
                "ctx_len": ctx_len,
                "dtype": str(dtype),
                "rope_theta": rope_theta,
            },
            "state_dict": {
                "loaded_tensors": len(state),
                "missing_keys": list(load_result.missing_keys),
                "unexpected_keys": list(load_result.unexpected_keys),
            },
            "torch_version": getattr(torch, "__version__", None),
        },
    )


def _export_block0_debug(*, runtime_path: Path, checkpoint_path: Path, out_dir: Path, seed: int) -> None:
    """
    Export a golden reference for block0 forward *with intermediates*.

    This helps localize parity drift in the MLX port without requiring torch.
    """
    import sys

    sys.path.insert(0, str(runtime_path))

    import numpy as np  # pylint: disable=import-error
    import torch  # pylint: disable=import-error
    from safetensors import safe_open  # pylint: disable=import-error

    from acestep.models.ace_step_transformer import Qwen2RotaryEmbedding  # pylint: disable=import-error
    from acestep.models.attention import LinearTransformerBlock  # pylint: disable=import-error

    torch.manual_seed(seed)

    cfg_path = _find_ace_step_config_json(checkpoint_path)
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    head_dim = int(cfg.get("attention_head_dim", 128))
    num_heads = int(cfg.get("num_attention_heads", 20))
    rope_theta = float(cfg.get("rope_theta", 1000000.0))
    mlp_ratio = float(cfg.get("mlp_ratio", 4.0))
    dim = int(num_heads * head_dim)

    batch = 1
    seq_len = 32
    ctx_len = 32
    dtype = torch.float16

    block = LinearTransformerBlock(
        dim=dim,
        num_attention_heads=num_heads,
        attention_head_dim=head_dim,
        mlp_ratio=mlp_ratio,
        add_cross_attention=True,
        add_cross_attention_dim=dim,
        qk_norm=None,
    ).eval()

    model_path = cfg_path.parent / "diffusion_pytorch_model.safetensors"
    if not model_path.exists():
        candidates = list(cfg_path.parent.glob("*.safetensors"))
        if not candidates:
            raise FileNotFoundError(f"Could not find safetensors under {cfg_path.parent}")
        model_path = candidates[0]

    prefix = "transformer_blocks.0."
    state: dict[str, torch.Tensor] = {}
    with safe_open(str(model_path), framework="pt", device="cpu") as f:
        for key in f.keys():
            if key.startswith(prefix):
                state[key[len(prefix) :]] = f.get_tensor(key)
    load_result = block.load_state_dict(state, strict=False)
    block = block.to(dtype).eval()

    hidden_states = torch.randn((batch, seq_len, dim), dtype=dtype)
    encoder_hidden_states = torch.randn((batch, ctx_len, dim), dtype=dtype)
    temb = torch.randn((batch, 6 * dim), dtype=dtype)

    rotary = Qwen2RotaryEmbedding(
        dim=head_dim,
        max_position_embeddings=max(seq_len, ctx_len, 64),
        base=rope_theta,
    )
    freqs = rotary(torch.empty((batch, num_heads, seq_len, head_dim), dtype=dtype), seq_len=seq_len)
    freqs_cross = rotary(
        torch.empty((batch, num_heads, ctx_len, head_dim), dtype=dtype), seq_len=ctx_len
    )

    # Replicate LinearTransformerBlock.forward but capture intermediates.
    with torch.no_grad():
        N = hidden_states.shape[0]
        shift_msa, scale_msa, gate_msa, shift_mlp, scale_mlp, gate_mlp = (
            block.scale_shift_table[None] + temb.reshape(N, 6, -1)
        ).chunk(6, dim=1)

        norm1_out = block.norm1(hidden_states)
        norm1_adaln = norm1_out * (1 + scale_msa) + shift_msa

        self_attn_out, _ = block.attn(
            hidden_states=norm1_adaln,
            attention_mask=None,
            encoder_hidden_states=None,
            encoder_attention_mask=None,
            rotary_freqs_cis=freqs,
            rotary_freqs_cis_cross=None,
        )
        hs_after_self = hidden_states + (gate_msa * self_attn_out)

        cross_attn_out = block.cross_attn(
            hidden_states=hs_after_self,
            attention_mask=None,
            encoder_hidden_states=encoder_hidden_states,
            encoder_attention_mask=None,
            rotary_freqs_cis=freqs,
            rotary_freqs_cis_cross=freqs_cross,
        )
        hs_after_cross = hs_after_self + cross_attn_out

        norm2_out = block.norm2(hs_after_cross)
        norm2_adaln = norm2_out * (1 + scale_mlp) + shift_mlp

        ff_out = block.ff(norm2_adaln)
        out = hs_after_cross + (gate_mlp * ff_out)

    fixture_dir = _mkdir(out_dir / "block0_debug")
    np.savez_compressed(
        fixture_dir / "fixture.npz",
        hidden_states=hidden_states.detach().cpu().numpy(),
        encoder_hidden_states=encoder_hidden_states.detach().cpu().numpy(),
        temb=temb.detach().cpu().numpy(),
        cos=freqs[0].detach().cpu().numpy(),
        sin=freqs[1].detach().cpu().numpy(),
        cos_cross=freqs_cross[0].detach().cpu().numpy(),
        sin_cross=freqs_cross[1].detach().cpu().numpy(),
        norm1_out=norm1_out.detach().cpu().numpy(),
        norm1_adaln=norm1_adaln.detach().cpu().numpy(),
        self_attn_out=self_attn_out.detach().cpu().numpy(),
        hs_after_self=hs_after_self.detach().cpu().numpy(),
        cross_attn_out=cross_attn_out.detach().cpu().numpy(),
        hs_after_cross=hs_after_cross.detach().cpu().numpy(),
        norm2_out=norm2_out.detach().cpu().numpy(),
        norm2_adaln=norm2_adaln.detach().cpu().numpy(),
        ff_out=ff_out.detach().cpu().numpy(),
        out=out.detach().cpu().numpy(),
    )
    _export_block0_weights_from_block(block=block, fixture_dir=fixture_dir)
    _write_json(
        fixture_dir / "meta.json",
        {
            "fixture": "block0_debug",
            "seed": seed,
            "runtime_path": str(runtime_path),
            "checkpoint_path": str(checkpoint_path),
            "ace_step_config_json": str(cfg_path),
            "ace_step_safetensors": str(model_path),
            "params": {
                "dim": dim,
                "head_dim": head_dim,
                "num_heads": num_heads,
                "mlp_ratio": mlp_ratio,
                "batch": batch,
                "seq_len": seq_len,
                "ctx_len": ctx_len,
                "dtype": str(dtype),
                "rope_theta": rope_theta,
            },
            "state_dict": {
                "loaded_tensors": len(state),
                "missing_keys": list(load_result.missing_keys),
                "unexpected_keys": list(load_result.unexpected_keys),
            },
            "torch_version": getattr(torch, "__version__", None),
        },
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--fixture",
        required=True,
        choices=["rotary_apply", "block0_forward", "block0_debug"],
        help="Which fixture to export.",
    )
    parser.add_argument("--out-dir", default="/tmp/p1_music_mlx_fixtures", help="Output folder.")
    parser.add_argument("--seed", type=int, default=1337)
    parser.add_argument(
        "--runtime-path",
        default=None,
        help="ACE-Step runtime path (contains acestep/). Defaults from model-state.json if present.",
    )
    parser.add_argument(
        "--checkpoint-path",
        default=None,
        help="ACE-Step checkpoints path. Defaults from model-state.json if present.",
    )
    args = parser.parse_args()

    model_state = _load_model_state(_default_model_state_path()) or {}
    runtime_path = Path(args.runtime_path or model_state.get("runtimePath") or "").expanduser()
    checkpoint_path = Path(args.checkpoint_path or model_state.get("checkpointPath") or "").expanduser()
    if not runtime_path or not str(runtime_path).strip():
        raise ValueError("--runtime-path is required (and model-state.json default was not found)")
    if not checkpoint_path or not str(checkpoint_path).strip():
        raise ValueError("--checkpoint-path is required (and model-state.json default was not found)")
    runtime_path = runtime_path.resolve()
    checkpoint_path = checkpoint_path.resolve()
    if not runtime_path.exists():
        raise FileNotFoundError(f"runtime-path not found: {runtime_path}")
    if not checkpoint_path.exists():
        raise FileNotFoundError(f"checkpoint-path not found: {checkpoint_path}")

    out_dir = Path(args.out_dir).expanduser().resolve()
    _mkdir(out_dir)

    # Ensure the fixture run is self-describing.
    _write_json(
        out_dir / "run-meta.json",
        {
            "cwd": os.getcwd(),
            "fixture": args.fixture,
            "runtime_path": str(runtime_path),
            "checkpoint_path": str(checkpoint_path),
            "seed": args.seed,
        },
    )

    if args.fixture == "rotary_apply":
        _export_rotary_apply(
            runtime_path=runtime_path,
            checkpoint_path=checkpoint_path,
            out_dir=out_dir,
            seed=args.seed,
        )
    elif args.fixture == "block0_forward":
        _export_block0_forward(
            runtime_path=runtime_path,
            checkpoint_path=checkpoint_path,
            out_dir=out_dir,
            seed=args.seed,
        )
    elif args.fixture == "block0_debug":
        _export_block0_debug(
            runtime_path=runtime_path,
            checkpoint_path=checkpoint_path,
            out_dir=out_dir,
            seed=args.seed,
        )


if __name__ == "__main__":
    main()
