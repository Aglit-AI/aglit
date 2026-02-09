from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, List, Sequence

import mlx.core as mx

from mlx_block import BlockWeights, block_forward


@dataclass(frozen=True)
class TransformerStackWeights:
    blocks: Sequence[BlockWeights]


def stack_forward(
    *,
    hidden_states: mx.array,
    encoder_hidden_states: mx.array,
    temb: mx.array,
    cos: mx.array,
    sin: mx.array,
    cos_cross: mx.array,
    sin_cross: mx.array,
    weights: TransformerStackWeights,
    eps: float = 1e-6,
    attn_fp32: bool = True,
) -> mx.array:
    x = hidden_states
    for blk_w in weights.blocks:
        x = block_forward(
            hidden_states=x,
            encoder_hidden_states=encoder_hidden_states,
            temb=temb,
            cos=cos,
            sin=sin,
            cos_cross=cos_cross,
            sin_cross=sin_cross,
            weights=blk_w,
            eps=eps,
            attn_fp32=attn_fp32,
        )
    return x

