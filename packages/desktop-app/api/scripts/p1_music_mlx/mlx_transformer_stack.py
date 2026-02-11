from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, List, Sequence

import mlx.core as mx

from mlx_block import BlockWeights, block_forward
from mlx_quant import QuantConfig


@dataclass(frozen=True)
class TransformerStackWeights:
    blocks: Sequence[BlockWeights]


def stack_forward(
    *,
    hidden_states: mx.array,
    encoder_hidden_states: mx.array,
    encoder_attention_mask: mx.array | None = None,
    temb: mx.array,
    cos: mx.array,
    sin: mx.array,
    cos_cross: mx.array,
    sin_cross: mx.array,
    weights: TransformerStackWeights,
    eps: float = 1e-6,
    attn_fp32: bool = True,
    parity_fp32: bool = True,
    accum_fp32: bool = False,
    cross_attn_accum_fp32: bool = False,
    use_fast_sdp: bool = True,
    quant: QuantConfig | None = None,
) -> mx.array:
    x = hidden_states
    for blk_w in weights.blocks:
        x = block_forward(
            hidden_states=x,
            encoder_hidden_states=encoder_hidden_states,
            encoder_attention_mask=encoder_attention_mask,
            temb=temb,
            cos=cos,
            sin=sin,
            cos_cross=cos_cross,
            sin_cross=sin_cross,
            weights=blk_w,
            eps=eps,
            attn_fp32=attn_fp32,
            parity_fp32=parity_fp32,
            accum_fp32=accum_fp32,
            cross_attn_accum_fp32=cross_attn_accum_fp32,
            use_fast_sdp=use_fast_sdp,
            quant=quant,
        )
    return x
