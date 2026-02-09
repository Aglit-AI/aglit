from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, List, Sequence

import numpy as np


def _to_fp16(arr: np.ndarray) -> np.ndarray:
    # MLX matmul/conv kernels are generally best with fp16 weights.
    # Also normalize any bf16/float64/etc to fp16 for portability.
    if arr.dtype == np.float16:
        return arr
    if arr.dtype == np.float32:
        return arr.astype(np.float16)
    return arr.astype(np.float16)


@dataclass(frozen=True)
class AceStepTransformerConfig:
    num_layers: int
    num_attention_heads: int
    attention_head_dim: int
    mlp_ratio: float
    rope_theta: float

    @property
    def dim(self) -> int:
        return int(self.num_attention_heads * self.attention_head_dim)


def parse_cfg(cfg: dict) -> AceStepTransformerConfig:
    num_layers = int(cfg.get("num_layers", 24))
    head_dim = int(cfg.get("attention_head_dim", 128))
    heads = int(cfg.get("num_attention_heads", 20))
    mlp_ratio = float(cfg.get("mlp_ratio", 2.5))
    rope_theta = float(cfg.get("rope_theta", 1000000.0))
    return AceStepTransformerConfig(
        num_layers=num_layers,
        num_attention_heads=heads,
        attention_head_dim=head_dim,
        mlp_ratio=mlp_ratio,
        rope_theta=rope_theta,
    )


def parse_blocks(expr: str, max_layers: int) -> List[int]:
    expr = (expr or "").strip()
    if expr in ("", "all"):
        return list(range(max_layers))
    blocks: List[int] = []
    for part in expr.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            a_str, b_str = part.split("-", 1)
            a = int(a_str.strip())
            b = int(b_str.strip())
            if b < a:
                a, b = b, a
            blocks.extend(list(range(a, b + 1)))
        else:
            blocks.append(int(part))
    blocks = sorted(set([b for b in blocks if 0 <= b < max_layers]))
    return blocks


def required_block_suffixes() -> Sequence[str]:
    return (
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
    )


def load_block_weights_np(*, st, block_index: int, suffixes: Iterable[str]) -> dict[str, np.ndarray]:
    """
    Load a subset of tensors for a given transformer block into numpy arrays.

    `st` is a `safetensors.safe_open(...)` handle.
    """
    prefix = f"transformer_blocks.{block_index}."
    out: dict[str, np.ndarray] = {}
    for suf in suffixes:
        key = prefix + suf
        arr = st.get_tensor(key)
        out[suf] = _to_fp16(arr)
    return out

