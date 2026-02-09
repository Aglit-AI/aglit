from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Tuple

import mlx.core as mx

from mlx_rotary import apply_rotary_emb


@dataclass(frozen=True)
class LiteLAWeights:
    to_q_w: mx.array
    to_q_b: mx.array
    to_k_w: mx.array
    to_k_b: mx.array
    to_v_w: mx.array
    to_v_b: mx.array
    to_out_w: mx.array
    to_out_b: mx.array


def linear(x: mx.array, w: mx.array, b: Optional[mx.array]) -> mx.array:
    # Torch CPU half GEMMs typically accumulate in fp32. Do the same to improve
    # fixture parity (fixtures are exported from torch on CPU).
    x32 = x.astype(mx.float32)
    w32 = w.astype(mx.float32)
    y = mx.matmul(x32, mx.transpose(w32))
    if b is not None:
        y = y + b.astype(mx.float32)
    return y.astype(x.dtype)


def lite_la_attention_forward(
    *,
    hidden_states: mx.array,  # [B, S, inner_dim]
    weights: LiteLAWeights,
    heads: int,
    cos: mx.array,  # [S, head_dim]
    sin: mx.array,  # [S, head_dim]
    eps: float = 1e-15,
    pad_val: float = 1.0,
) -> mx.array:
    """
    MLX implementation matching `CustomLiteLAProcessor2_0.__call__` for the
    self-attention path (no encoder_hidden_states, no masks).
    """
    dtype = hidden_states.dtype
    bsz, seq_len, inner_dim = hidden_states.shape
    head_dim = inner_dim // heads

    # Projections: [B, S, inner_dim]
    q = linear(hidden_states, weights.to_q_w, weights.to_q_b)
    k = linear(hidden_states, weights.to_k_w, weights.to_k_b)
    v = linear(hidden_states, weights.to_v_w, weights.to_v_b)

    # Reshape per torch code:
    # q: [B, heads, D, S]
    q = mx.reshape(mx.transpose(q, (0, 2, 1)), (bsz, heads, head_dim, seq_len))
    # k: [B, heads, S, D]
    k = mx.reshape(mx.transpose(k, (0, 2, 1)), (bsz, heads, head_dim, seq_len))
    k = mx.transpose(k, (0, 1, 3, 2))
    # v: [B, heads, D, S]
    v = mx.reshape(mx.transpose(v, (0, 2, 1)), (bsz, heads, head_dim, seq_len))

    # RoPE expects [B, H, S, D]
    q_rope = mx.transpose(q, (0, 1, 3, 2))
    q_rope = apply_rotary_emb(q_rope, cos, sin)
    k = apply_rotary_emb(k, cos, sin)
    q = mx.transpose(q_rope, (0, 1, 3, 2))

    # Kernel func: ReLU
    q = mx.maximum(q, 0.0)
    k = mx.maximum(k, 0.0)

    # Accumulate in float32 (matches `.float()` in torch code).
    q32 = q.astype(mx.float32)
    k32 = k.astype(mx.float32)
    v32 = v.astype(mx.float32)

    # Pad value along the "D" axis (axis=2) by 1 on the right.
    v_pad = mx.pad(v32, [(0, 0), (0, 0), (0, 1), (0, 0)], constant_values=pad_val)

    # vk: [B, H, D+1, D]
    vk = mx.matmul(v_pad, k32)
    # hs: [B, H, D+1, S]
    hs = mx.matmul(vk, q32)

    hs_main = hs[:, :, :-1, :]
    hs_norm = hs[:, :, -1:, :]
    hs = hs_main / (hs_norm + eps)

    # [B, H*D, S] -> [B, S, inner_dim]
    hs = mx.reshape(hs, (bsz, heads * head_dim, seq_len))
    hs = mx.transpose(hs, (0, 2, 1)).astype(dtype)

    # Output projection
    out = linear(hs, weights.to_out_w, weights.to_out_b)
    return out
