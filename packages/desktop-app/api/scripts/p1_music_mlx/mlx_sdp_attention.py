from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional

import mlx.core as mx

from mlx_rotary import apply_rotary_emb


@dataclass(frozen=True)
class SDPAWeights:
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


def sdp_cross_attention_forward(
    *,
    hidden_states: mx.array,  # [B, S, dim]
    encoder_hidden_states: mx.array,  # [B, S2, dim]
    weights: SDPAWeights,
    heads: int,
    cos: mx.array,  # [S, head_dim]
    sin: mx.array,  # [S, head_dim]
    cos_cross: mx.array,  # [S2, head_dim]
    sin_cross: mx.array,  # [S2, head_dim]
    attn_compute_dtype: mx.Dtype = mx.float16,
    softmax_dtype: mx.Dtype = mx.float32,
) -> mx.array:
    """
    MLX implementation matching `CustomerAttnProcessor2_0.__call__` for the
    cross-attention path with no masks.
    """
    dtype = hidden_states.dtype
    bsz, seq_len, dim = hidden_states.shape
    bsz2, ctx_len, dim2 = encoder_hidden_states.shape
    assert bsz2 == bsz and dim2 == dim

    head_dim = dim // heads
    scale = 1.0 / math.sqrt(head_dim)

    q = linear(hidden_states, weights.to_q_w, weights.to_q_b)
    k = linear(encoder_hidden_states, weights.to_k_w, weights.to_k_b)
    v = linear(encoder_hidden_states, weights.to_v_w, weights.to_v_b)

    # [B, H, S, D] / [B, H, S2, D]
    q = mx.transpose(mx.reshape(q, (bsz, seq_len, heads, head_dim)), (0, 2, 1, 3))
    k = mx.transpose(mx.reshape(k, (bsz, ctx_len, heads, head_dim)), (0, 2, 1, 3))
    v = mx.transpose(mx.reshape(v, (bsz, ctx_len, heads, head_dim)), (0, 2, 1, 3))

    # RoPE
    q = apply_rotary_emb(q, cos, sin)
    k = apply_rotary_emb(k, cos_cross, sin_cross)

    # Attention math. For parity with torch CPU SDPA (which returns fp16 here),
    # allow running matmuls in fp16 but softmax in fp32.
    q_attn = q.astype(attn_compute_dtype)
    k_attn = k.astype(attn_compute_dtype)
    v_attn = v.astype(attn_compute_dtype)

    scores = mx.matmul(q_attn, mx.transpose(k_attn, (0, 1, 3, 2))) * scale

    # Implement a numerically-stable softmax explicitly. MLX's built-in softmax
    # can differ slightly from torch's CPU implementation; this version reduces
    # parity drift on exported fixtures.
    s = scores.astype(softmax_dtype)
    s = s - mx.max(s, axis=-1, keepdims=True)
    e = mx.exp(s)
    probs = (e / mx.sum(e, axis=-1, keepdims=True)).astype(attn_compute_dtype)
    out = mx.matmul(probs, v_attn)  # [B, H, S, D]

    # Torch CPU tends to accumulate GEMMs in fp32 even when inputs/outputs are fp16.
    # Keeping the output-projection input in fp32 materially improves fixture parity.
    out = mx.reshape(mx.transpose(out, (0, 2, 1, 3)), (bsz, seq_len, dim)).astype(mx.float32)
    out = linear(out, weights.to_out_w, weights.to_out_b).astype(dtype)
    return out
