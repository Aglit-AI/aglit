from __future__ import annotations

from typing import Tuple

import mlx.core as mx


def qwen2_rotary_cos_sin(
    *,
    seq_len: int,
    dim: int,
    base: float,
    dtype: mx.Dtype = mx.float16,
) -> Tuple[mx.array, mx.array]:
    """
    Match the PyTorch implementation in:
    `acestep/models/ace_step_transformer.py:Qwen2RotaryEmbedding`.

    Returns:
      cos: [seq_len, dim]
      sin: [seq_len, dim]
    """
    # inv_freq: [dim/2]
    inv_freq = 1.0 / (base ** (mx.arange(0, dim, 2, dtype=mx.float32) / float(dim)))
    t = mx.arange(seq_len, dtype=mx.float32)
    freqs = mx.outer(t, inv_freq)  # [seq_len, dim/2]
    emb = mx.concatenate([freqs, freqs], axis=-1)  # [seq_len, dim]
    cos = mx.cos(emb).astype(dtype)
    sin = mx.sin(emb).astype(dtype)
    return cos, sin


def apply_rotary_emb(
    x: mx.array,
    cos: mx.array,
    sin: mx.array,
) -> mx.array:
    """
    Match `CustomLiteLAProcessor2_0.apply_rotary_emb()`:
    - x: [B, H, S, D]
    - cos/sin: [S, D]
    """
    # Broadcast to [1, 1, S, D]
    cos_b = mx.expand_dims(mx.expand_dims(cos, axis=0), axis=0)
    sin_b = mx.expand_dims(mx.expand_dims(sin, axis=0), axis=0)

    # x_real/x_imag: [B, H, S, D/2]
    x_ri = mx.reshape(x, (*x.shape[:-1], x.shape[-1] // 2, 2))
    x_real = x_ri[..., 0]
    x_imag = x_ri[..., 1]

    # [-imag, real] then flatten back to D
    x_rot = mx.stack([-x_imag, x_real], axis=-1)
    x_rot = mx.reshape(x_rot, x.shape)

    # Accumulate in fp32 like the torch code's `.float()` path, then cast back.
    out = x.astype(mx.float32) * cos_b.astype(mx.float32) + x_rot.astype(mx.float32) * sin_b.astype(mx.float32)
    return out.astype(x.dtype)

