from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Tuple

import mlx.core as mx

from mlx_rotary import apply_rotary_emb
from mlx_quant import QuantConfig, quantized_linear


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


_W_T_CACHE: dict[int, mx.array] = {}


def linear(
    x: mx.array,
    w: mx.array,
    b: Optional[mx.array],
    *,
    accum_dtype: mx.Dtype,
    quant: Optional[QuantConfig] = None,
) -> mx.array:
    # Parity mode uses fp32 accum to match torch CPU fixture behavior.
    x_acc = x.astype(accum_dtype)
    if quant is not None:
        # quantized_matmul returns fp16/bf16 depending on MLX; cast back to requested dtype.
        y = quantized_linear(x_acc, w.astype(mx.float16), (b.astype(mx.float16) if b is not None else None), quant)
        return y.astype(x.dtype)

    # Cache transpose in the original weight dtype (typically fp16) to avoid
    # ballooning memory when switching accumulation modes.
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


def lite_la_attention_forward(
    *,
    hidden_states: mx.array,  # [B, S, inner_dim]
    weights: LiteLAWeights,
    heads: int,
    cos: mx.array,  # [S, head_dim]
    sin: mx.array,  # [S, head_dim]
    eps: float = 1e-15,
    pad_val: float = 1.0,
    parity_fp32: bool = True,
    accum_fp32: bool = False,
    quant: Optional[QuantConfig] = None,
) -> mx.array:
    """
    MLX implementation matching `CustomLiteLAProcessor2_0.__call__` for the
    self-attention path (no encoder_hidden_states, no masks).
    """
    dtype = hidden_states.dtype
    bsz, seq_len, inner_dim = hidden_states.shape
    head_dim = inner_dim // heads
    # Torch implementation casts q/k/v to float() before the LiteLA matmuls and the
    # normalization divide. Keeping those parts in fp32 is important for stability
    # (fp16 underflows eps and can produce inf/NaN -> audible static).
    proj_accum_dtype = mx.float32 if (parity_fp32 or accum_fp32) else mx.float16

    # Projections: [B, S, inner_dim]
    q = linear(hidden_states, weights.to_q_w, weights.to_q_b, accum_dtype=proj_accum_dtype, quant=quant)
    k = linear(hidden_states, weights.to_k_w, weights.to_k_b, accum_dtype=proj_accum_dtype, quant=quant)
    v = linear(hidden_states, weights.to_v_w, weights.to_v_b, accum_dtype=proj_accum_dtype, quant=quant)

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
    q_rope = apply_rotary_emb(q_rope, cos, sin, parity_fp32=parity_fp32)
    k = apply_rotary_emb(k, cos, sin, parity_fp32=parity_fp32)
    q = mx.transpose(q_rope, (0, 1, 3, 2))

    # Kernel func: ReLU
    q = mx.maximum(q, 0.0)
    k = mx.maximum(k, 0.0)

    # Attention math + normalization in fp32 (matches torch's `.float()` behavior).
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
    out = linear(hs, weights.to_out_w, weights.to_out_b, accum_dtype=proj_accum_dtype, quant=quant)
    return out
