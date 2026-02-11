from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional

import mlx.core as mx

from mlx_rotary import apply_rotary_emb
from mlx_quant import QuantConfig, quantized_linear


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


_W_T_CACHE: dict[int, mx.array] = {}


def linear(
    x: mx.array,
    w: mx.array,
    b: Optional[mx.array],
    *,
    accum_dtype: mx.Dtype,
    quant: Optional[QuantConfig] = None,
) -> mx.array:
    """
    Torch fixtures for parity were exported from CPU where half GEMMs often accumulate in fp32.
    For performance benchmarks/production we want fp16.
    """
    x_acc = x.astype(accum_dtype)
    if quant is not None:
        y = quantized_linear(x_acc, w.astype(mx.float16), (b.astype(mx.float16) if b is not None else None), quant)
        return y.astype(x.dtype)

    # Cache transpose in the original weight dtype (typically fp16). We deliberately
    # do not cache fp32-cast transposes to avoid ballooning memory.
    key = id(w)
    w_t = _W_T_CACHE.get(key)
    if w_t is None:
        w_t = mx.transpose(w)
        _W_T_CACHE[key] = w_t
    y = mx.matmul(x_acc, w_t)
    if b is not None:
        y = y + b.astype(accum_dtype)
    return y.astype(x.dtype)


def clear_caches() -> None:
    _W_T_CACHE.clear()


def sdp_cross_attention_forward(
    *,
    hidden_states: mx.array,  # [B, S, dim]
    encoder_hidden_states: mx.array,  # [B, S2, dim]
    encoder_attention_mask: Optional[mx.array] = None,  # [B, S2] with 1=keep, 0=mask
    weights: SDPAWeights,
    heads: int,
    cos: mx.array,  # [S, head_dim]
    sin: mx.array,  # [S, head_dim]
    cos_cross: mx.array,  # [S2, head_dim]
    sin_cross: mx.array,  # [S2, head_dim]
    attn_compute_dtype: mx.Dtype = mx.float16,
    softmax_dtype: mx.Dtype = mx.float32,
    parity_fp32: bool = True,
    accum_fp32: bool = False,
    use_fast_sdp: bool = True,
    quant: Optional[QuantConfig] = None,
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

    accum_dtype = mx.float32 if (parity_fp32 or accum_fp32) else mx.float16

    q = linear(hidden_states, weights.to_q_w, weights.to_q_b, accum_dtype=accum_dtype, quant=quant)
    k = linear(encoder_hidden_states, weights.to_k_w, weights.to_k_b, accum_dtype=accum_dtype, quant=quant)
    v = linear(encoder_hidden_states, weights.to_v_w, weights.to_v_b, accum_dtype=accum_dtype, quant=quant)

    # [B, H, S, D] / [B, H, S2, D]
    q = mx.transpose(mx.reshape(q, (bsz, seq_len, heads, head_dim)), (0, 2, 1, 3))
    k = mx.transpose(mx.reshape(k, (bsz, ctx_len, heads, head_dim)), (0, 2, 1, 3))
    v = mx.transpose(mx.reshape(v, (bsz, ctx_len, heads, head_dim)), (0, 2, 1, 3))

    # RoPE
    q = apply_rotary_emb(q, cos, sin, parity_fp32=parity_fp32)
    k = apply_rotary_emb(k, cos_cross, sin_cross, parity_fp32=parity_fp32)

    # Attention math.
    #
    # For parity we keep the explicit stable softmax. For performance we use MLX's
    # fused SDPA implementation which is dramatically faster on Metal.
    if parity_fp32:
        q_attn = q.astype(mx.float32)
        k_attn = k.astype(mx.float32)
        v_attn = v.astype(mx.float32)
    else:
        q_attn = q.astype(attn_compute_dtype)
        k_attn = k.astype(attn_compute_dtype)
        v_attn = v.astype(attn_compute_dtype)

    if use_fast_sdp and (not parity_fp32) and hasattr(mx, "fast") and hasattr(mx.fast, "scaled_dot_product_attention"):
        # mx.fast.scaled_dot_product_attention supports boolean and additive masks.
        # Our encoder_attention_mask is [B, S2] with 1=keep, 0=mask; convert to broadcastable bool.
        sdpa_mask = None
        if encoder_attention_mask is not None:
            m = encoder_attention_mask
            if m.dtype != mx.bool_:
                m = m.astype(mx.float32) > mx.array(0.5, dtype=mx.float32)
            # [B, S2] -> [B, 1, 1, S2]
            m = mx.reshape(m, (int(m.shape[0]), 1, 1, int(m.shape[1])))
            sdpa_mask = m
        out = mx.fast.scaled_dot_product_attention(q_attn, k_attn, v_attn, scale=scale, mask=sdpa_mask)
    else:
        scores = mx.matmul(q_attn, mx.transpose(k_attn, (0, 1, 3, 2))) * scale
        if encoder_attention_mask is not None:
            # encoder_attention_mask: [B, S2] -> [B, 1, 1, S2]
            m = encoder_attention_mask.astype(mx.float32)
            m = mx.reshape(m, (int(m.shape[0]), 1, 1, int(m.shape[1])))
            # Add a large negative bias where m==0 so softmax gives ~0 probability.
            scores = scores + (mx.array(-1.0e4, dtype=mx.float32) * (1.0 - m))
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
    out = mx.reshape(mx.transpose(out, (0, 2, 1, 3)), (bsz, seq_len, dim))
    if parity_fp32:
        out = out.astype(mx.float32)
    out = linear(
        out,
        weights.to_out_w,
        weights.to_out_b,
        accum_dtype=accum_dtype,
        quant=quant,
    ).astype(dtype)
    return out
